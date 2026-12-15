"""Authenticated source reads and independent human workflow; HTTP never runs AI or sync."""
import sqlite3
from fastapi import APIRouter,Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from data_gateway.account_routes import bearer
from data_gateway.accounts import AccountError
from .store import PipelineError

PREFIX='/api/app-feedback/v1'

def packet(value,status=200):
    return JSONResponse(value,status_code=status,headers={'Cache-Control':'no-store','Pragma':'no-cache','Vary':'Authorization','X-Content-Type-Options':'nosniff'})

def create_router(service):
    router=APIRouter(prefix=PREFIX)
    async def dispatch(request,op,ident=None,attachment_id=None,operation_id=None):
        try:
            token=bearer(request)
            actor=await run_in_threadpool(service.accounts.me,token)
            if not actor.get('active') or actor.get('role') not in ('admin','member'):raise PipelineError('forbidden',403)
            pairs=list(request.query_params.multi_items());params=dict(pairs)
            if len(params)!=len(pairs):raise PipelineError('invalid_filter')
            if op in ('review','retry','handling_mutate'):
                if op!='handling_mutate' and actor['role']!='admin':raise PipelineError('forbidden',403)
                if params or request.headers.get('content-type','').partition(';')[0].strip().lower()!='application/json':raise PipelineError('invalid_request')
                data=bytearray()
                async for chunk in request.stream():
                    if len(data)+len(chunk)>(65536 if op=='handling_mutate' else 16384):raise PipelineError('request_too_large',413)
                    data.extend(chunk)
                import json
                try:body=json.loads(data)
                except (ValueError,RecursionError):raise PipelineError('invalid_request') from None
                if op=='handling_mutate':result=await run_in_threadpool(service.handling_mutate,token,ident,body)
                else:result=await run_in_threadpool(getattr(service.store,op),ident,actor['id'],body)
            elif op=='overview':result=await run_in_threadpool(service.overview,params,actor)
            elif op=='items':result=await run_in_threadpool(service.items,params,actor)
            elif op=='operation_records':result=await run_in_threadpool(service.operation_records,params,actor)
            elif op=='handling_events':result=await run_in_threadpool(service.handling_events,ident,params,actor)
            else:
                if params:raise PipelineError('invalid_filter')
                if op=='assignees':result=await run_in_threadpool(service.assignees,token)
                elif op=='handling_operation':result=await run_in_threadpool(service.handling_operation,ident,operation_id,actor)
                elif op=='detail':result=await run_in_threadpool(service.detail,ident,actor)
                elif op=='status':result=await run_in_threadpool(service.status)
                elif op=='image':
                    attachments=await run_in_threadpool(service.attachments,ident)
                    if not any(item['id']==attachment_id for item in attachments['items']):raise PipelineError('not_found',404)
                    raise PipelineError('attachment_awaiting_configuration',409)
                else:result=await run_in_threadpool(getattr(service,op),ident)
            # Do not publish a completed response to a revoked account.
            await run_in_threadpool(service.accounts.me,token)
            return packet(result)
        except (PipelineError,AccountError) as error:return packet({'error':{'code':error.code,'message':error.code}},getattr(error,'status',503))
        except (OSError,sqlite3.Error):return packet({'error':{'code':'pipeline_unavailable','message':'Pipeline storage unavailable'}},503)
    @router.get('/operation-records')
    async def operation_records(request:Request):return await dispatch(request,'operation_records')
    @router.get('/assignees')
    async def assignees(request:Request):return await dispatch(request,'assignees')
    @router.post('/items/{ident}/handling')
    async def handling_mutate(ident:str,request:Request):return await dispatch(request,'handling_mutate',ident)
    @router.get('/items/{ident}/handling/events')
    async def handling_events(ident:str,request:Request):return await dispatch(request,'handling_events',ident)
    @router.get('/items/{ident}/handling/operations/{operation_id}')
    async def handling_operation(ident:str,operation_id:str,request:Request):return await dispatch(request,'handling_operation',ident,operation_id=operation_id)
    @router.get('/overview')
    async def overview(request:Request):return await dispatch(request,'overview')
    @router.get('/items')
    async def items(request:Request):return await dispatch(request,'items')
    @router.get('/service-status')
    async def status(request:Request):return await dispatch(request,'status')
    @router.get('/items/{ident}')
    async def detail(ident:str,request:Request):return await dispatch(request,'detail',ident)
    @router.get('/items/{ident}/raw')
    async def raw(ident:str,request:Request):return await dispatch(request,'raw',ident)
    @router.get('/items/{ident}/attachments')
    async def attachments(ident:str,request:Request):return await dispatch(request,'attachments',ident)
    @router.get('/items/{ident}/attachments/{attachment_id}')
    async def image(ident:str,attachment_id:str,request:Request):return await dispatch(request,'image',ident,attachment_id)
    @router.post('/items/{ident}/review')
    async def review(ident:str,request:Request):return await dispatch(request,'review',ident)
    @router.post('/items/{ident}/retry')
    async def retry(ident:str,request:Request):return await dispatch(request,'retry',ident)
    return router


def method_allowed(path,method):
    import re
    if not path.startswith(PREFIX+'/'):return False
    suffix=path[len(PREFIX)+1:]
    if suffix in ('overview','items','service-status','assignees','operation-records'):return method=='GET'
    if re.fullmatch(r'items/[a-f0-9]{32}/handling',suffix):return method=='POST'
    if re.fullmatch(r'items/[a-f0-9]{32}/handling/events',suffix):return method=='GET'
    if re.fullmatch(r'items/[a-f0-9]{32}/handling/operations/[A-Za-z0-9_-]{16,100}',suffix):return method=='GET'
    match=re.fullmatch(r'items/[a-f0-9]{32}(?:/(raw|attachments|review|retry)(?:/[a-f0-9]{32})?)?',suffix)
    if not match:return False
    return method==('POST' if match[1] in ('review','retry') else 'GET') and (suffix.count('/')<=2 or match[1]=='attachments')

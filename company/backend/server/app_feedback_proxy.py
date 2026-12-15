"""Native-only account relay to the server App pipeline; no local mirror fallback."""
import json
from hashlib import sha256
import re
from urllib.request import Request as UrlRequest,HTTPSHandler,ProxyHandler
from urllib.parse import urlencode
from urllib.error import HTTPError,URLError
import anyio
from fastapi import APIRouter,Request
from fastapi.responses import JSONResponse
from server.business_connection import endpoint,NoRedirect
from server.team_feedback import FeedbackClient,FeedbackError
from server.feedback_user_context import ContextError
from server.remote_data import AccountSqlError

PREFIX='/api/assistant/app-feedback/v1'
ROOTS={'overview','items','service-status','assignees','operation-records'}
ITEM=re.compile(r'items/[a-f0-9]{32}(?:/(raw|attachments|review|retry)(?:/[a-f0-9]{32})?)?\Z')

def allowed_route(path,method):
    if path=='user-context':return method=='POST'
    if path in ROOTS:return method=='GET'
    if re.fullmatch(r'items/[a-f0-9]{32}/handling',path):return method=='POST'
    if re.fullmatch(r'items/[a-f0-9]{32}/handling/events',path):return method=='GET'
    if re.fullmatch(r'items/[a-f0-9]{32}/handling/operations/[A-Za-z0-9_-]{16,100}',path):return method=='GET'
    match=ITEM.fullmatch(path)
    if not match:return False
    action=match[1]
    if action in ('review','retry'):return method=='POST' and path.count('/')==2
    return method=='GET' and (path.count('/')<=2 or action=='attachments')

def create_router(allowed):
    router=APIRouter(prefix=PREFIX)
    @router.api_route('/{path:path}',methods=['GET','POST','PUT','PATCH','DELETE'])
    async def relay(path:str,request:Request):
        try:
            if not allowed_route(path,request.method):raise FeedbackError('not_found',404)
            if not getattr(request.app.state,'business_connection_enabled',False) or not allowed(request,native=True):raise FeedbackError('desktop_required',403)
            gate=getattr(request.app.state,'desktop_login_gate',None)
            if gate is None:raise FeedbackError('desktop_login_required',401)
            with gate.lock:generation=gate.generation
            if not (await anyio.to_thread.run_sync(gate.status))['authenticated']:raise FeedbackError('desktop_login_required',401)
            connection=request.app.state.business_connection;client=FeedbackClient(connection)
            _,_,identity=await anyio.to_thread.run_sync(client._session)
            pairs=list(request.query_params.multi_items())
            if len(dict(pairs))!=len(pairs):raise FeedbackError('invalid_request',400)
            body=None
            if request.method=='POST':
                if request.headers.get('content-type','').partition(';')[0].strip().lower()!='application/json':raise FeedbackError('invalid_request',400)
                data=bytearray()
                async for chunk in request.stream():
                    if len(data)+len(chunk)>(65536 if path.endswith('/handling') else 16384):raise FeedbackError('request_too_large',413)
                    data.extend(chunk)
                try:
                    body=json.loads(data)
                    if not isinstance(body,dict):raise ValueError()
                except (ValueError,RecursionError):raise FeedbackError('invalid_request',400) from None
            def check():
                if not gate.status()['authenticated']:raise FeedbackError('desktop_login_required',401)
                with gate.lock:
                    if gate.generation!=generation:raise FeedbackError('desktop_login_required',401)
                if client._session()[2]!=identity:raise FeedbackError('settings_changed',409)
            def send():
                check();value,token,_=client._session()
                viewer_scope=sha256((value['url']+'\n'+value['account_session']['user']['id']).encode()).hexdigest()
                if path=='user-context':
                    if pairs or request.headers.get('x-somnus-viewer-scope')!=viewer_scope:raise FeedbackError('settings_changed',409)
                    from server.feedback_user_context import read_context
                    from server.remote_data import AccountSqlRemoteData
                    result=read_context(AccountSqlRemoteData(connection,gate),body,viewer_scope)
                    check()
                    return result,200
                if request.method=='POST' and path.rsplit('/',1)[-1] in ('review','retry'):
                    if request.headers.get('x-somnus-viewer-scope')!=viewer_scope:
                        raise FeedbackError('settings_changed',409)
                target=endpoint(value['url'])+'/api/app-feedback/v1/'+path
                if pairs:target+='?'+urlencode(pairs)
                outgoing=UrlRequest(target,data=None if body is None else json.dumps(body,ensure_ascii=False).encode(),method=request.method,headers={'Authorization':'Bearer '+token,'Accept':'application/json','Content-Type':'application/json'})
                opener=connection.opener(ProxyHandler({}),HTTPSHandler(context=connection.tls_context(value)),NoRedirect())
                try:
                    try:response=opener.open(outgoing,timeout=20)
                    except HTTPError as error:response=error
                    with response:
                        status=response.status
                        if response.headers.get('Content-Type','').partition(';')[0].lower()!='application/json':raise FeedbackError('invalid_pipeline_response',502)
                        raw=response.read(2*1024*1024+1)
                        if len(raw)>2*1024*1024:raise FeedbackError('response_too_large',502)
                        result=json.loads(raw)
                        if not isinstance(result,dict):raise FeedbackError('invalid_pipeline_response',502)
                    check()
                    if status<400:result['viewer_scope']=viewer_scope
                    return result,status
                except (URLError,OSError,TimeoutError):raise FeedbackError('pipeline_connection_failed',503) from None
                except (ValueError,RecursionError):raise FeedbackError('invalid_pipeline_response',502) from None
            result,status=await anyio.to_thread.run_sync(send)
            return JSONResponse(result,status_code=status,headers={'Cache-Control':'no-store','Pragma':'no-cache'})
        except (FeedbackError, ContextError, AccountSqlError) as error:
            return JSONResponse({'error':{'code':error.code,'message':error.code}},status_code=error.status,headers={'Cache-Control':'no-store'})
    return router

"""Account-only, exact team-feedback routes with separate private raw projection."""
import json
import re
import sqlite3
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from data_gateway.account_routes import bearer
from data_gateway.accounts import AccountError
from data_gateway.feedback import BODY_LIMIT, PUBLIC_LIMIT, fail

PREFIX = '/api/feedback'
ISSUE = re.compile(PREFIX + r'/issues/[a-f0-9]{32}(?:/(raw|status|manage|edit|organize|withdraw|attachments))?\Z')
ATTACHMENT = re.compile(PREFIX + r'/issues/[a-f0-9]{32}/attachments/[a-f0-9]{32}\Z')
REPORT = re.compile(PREFIX + r'/weekly-reports/week_\d{4}-\d{2}-\d{2}\Z')


def feedback_method(path, method):
    if path==PREFIX+'/app-analysis':return method=='POST'
    if path==PREFIX+'/app-sync/status':return method=='GET'
    if path==PREFIX+'/app-sync':return method=='POST'
    from data_gateway.manual_feedback_workflow import manual_method
    if manual_method(path,method):return True
    from data_gateway.feedback_ai_routes import ai_method
    if ai_method(path, method): return True
    if path == PREFIX+'/options':return method in ('GET','POST')
    if path == PREFIX+'/issues/bulk':return method=='POST'
    if path == PREFIX + '/issues': return method in ('GET', 'POST')
    if path == PREFIX + '/issues/export.csv':return method=='GET'
    if path in (PREFIX + '/overview', PREFIX + '/weekly-reports', PREFIX + '/assignees') or REPORT.fullmatch(path) or ATTACHMENT.fullmatch(path): return method == 'GET'
    match = ISSUE.fullmatch(path)
    if match and match[1] == 'attachments': return method in ('GET', 'POST')
    return bool(match and method == ('POST' if match[1] in ('status','manage','edit','organize','withdraw') else 'GET'))


def packet(value, status=200, *, raw=False):
    response = JSONResponse(value, status_code=status, headers={'Cache-Control': 'no-store', 'Pragma': 'no-cache', 'Vary': 'Authorization'})
    if len(response.body) > (1024 * 1024 if raw else PUBLIC_LIMIT):
        return JSONResponse({'error': {'code': 'response_too_large', 'message': '响应超过安全限额'}}, status_code=413, headers={'Cache-Control': 'no-store'})
    return response


def create_router(feedback):
    router = APIRouter(prefix=PREFIX)

    async def run(request, operation, ident=None, aid=None):
        try:
            token = bearer(request)
            await run_in_threadpool(feedback.accounts.me, token)
            params = dict(request.query_params)
            if len(params) != len(list(request.query_params.multi_items())): raise fail()
            if operation == 'upload':
                from data_gateway.feedback_images import IMAGE_LIMIT
                client_ids = request.headers.getlist('x-attachment-id')
                if len(client_ids) != 1: raise fail()
                mime = request.headers.get('content-type', '').partition(';')[0].strip().lower()
                if mime not in ('image/png', 'image/jpeg', 'image/webp'): raise fail('invalid_attachment', '仅支持 PNG/JPEG/WebP', 415)
                # Check private ownership before buffering/decoding any screenshot body.
                await run_in_threadpool(feedback.authorize_attachment_upload, token, ident)
                image = bytearray()
                async for chunk in request.stream():
                    if len(image) + len(chunk) > IMAGE_LIMIT: raise fail('image_too_large', '截图不能超过 5MiB', 413)
                    image.extend(chunk)
                return packet(await run_in_threadpool(feedback.upload_attachment, token, ident, client_ids[0], bytes(image), mime))
            if operation == 'download':
                result = await run_in_threadpool(feedback.attachment, token, ident, aid)
                return Response(result['data'], media_type=result['mime'], headers={
                    'Cache-Control': 'no-store', 'Pragma': 'no-cache', 'X-Content-Type-Options': 'nosniff',
                    'Content-Security-Policy': "default-src 'none'; sandbox",
                    'Content-Disposition': 'inline; filename="attachment-' + aid + '"'})
            body = {}
            if request.method == 'POST':
                if request.headers.get('content-type', '').partition(';')[0].strip().lower() != 'application/json': raise fail()
                data = bytearray()
                async for chunk in request.stream():
                    if len(data) + len(chunk) > BODY_LIMIT: raise fail('request_too_large', '提交请求不能超过 512KiB', 413)
                    data.extend(chunk)
                try:
                    body = json.loads(data)
                    if not isinstance(body, dict): raise ValueError
                except (ValueError, RecursionError): raise fail() from None
            if operation=='app_analysis':
                result=await run_in_threadpool(feedback.app_analysis,token,body)
            elif operation in ('app_sync_status','app_sync'):
                if params:raise fail()
                result=await run_in_threadpool(feedback.app_sync,token,body if operation=='app_sync' else None)
            elif operation=='organize':result=await run_in_threadpool(feedback.organize,token,ident,body)
            elif operation == 'overview':
                versions = request.headers.getlist('x-somnus-feedback-version')
                if versions not in ([], ['3']): raise fail()
                result = await run_in_threadpool(feedback.overview, token, params)
                # Wire compatibility only; schema3 privacy and authorization remain enforced.
                result['schema_version'] = 3 if versions else 2
            elif operation in ('options','save_options'):result=await run_in_threadpool(feedback.options,token,body if operation=='save_options' else None)
            elif operation=='bulk':result=await run_in_threadpool(feedback.bulk,token,body,require_version=True)
            elif operation == 'assignees': result = await run_in_threadpool(feedback.assignees, token)
            elif operation == 'export':
                data=await run_in_threadpool(feedback.export_csv,token,params)
                return Response(data,media_type='text/csv; charset=utf-8',headers={'Cache-Control':'no-store','Pragma':'no-cache','Vary':'Authorization','X-Content-Type-Options':'nosniff','Content-Disposition':'attachment; filename="somnus-feedback.csv"'})
            elif operation == 'issues': result = await run_in_threadpool(feedback.issues, token, params)
            elif operation == 'create': result = await run_in_threadpool(feedback.create, token, body)
            elif operation == 'issue': result = await run_in_threadpool(feedback.issue, token, ident)
            elif operation == 'raw': result = await run_in_threadpool(feedback.issue, token, ident, raw=True)
            elif operation == 'attachments': result = await run_in_threadpool(feedback.attachments, token, ident)
            elif operation == 'withdraw': result = await run_in_threadpool(feedback.withdraw, token, ident, body,require_version=True)
            elif operation == 'manage': result = await run_in_threadpool(feedback.manage, token, ident, body,require_version=True)
            elif operation == 'edit':result=await run_in_threadpool(feedback.edit,token,ident,body,require_version=True)
            elif operation == 'status':
                if 'status' not in body or set(body)-{'status','reason','expected_version'}:raise fail()
                result = await run_in_threadpool(feedback.set_status,token,ident,body['status'],body.get('reason'),body.get('expected_version'),require_version=True)
            elif operation == 'reports': result = await run_in_threadpool(feedback.reports, token, params)
            elif operation=='report':
                result = await run_in_threadpool(feedback.report, token, ident)
            else:raise fail()
            return packet(result, raw=operation == 'raw')
        except AccountError as error:
            return packet({'error': {'code': error.code, 'message': error.message}}, error.status)
        except (OSError, sqlite3.Error):
            return packet({'error': {'code': 'feedback_unavailable', 'message': '团队反馈服务暂不可用'}}, 503)

    @router.post('/app-analysis')
    async def app_analysis(request:Request):return await run(request,'app_analysis')

    @router.get('/app-sync/status')
    async def app_sync_status(request:Request):return await run(request,'app_sync_status')

    @router.post('/app-sync')
    async def app_sync(request:Request):return await run(request,'app_sync')

    @router.get('/overview')
    async def overview(request: Request): return await run(request, 'overview')

    @router.get('/assignees')
    async def assignees(request: Request): return await run(request, 'assignees')

    @router.get('/options')
    async def options(request:Request):return await run(request,'options')

    @router.post('/options')
    async def save_options(request:Request):return await run(request,'save_options')

    @router.post('/issues/bulk')
    async def bulk(request:Request):return await run(request,'bulk')

    @router.get('/issues')
    async def issues(request: Request): return await run(request, 'issues')

    @router.post('/issues')
    async def create(request: Request): return await run(request, 'create')

    @router.get('/issues/export.csv')
    async def export(request:Request):return await run(request,'export')

    @router.get('/issues/{ident}')
    async def issue(ident: str, request: Request): return await run(request, 'issue', ident)

    @router.get('/issues/{ident}/raw')
    async def raw(ident: str, request: Request): return await run(request, 'raw', ident)

    @router.post('/issues/{ident}/status')
    async def status(ident: str, request: Request): return await run(request, 'status', ident)

    @router.post('/issues/{ident}/withdraw')
    async def withdraw(ident: str, request: Request): return await run(request, 'withdraw', ident)

    @router.post('/issues/{ident}/manage')
    async def manage(ident: str, request: Request): return await run(request, 'manage', ident)

    @router.post('/issues/{ident}/organize')
    async def organize(ident:str,request:Request):return await run(request,'organize',ident)

    @router.post('/issues/{ident}/edit')
    async def edit(ident:str,request:Request):return await run(request,'edit',ident)

    @router.get('/issues/{ident}/attachments')
    async def attachments(ident: str, request: Request): return await run(request, 'attachments', ident)

    @router.post('/issues/{ident}/attachments')
    async def upload(ident: str, request: Request): return await run(request, 'upload', ident)

    @router.get('/issues/{ident}/attachments/{aid}')
    async def download(ident: str, aid: str, request: Request): return await run(request, 'download', ident, aid)

    @router.get('/weekly-reports')
    async def reports(request: Request): return await run(request, 'reports')

    @router.get('/weekly-reports/{ident}')
    async def report(ident: str, request: Request): return await run(request, 'report', ident)
    from data_gateway.manual_feedback_workflow import register_routes
    register_routes(router,feedback)
    return router

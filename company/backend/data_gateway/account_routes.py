"""Exact, HTTPS-only gateway account routes; no analytics authorization."""
import json
import ipaddress
import re
import sqlite3

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from data_gateway.accounts import AccountError

PREFIX = '/api/accounts'
MEMBER = re.compile(PREFIX + r'/members/([a-f0-9]{32})/(status|password)\Z')
METHODS = {PREFIX + '/login': ('POST',), PREFIX + '/me': ('GET',),
           PREFIX + '/logout': ('POST',), PREFIX + '/password': ('POST',),
           PREFIX + '/members': ('GET', 'POST')}


def account_method(path, method):
    return method in METHODS.get(path, ()) or (method == 'POST' and MEMBER.fullmatch(path) is not None)


def packet(value, status=200):
    return JSONResponse(value, status_code=status, headers={'Cache-Control': 'no-store', 'Pragma': 'no-cache'})


def failure(error):
    return packet({'error': {'code': error.code, 'message': error.message}}, error.status)


def bearer(request):
    values = request.headers.getlist('authorization')
    parts = values[0].split(' ', 1) if len(values) == 1 else []
    if len(parts) != 2 or parts[0].lower() != 'bearer':
        raise AccountError('unauthorized', '请重新登录', 401)
    return parts[1]


def login_client(request):
    actual = request.client.host if request.client else 'unknown'
    try:
        local = ipaddress.ip_address(actual).is_loopback
    except ValueError:
        local = False
    values = request.headers.getlist('x-real-ip')
    if local and len(values) == 1 and len(values[0]) <= 64 and '%' not in values[0]:
        try:
            return str(ipaddress.ip_address(values[0]))
        except ValueError:
            pass
    return actual


def create_router(accounts):
    router = APIRouter(prefix=PREFIX)

    async def run(request, operation, ident=None):
        try:
            if request.url.scheme != 'https':
                raise AccountError('not_found', '接口不存在', 404)
            body = {}
            if request.method == 'POST':
                if request.headers.get('content-type', '').partition(';')[0].strip().lower() != 'application/json':
                    raise AccountError('invalid_request', '请使用 JSON 请求', 400)
                raw = bytearray()
                async for chunk in request.stream():
                    if len(raw) + len(chunk) > 16384:
                        raise AccountError('invalid_request', '请求过大', 413)
                    raw.extend(chunk)
                try:
                    body = json.loads(raw or b'{}')
                    if not isinstance(body, dict):
                        raise ValueError
                except (ValueError, RecursionError):
                    raise AccountError('invalid_request', '请求格式无效', 400) from None
            if operation == 'login':
                result = await run_in_threadpool(accounts.login, body.get('username'), body.get('password'),
                                                login_client(request))
            else:
                token = bearer(request)
                if operation == 'me': result = {'user': await run_in_threadpool(accounts.me, token)}
                elif operation == 'logout': result = await run_in_threadpool(accounts.logout, token)
                elif operation == 'members': result = {'members': await run_in_threadpool(accounts.members, token)}
                elif operation == 'create': result = {'user': await run_in_threadpool(accounts.create, token, body)}
                elif operation == 'status': result = {'user': await run_in_threadpool(accounts.set_status, token, ident, body.get('active'))}
                elif operation == 'reset': result = {'user': await run_in_threadpool(accounts.reset_password, token, ident, body.get('password'))}
                else: result = await run_in_threadpool(accounts.change_password, token, body.get('current_password'), body.get('new_password'))
            return packet(result)
        except AccountError as error:
            return failure(error)
        except (sqlite3.Error, OSError):
            return failure(AccountError('service_unavailable', '账号服务暂不可用', 503))

    @router.post('/login')
    async def login(request: Request): return await run(request, 'login')

    @router.get('/me')
    async def me(request: Request): return await run(request, 'me')

    @router.post('/logout')
    async def logout(request: Request): return await run(request, 'logout')

    @router.post('/password')
    async def password(request: Request): return await run(request, 'password')

    @router.get('/members')
    async def members(request: Request): return await run(request, 'members')

    @router.post('/members')
    async def create(request: Request): return await run(request, 'create')

    @router.post('/members/{ident}/status')
    async def status(ident: str, request: Request): return await run(request, 'status', ident)

    @router.post('/members/{ident}/password')
    async def reset(ident: str, request: Request): return await run(request, 'reset', ident)
    return router

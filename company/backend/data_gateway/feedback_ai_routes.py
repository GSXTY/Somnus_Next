"""Closed, account-session-only endpoints for explicit server feedback AI calls."""
import json
import sqlite3
import threading
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from data_gateway.account_routes import bearer
from data_gateway.accounts import AccountError
from data_gateway.feedback_ai import BODY_LIMIT, failure

METHODS = {'/api/feedback/ai/status': 'GET', '/api/feedback/ai/profile': 'POST',
           '/api/feedback/ai/draft': 'POST'}


def ai_method(path, method):
    return METHODS.get(path) == method


def packet(value, status=200):
    return JSONResponse(value, status_code=status, headers={'Cache-Control': 'no-store', 'Pragma': 'no-cache',
                        'Vary': 'Authorization', 'X-Content-Type-Options': 'nosniff'})


def create_router(service):
    router = APIRouter(prefix='/api/feedback/ai')
    incoming = threading.BoundedSemaphore(2)

    async def dispatch(request, operation):
        reserved = False
        try:
            token = bearer(request)
            user = await run_in_threadpool(service.accounts.me, token)
            if request.query_params:
                raise failure()
            if operation == 'status':
                return packet(await run_in_threadpool(service.status, token))
            if operation == 'profile' and user['role'] != 'admin':
                raise failure('forbidden', 403)
            if not incoming.acquire(blocking=False):
                raise failure('ai_busy', 429)
            reserved = True
            if request.headers.get('content-type', '').partition(';')[0].strip().lower() != 'application/json':
                raise failure()
            limit = BODY_LIMIT if operation == 'draft' else 4096
            lengths = request.headers.getlist('content-length')
            if lengths:
                if len(lengths) != 1 or len(lengths[0]) > 12 or not lengths[0].isascii() or not lengths[0].isdigit():
                    raise failure()
                if int(lengths[0]) > limit:
                    raise failure('request_too_large', 413)
            data = bytearray()
            async for chunk in request.stream():
                if len(data) + len(chunk) > limit:
                    raise failure('request_too_large', 413)
                data.extend(chunk)
            try:
                body = json.loads(data)
                if not isinstance(body, dict):
                    raise ValueError()
            except (ValueError, RecursionError):
                raise failure() from None
            operation = service.draft if operation == 'draft' else service.select
            return packet(await run_in_threadpool(operation, token, body))
        except AccountError as error:
            return packet({'error': {'code': error.code, 'message': error.message}}, error.status)
        except (OSError, sqlite3.Error):
            return packet({'error': {'code': 'ai_unavailable', 'message': 'Server feedback AI is unavailable.'}}, 503)
        finally:
            if reserved:
                incoming.release()

    @router.get('/status')
    async def status(request: Request):
        return await dispatch(request, 'status')

    @router.post('/profile')
    async def profile(request: Request):
        return await dispatch(request, 'profile')

    @router.post('/draft')
    async def draft(request: Request):
        return await dispatch(request, 'draft')

    return router

"""Managed Windows desktop login lease, established only by a real remote /me."""
import threading
import time
import re
import hashlib
import json
import uuid
import weakref

import anyio
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, RedirectResponse

PUBLIC_GET = frozenset(('/api/health', '/api/desktop-login/status',
    '/api/assistant/business-server/status', '/api/assistant/business-server/account/me'))
PUBLIC_POST = frozenset(('/api/desktop-login/verify', '/api/desktop-login/logout',
    '/api/assistant/business-server/save', '/api/assistant/business-server/certificate',
    '/api/assistant/business-server/clear', '/api/assistant/business-server/test',
    '/api/assistant/business-server/account/login', '/api/assistant/business-server/account/logout',
    '/api/assistant/business-server/account/recent/remove'))
LOGIN_ASSET = re.compile(r'/workbench-assets/assets/[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.(?:js|css|png|svg|ico|woff2?|ttf|jpg|webp)\Z')


class DesktopLogin:
    def __init__(self, connection, *, clock=time.time, lease_seconds=60, grace_seconds=300, elapsed_clock=None):
        self.connection = connection
        self.clock, self.lease_seconds = clock, lease_seconds
        self.grace_seconds = min(300,max(0,grace_seconds))
        self.elapsed_clock = elapsed_clock or (time.monotonic if clock is time.time else clock)
        self.lock = threading.RLock()
        self.verify_lock = threading.Lock()
        self.generation = 0
        self.instance_id = uuid.uuid4().hex
        self.runtimes = weakref.WeakSet()
        self.mutations = 0
        self.proof = None
        self.reason = 'login_required'
        self.retryable = False
        self.next_retry_at = None
        self.diagnostics = {}

    def register_runtime(self, runtime):
        """Register a process-local capability owner without retaining its service."""
        with self.lock:
            self.runtimes.add(runtime)

    def _identity(self):
        return dict(generation=self.generation, instance_id=self.instance_id)

    def invalidate(self, reason='login_required', *, retryable=False):
        with self.lock:
            self.generation += 1
            # Revoke synchronously, before a new account credential is written.
            # HostLease.close only sets cancellation events; do not acquire the
            # assistant service lock while holding the login lock.
            for runtime in list(self.runtimes):
                host = runtime.host
                if host is not None:
                    host.close()
            self.proof = None
            self.reason, self.retryable = reason, retryable
            self.next_retry_at = self.clock()+15 if retryable else None

    def begin_mutation(self):
        with self.lock:
            self.mutations += 1
            self.diagnostics = {}
            self.invalidate('authentication_changing')

    def end_mutation(self):
        with self.lock:
            self.mutations -= 1
            self.invalidate('verification_required')

    def _locked(self):
        return dict(authenticated=False, reason=self.reason, connectivity='locked', retryable=self.retryable,
                    next_retry_at=self.next_retry_at, valid_for_seconds=0, verifying=self.verify_lock.locked(), **self._identity(), **self.diagnostics)

    def status(self):
        # No network or connection lock here: a slow remote /me must not stall
        # status polling/IPC. Auth mutations revoke before changing configuration.
        with self.lock:
            proof = self.proof
            if proof is None:
                return self._locked()
            now, tick = self.clock(),self.elapsed_clock()
            if proof['revision'] != self.connection.revision:
                self.invalidate('settings_changed')
                return self._locked()
            if now >= proof['expires_at']:
                self.invalidate('session_expired')
                return self._locked()
            remaining=min(proof['until']-now,proof['deadline_tick']-tick,proof['expires_at']-now)
            if remaining <= 0:
                network=proof['connectivity']=='reconnecting'
                self.invalidate('network_verification_unavailable' if network else 'verification_required',retryable=network)
                return self._locked()
            return dict(authenticated=True,reason=self.reason,connectivity=proof['connectivity'],user=proof['user'],
                        verified_until=now+remaining,valid_for_seconds=remaining,retryable=self.retryable,
                        next_retry_at=self.next_retry_at,account_scope=proof['account_scope'],
                        **self._identity(),**self.diagnostics)

    def _failure(self, error, generation, revision):
        code=getattr(error,'code','verification_failed')
        allowed={'session_expired','configuration_incomplete','account_api_unavailable','tls_error','timeout',
                 'connection_failed','invalid_account_response','secure_storage_unavailable','settings_changed',
                 'forbidden','redirect_refused','account_request_failed'}
        if code not in allowed:code='verification_failed'
        transient=code in ('timeout','connection_failed') or (code=='account_api_unavailable' and getattr(error,'transient',False) is True)
        with self.connection.lock,self.lock:
            if generation != self.generation or self.mutations:
                return self.status()
            if revision != self.connection.revision:
                self.invalidate('settings_changed')
                return self.status()
            proof=self.proof
            if transient and proof is not None:
                now,tick=self.clock(),self.elapsed_clock()
                if now>=proof['expires_at']:
                    self.invalidate('session_expired')
                    return self.status()
                until=min(proof['last_success']+self.grace_seconds,proof['expires_at'])
                deadline=proof['success_tick']+self.grace_seconds
                if now < until and tick < deadline:
                    proof.update(until=until,deadline_tick=deadline,connectivity='reconnecting')
                    self.reason,self.retryable=code,True
                    self.next_retry_at=now+15
                    self.diagnostics.update(last_error=code)
                    return self.status()
            self.diagnostics.update(last_error=code)
            exhausted=transient and bool(self.diagnostics.get('last_verified_at'))
            self.invalidate('network_verification_unavailable' if exhausted else code,retryable=transient)
            return self.status()

    def verify(self):
        with self.lock:
            if self.mutations:return self._locked()
        if not self.verify_lock.acquire(blocking=False):return self.status()
        try:
            with self.connection.lock,self.lock:
                if self.mutations:return self._locked()
                generation,revision=self.generation,self.connection.revision
                snapshot=self.connection.status()
                if snapshot.get('auth_mode')!='account':
                    self.invalidate('login_required')
                    return self.status()
                saved=snapshot.get('account') or {}
                if (not saved.get('authenticated') or not saved.get('user',{}).get('active')
                        or self.clock()>=saved.get('expires_at',0)):
                    self.invalidate('session_expired')
                    return self.status()
            try:
                # BusinessConnection snapshots the credential/revision, performs
                # HTTPS outside its lock, and rejects a changed identity on return.
                result=self.connection.account_me()
                with self.connection.lock,self.lock:
                    if generation != self.generation or self.mutations:return self.status()
                    current=self.connection.status()
                    account=result.get('account') or {}
                    current_account=current.get('account') or {}
                    if (current.get('auth_mode')!='account' or not account.get('authenticated')
                            or not current_account.get('authenticated') or not account.get('user',{}).get('active')
                            or account.get('user')!=current_account.get('user')):
                        self.invalidate('session_expired')
                        return self.status()
                    now,tick=self.clock(),self.elapsed_clock()
                    expiry=min(account['expires_at'],current_account['expires_at'])
                    if now>=expiry:
                        self.invalidate('session_expired')
                        return self.status()
                    until=min(now+self.lease_seconds,expiry)
                    identity = dict(server=current.get('url'),
                        user=account['user'].get('id') or account['user'].get('username'))
                    account_scope = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
                    self.proof=dict(revision=self.connection.revision,until=until,user=account['user'],account_scope=account_scope,
                        expires_at=expiry,last_success=now,success_tick=tick,deadline_tick=tick+self.lease_seconds,
                        connectivity='online')
                    self.reason,self.retryable,self.next_retry_at='verified',False,None
                    self.diagnostics=dict(last_verified_at=now,session_expires_at=expiry,
                        grace_until=min(now+self.grace_seconds,expiry),last_error=None)
                    return self.status()
            except Exception as error:
                return self._failure(error,generation,revision)
        finally:self.verify_lock.release()

    def logout(self):
        self.begin_mutation()
        try:
            try:self.connection.account_logout()
            except Exception:pass
        finally:self.end_mutation()
        return self.status()


class DesktopLoginMiddleware:
    def __init__(self, app, gate, allowed=None):
        self.app, self.gate, self.allowed = app, gate, allowed

    def _native_capability(self, scope, method, path):
        """
        Desktop-shell capabilities that must work before an account is signed in.

        The shell requests its runtime lease at start-up, which is what lets it publish
        the product's data servers to the agent; that request is authenticated by the
        per-launch native secret the shell itself generated. The MCP endpoints under the
        same prefix each validate their own bearer token inside the route.
        """
        if self.allowed is None or scope['type'] != 'http' or method not in ('POST', 'DELETE'):
            return False
        if not path.startswith('/api/assistant/dsh-next-runtime'):
            return False
        if method == 'DELETE':
            if re.fullmatch(r'/api/assistant/dsh-next-runtime/[a-f0-9]{32}', path) is None:
                return False
        elif path != '/api/assistant/dsh-next-runtime' and '/mcp/' not in path:
            return False
        if '/mcp/' in path:
            return True
        try:
            from starlette.requests import Request
            return bool(self.allowed(Request(scope), native=True))
        except Exception:
            return False

    async def __call__(self, scope, receive, send):
        if scope['type'] not in ('http', 'websocket'):
            return await self.app(scope, receive, send)
        path, method = scope.get('path', ''), scope.get('method', 'GET')
        public = (scope['type'] == 'http' and (
            (method == 'GET' and (path in PUBLIC_GET or path == '/workbench-assets/login.html'
                                 or LOGIN_ASSET.fullmatch(path) is not None))
            or (method == 'POST' and path in PUBLIC_POST)))
        if public or self._native_capability(scope, method, path) or (await anyio.to_thread.run_sync(self.gate.status))['authenticated']:
            return await self.app(scope, receive, send)
        if scope['type'] == 'websocket':
            return await send({'type': 'websocket.close', 'code': 1008})
        if method == 'GET' and path in ('/', '/workbench-assets/index.html', '/workbench-assets/embed.html'):
            response = RedirectResponse('/workbench-assets/login.html', status_code=303)
        else:
            response = JSONResponse({'error': {'code': 'desktop_login_required', 'message': '请先登录 Somnus'}},
                                    status_code=401, headers={'Cache-Control': 'no-store'})
        return await response(scope, receive, send)


def create_router(allowed):
    router = APIRouter(prefix='/api/desktop-login')

    async def action(request, method):
        gate = getattr(request.app.state, 'desktop_login_gate', None)
        if gate is None or not allowed(request, native=True):
            return JSONResponse({'error': {'code': 'desktop_required', 'message': '仅可信本机桌面可使用登录入口'}}, status_code=403)
        result = await anyio.to_thread.run_sync(getattr(gate, method))
        return JSONResponse(result, headers={'Cache-Control': 'no-store'})

    @router.get('/status')
    async def status(request: Request): return await action(request, 'status')

    @router.post('/verify')
    async def verify(request: Request): return await action(request, 'verify')

    @router.post('/logout')
    async def logout(request: Request): return await action(request, 'logout')
    return router

"""Synthetic ASGI authorization/health regression; no real accounts or files."""
import asyncio
import contextvars
import hashlib
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import httpx
from fastapi import FastAPI
from server.team_feedback import create_router, FeedbackError

scope = contextvars.ContextVar('feedback-fixture', default='missing')

class FeedbackAuthorizationTests(unittest.IsolatedAsyncioTestCase):
    def app(self, allowed=True):
        app = FastAPI()
        @app.middleware('http')
        async def context(request, call_next):
            token = scope.set(request.headers.get('x-fixture-scope', 'A'))
            try: return await call_next(request)
            finally: scope.reset(token)
        @app.get('/health')
        async def health(): return {'healthy': True}
        app.include_router(create_router(lambda request, native=False: allowed))
        return app

    async def blocked(self, client, path, entered, release, **kwargs):
        # Release pre-fix loop-blocking code from an external watchdog too.
        watchdog = threading.Timer(2, release.set); watchdog.start()
        begin = time.monotonic()
        pending = asyncio.create_task(client.request(kwargs.pop('method', 'GET'), path, **kwargs))
        try:
            self.assertTrue(await asyncio.wait_for(asyncio.to_thread(entered.wait, 1), 1.5))
            health = await asyncio.wait_for(client.get('/health'), .5)
            self.assertEqual(health.status_code, 200)
            self.assertLess(time.monotonic()-begin, 1, 'authorization blocked ASGI loop')
            self.assertFalse(pending.done())
            return pending
        except BaseException:
            release.set(); await pending; raise
        finally:
            watchdog.cancel(); watchdog.join()

    async def test_chat_read_and_discard_keep_context_and_health_responsive(self):
        for method, suffix in [('GET', ''), ('POST', '/discard')]:
            with self.subTest(method=method):
                entered, release, seen = threading.Event(), threading.Event(), []
                def authorize():
                    seen.append((scope.get(), threading.get_ident())); entered.set()
                    if not release.wait(3): raise RuntimeError('fixture timeout')
                store = SimpleNamespace(read=lambda ref: {'actor': scope.get()}, discard=lambda ref, expected: {'actor': scope.get()})
                app = self.app()
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url='http://fixture') as client:
                    with patch('server.feedback_chat_drafts.native_context', lambda state: (None,None,authorize,lambda:store)):
                        options = {'headers': {'x-fixture-scope':'A'}}
                        if method == 'POST': options['json'] = {'expected_draft_scope':'synthetic'}
                        pending = await self.blocked(client, '/api/assistant/team-feedback/ai/chat-drafts/synthetic'+suffix, entered, release, method=method, **options)
                        release.set(); response = await pending
                        self.assertEqual(response.status_code, 200); self.assertEqual(response.json()['actor'], 'A')
                        self.assertTrue(all(value=='A' and ident!=threading.get_ident() for value,ident in seen))

    async def test_draft_auth_read_worker_preserves_context_and_rejects_changed_account(self):
        from server import team_feedback
        for mutate in [False, True]:
            with self.subTest(mutate=mutate):
                entered, release = threading.Event(), threading.Event()
                account = {'id':'A','calls':0}; seen = []
                gate = SimpleNamespace(lock=threading.RLock(), generation=1, status=lambda:{'authenticated':True})
                app=self.app();app.state.business_connection_enabled=True;app.state.desktop_login_gate=gate
                app.state.business_connection=SimpleNamespace(folder=Path('synthetic-unused')/'connection')
                class Client:
                    def __init__(self, connection): pass
                    def _session(self):
                        seen.append(scope.get());account['calls']+=1
                        if account['calls']==2:
                            entered.set()
                            if not release.wait(3): raise RuntimeError('fixture timeout')
                        return {'url':'https://synthetic.invalid','account_session':{'user':{'id':account['id']}}},None,('identity',account['id'])
                class Store:
                    def __init__(self,*args):pass
                    def read(self,key):return {'actor':scope.get(),'draft':None}
                fingerprint=hashlib.sha256(b'https://synthetic.invalid\nA').hexdigest()
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app),base_url='http://fixture') as client:
                    with patch.object(team_feedback,'FeedbackClient',Client),patch('server.feedback_drafts.NativeFeedbackDrafts',Store):
                        pending=await self.blocked(client,'/api/assistant/team-feedback/drafts/synthetic',entered,release,headers={'x-somnus-feedback-draft-scope':fingerprint})
                        if mutate:account['id']='B';gate.generation+=1
                        release.set();response=await pending
                        if mutate:self.assertIn(response.status_code,(401,409));self.assertNotIn('actor',response.json())
                        else:self.assertEqual(response.status_code,200);self.assertEqual(response.json()['actor'],'A')
                        self.assertTrue(seen and all(value=='A' for value in seen))

    async def test_native_denial_remains_403_without_credential_reads(self):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(self.app(False)),base_url='http://fixture') as client:
            with patch('server.feedback_chat_drafts.native_context',side_effect=AssertionError('no credential read')):
                response=await client.get('/api/assistant/team-feedback/ai/chat-drafts/synthetic')
        self.assertEqual(response.status_code,403);self.assertEqual(response.json()['error']['code'],'desktop_required')

if __name__=='__main__':unittest.main()

class FeedbackGateLockTests(unittest.IsolatedAsyncioTestCase):
    app = FeedbackAuthorizationTests.app
    async def test_contended_generation_lock_keeps_health_responsive(self):
        from server import team_feedback
        app=self.app();lock=threading.RLock();held=threading.Event();release=threading.Event()
        def holder():
            with lock:held.set();release.wait(2)
        thread=threading.Thread(target=holder);thread.start();self.assertTrue(held.wait(1))
        gate=SimpleNamespace(lock=lock,generation=1,status=lambda:{'authenticated':True})
        app.state.business_connection_enabled=True;app.state.desktop_login_gate=gate;app.state.business_connection=object()
        class Client:
            def __init__(self,connection):pass
            def _session(self):return {},None,('synthetic','A')
            def call(self,*args,**kwargs):return {'synthetic':True}
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app),base_url='http://fixture') as client:
                with patch.object(team_feedback,'FeedbackClient',Client):
                    begin=time.monotonic();pending=asyncio.create_task(client.get('/api/assistant/team-feedback/overview'))
                    await asyncio.sleep(.02)
                    self.assertEqual((await asyncio.wait_for(client.get('/health'),.5)).status_code,200)
                    self.assertLess(time.monotonic()-begin,1);self.assertFalse(pending.done())
                    release.set();self.assertEqual((await pending).status_code,200)
        finally:release.set();thread.join(3)

    async def test_parallel_authorizations_preserve_separate_request_contexts(self):
        def native_context(state):
            captured=scope.get()
            def authorize():
                time.sleep(.02)
                if scope.get()!=captured:raise FeedbackError('forbidden',403)
            return None,None,authorize,lambda:SimpleNamespace(read=lambda ref:{'actor':scope.get()})
        async with httpx.AsyncClient(transport=httpx.ASGITransport(self.app()),base_url='http://fixture') as client:
            with patch('server.feedback_chat_drafts.native_context',native_context):
                responses=await asyncio.gather(*[client.get('/api/assistant/team-feedback/ai/chat-drafts/synthetic',headers={'x-fixture-scope':value}) for value in ('A','B')])
        self.assertEqual([item.status_code for item in responses],[200,200]);self.assertEqual([item.json()['actor'] for item in responses],['A','B'])

if __name__=='__main__':unittest.main()

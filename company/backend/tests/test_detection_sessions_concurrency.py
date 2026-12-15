"""Synthetic ASGI concurrency: local disk stalls must not block the health endpoint."""
import asyncio
from contextvars import ContextVar
from contextlib import contextmanager
import hashlib
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import httpx
import anyio
from fastapi import FastAPI, Request
from ai_assistant.detection_mcp import DetectionGateway
from server.sessions import AssistantContexts, AssistantContextMiddleware

PAYLOAD=b'time,flow\n'+b'0,1\n'*512
RESOURCE='sha256:'+hashlib.sha256(PAYLOAD).hexdigest()
ACTOR=ContextVar('synthetic_request_actor',default='unbound')

class IoConcurrency(unittest.IsolatedAsyncioTestCase):
    async def exercise(self, app, started, release, path, **request):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://127.0.0.1') as client:
            begun=time.monotonic()
            slow=asyncio.create_task(client.request('POST',path,**request))
            try:
                for _ in range(200):
                    if started.is_set():break
                    await asyncio.sleep(.005)
                self.assertTrue(started.is_set())
                self.assertFalse(slow.done(),'slow I/O must still be in progress when health is dispatched')
                health=await asyncio.wait_for(client.get('/api/health'),.5)
                self.assertEqual(health.status_code,200)
                self.assertEqual(health.json()['actor'],'unbound')
                self.assertLess(time.monotonic()-begun,1.0)
            finally:
                release.set()
            result=await asyncio.wait_for(slow,3)
            return result

    def upload_app(self,gateway):
        app=FastAPI()
        @app.get('/api/health')
        async def health():return {'ok':True,'actor':ACTOR.get()}
        @app.post('/upload')
        async def upload(request:Request):
            token=ACTOR.set('account-A')
            try:return await gateway.ingest('session-a',RESOURCE,'synthetic.csv',len(PAYLOAD),request.stream(),threading.Event())
            finally:ACTOR.reset(token)
        return app

    async def test_upload_write_is_off_loop_and_preserves_worker_context(self):
        with tempfile.TemporaryDirectory() as temporary:
            gateway=DetectionGateway(Path(temporary)/'grants');started=threading.Event();release=threading.Event();actors=[]
            original=gateway._write_upload_chunk
            def slow_write(*args):
                actors.append(ACTOR.get());started.set();release.wait(2);return original(*args)
            with patch.object(gateway,'_write_upload_chunk',slow_write):
                response=await self.exercise(self.upload_app(gateway),started,release,'/upload',content=PAYLOAD)
            self.assertEqual(response.status_code,200);self.assertTrue(response.json()['authorized'])
            self.assertTrue(actors);self.assertEqual(set(actors),{'account-A'})
            self.assertEqual(len(list(gateway.root.glob('*.csv'))),1)

    async def test_upload_sqlite_commit_is_off_loop(self):
        with tempfile.TemporaryDirectory() as temporary:
            gateway=DetectionGateway(Path(temporary)/'grants');started=threading.Event();release=threading.Event();original=gateway.db
            @contextmanager
            def delayed_db():
                started.set();release.wait(2)
                with original() as db:yield db
            with patch.object(gateway,'db',delayed_db):
                response=await self.exercise(self.upload_app(gateway),started,release,'/upload',content=PAYLOAD)
            self.assertEqual(response.status_code,200)
            with original() as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM resources').fetchone()[0],1)

    async def test_isolated_context_identity_disk_io_is_off_loop_and_sets_cookie(self):
        with tempfile.TemporaryDirectory() as temporary:
            contexts=AssistantContexts(temporary);started=threading.Event();release=threading.Event();original=contexts.identity
            def delayed_identity(raw):
                started.set();release.wait(2);return original(raw)
            app=FastAPI();app.add_middleware(AssistantContextMiddleware,contexts=contexts)
            @app.get('/api/health')
            async def health():return {'ok':True,'actor':ACTOR.get()}
            @app.post('/api/assistant/ping')
            async def ping(request:Request):return {'owner':request.scope['state']['assistant_context']}
            with patch.object(contexts,'identity',delayed_identity):
                response=await self.exercise(app,started,release,'/api/assistant/ping')
            self.assertEqual(response.status_code,200);owner=response.json()['owner']
            self.assertRegex(owner,r'^[a-f0-9]{64}$')
            self.assertIn('HttpOnly',response.headers['set-cookie'])
            self.assertTrue((Path(temporary)/'browser_sessions'/(owner+'.session')).is_file())

    async def test_cancelled_upload_cleans_only_its_partial_and_releases_capacity(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary)/'grants';root.mkdir();old=root/'historical.csv';old.write_bytes(b'keep historical source')
            gateway=DetectionGateway(root);started=threading.Event();release=threading.Event();scopes=[];original=gateway._write_upload_chunk
            def delayed_write(*args):
                started.set();release.wait(2);return original(*args)
            async def chunks():
                yield PAYLOAD
                await anyio.sleep(0)
            async def upload():
                with anyio.CancelScope() as scope:
                    scopes.append(scope)
                    await gateway.ingest('session-a',RESOURCE,'synthetic.csv',len(PAYLOAD),chunks(),threading.Event())
            with patch.object(gateway,'_write_upload_chunk',delayed_write):
                task=asyncio.create_task(upload())
                try:
                    for _ in range(200):
                        if started.is_set():break
                        await asyncio.sleep(.005)
                    self.assertTrue(started.is_set());scopes[0].cancel()
                finally:release.set()
                await asyncio.wait_for(task,3)
            self.assertEqual(old.read_bytes(),b'keep historical source')
            self.assertEqual(list(root.glob('*.csv')),[old])
            self.assertFalse((root/'capabilities.sqlite3').exists())
            for _ in range(4):self.assertTrue(gateway.uploads.acquire(blocking=False))
            self.assertFalse(gateway.uploads.acquire(blocking=False))
            for _ in range(4):gateway.uploads.release()

if __name__=='__main__':unittest.main()

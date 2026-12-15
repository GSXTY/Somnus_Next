"""Real ASGI concurrency regression; synthetic workers only, no database or network."""
import asyncio, os, tempfile, threading, time, unittest
from types import SimpleNamespace
from unittest.mock import patch
import httpx
import anyio
from server.app import create_app
from server.remote_data import RemoteData
from agent_core.sql_access import SqlAccessError

class SqlResponsivenessTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.folder=tempfile.TemporaryDirectory(prefix='somnus-sql-concurrency-')
        self.env=patch.dict(os.environ,{'AI_AGENT_DATA_DIR':self.folder.name,'SHARE_MODE':'0'});self.env.start()
        with patch.object(RemoteData,'from_env',return_value=RemoteData()):
            self.app=create_app(self.folder.name,session_mode='isolated',mcp_management=False)
        self.lifetime=self.app.router.lifespan_context(self.app);await self.lifetime.__aenter__()
        self.client=httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app),base_url='http://testserver')
        self.settings=patch('agent_core.sql_access.SqlSettings.from_env',return_value=SimpleNamespace(description='synthetic',driver='sqlite',max_rows=10));self.settings.start()
    async def asyncTearDown(self):
        self.settings.stop();await self.client.aclose();await self.lifetime.__aexit__(None,None,None);self.env.stop();self.folder.cleanup()
    async def check_blocked(self,route,target,body):
        entered,release=threading.Event(),threading.Event()
        def slow(*args):entered.set();release.wait(2);return {'synthetic':True}
        with patch(target,side_effect=slow),patch('agent_core.sql_access.schema',return_value=[]):
            start=time.perf_counter();pending=asyncio.create_task(self.client.post(route,json=body))
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait,1))
                responses=await asyncio.gather(self.client.get('/api/health'),self.client.get('/api/sql/schema'))
                self.assertEqual([r.status_code for r in responses],[200,200])
                self.assertLess(time.perf_counter()-start,.7,'SQL/model blocks unrelated ASGI requests')
                self.assertFalse(pending.done())
            finally:
                release.set();response=await asyncio.wait_for(pending,3)
            self.assertEqual(response.json(),{'synthetic':True})
    async def test_slow_query_leaves_health_and_schema_responsive(self):
        await self.check_blocked('/api/sql/query','agent_core.sql_access.run',{'sql':'SELECT 1'})
    async def test_slow_model_leaves_health_and_schema_responsive(self):
        await self.check_blocked('/api/sql/ask','agent_core.sql_agent.ask',{'question':'synthetic'})
    async def test_policy_errors_and_invalid_body_stay_400(self):
        for route,target,body in [('/api/sql/query','agent_core.sql_access.run',{'sql':'DROP TABLE x'}),('/api/sql/ask','agent_core.sql_agent.ask',{'question':'synthetic'})]:
            with patch(target,side_effect=SqlAccessError('synthetic policy denial')) as worker:
                response=await self.client.post(route,json=body);self.assertEqual(response.status_code,400);self.assertEqual(response.json(),{'error':'synthetic policy denial'});worker.assert_called_once()
            with patch(target) as worker:
                response=await self.client.post(route,json=['invalid']);self.assertEqual(response.status_code,400);worker.assert_not_called()
    async def test_routing_configuration_lock_does_not_block_health(self):
        entered,release=threading.Event(),threading.Event()
        def selected(_):
            entered.set();release.wait(2);return RemoteData()
        with patch.object(RemoteData,'sql_remote_data',property(selected),create=True),patch('agent_core.sql_access.schema',return_value=[]):
            start=time.perf_counter();pending=asyncio.create_task(self.client.get('/api/sql/schema'))
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait,1))
                health=await self.client.get('/api/health');self.assertEqual(health.status_code,200)
                self.assertLess(time.perf_counter()-start,.7);self.assertFalse(pending.done())
            finally:
                release.set();response=await asyncio.wait_for(pending,3)
            self.assertEqual(response.status_code,200)
    async def test_health_does_not_queue_behind_a_full_business_worker_pool(self):
        entered,release=threading.Event(),threading.Event()
        limiter=anyio.to_thread.current_default_thread_limiter();original=limiter.total_tokens
        def slow(*args):entered.set();release.wait(2);return {'synthetic':True}
        try:
            limiter.total_tokens=1
            with patch('agent_core.sql_access.run',side_effect=slow):
                pending=asyncio.create_task(self.client.post('/api/sql/query',json={'sql':'SELECT 1'}))
                try:
                    self.assertTrue(await asyncio.to_thread(entered.wait,1));start=time.perf_counter()
                    health=await self.client.get('/api/health');self.assertEqual(health.status_code,200)
                    self.assertLess(time.perf_counter()-start,.7);self.assertFalse(pending.done())
                finally:
                    release.set();await asyncio.wait_for(pending,3)
        finally:limiter.total_tokens=original

if __name__=='__main__':unittest.main()

"""Public expert ASGI routes preserve account context while blocking I/O runs off-loop."""
import asyncio
from contextvars import ContextVar
import os
from pathlib import Path
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import httpx
from server.app import create_app
from server.remote_data import RemoteData
from server import expert_runs

class ExpertResponsivenessTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.folder=tempfile.TemporaryDirectory(prefix='somnus-expert-concurrency-')
        self.env=patch.dict(os.environ,{'AI_AGENT_DATA_DIR':self.folder.name,'SHARE_MODE':'0'});self.env.start()
        with patch.object(RemoteData,'from_env',return_value=RemoteData()):
            self.app=create_app(self.folder.name,session_mode='isolated',mcp_management=False)
        self.scope=ContextVar('synthetic_request_scope',default='a'*64)
        self.generation,self.instance=1,'synthetic-instance'
        self.app.state.desktop_login_gate=SimpleNamespace(status=lambda:{'authenticated':True,'account_scope':self.scope.get(),'generation':self.generation,'instance_id':self.instance})
        self.lifetime=self.app.router.lifespan_context(self.app);await self.lifetime.__aenter__()
        self.client=httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app),base_url='http://testserver')
    async def asyncTearDown(self):
        await self.client.aclose();await self.lifetime.__aexit__(None,None,None);self.env.stop();self.folder.cleanup()
    async def test_all_five_expert_io_routes_leave_health_responsive(self):
        report=Path(self.folder.name)/'synthetic.html';report.write_text('synthetic report',encoding='utf-8')
        cases=[('start','POST','/api/expert/runs',{'id':'synthetic'}),('summary','GET','/api/expert/runs/synthetic',{'id':'synthetic'}),('events','GET','/api/expert/runs/synthetic/events',[]),('analysis','GET','/api/expert/runs/synthetic/analysis',{'id':'synthetic'}),('report_file','GET','/api/expert/runs/synthetic/report',(report,'text/html'))]
        for operation,method,route,result in cases:
            with self.subTest(operation=operation):
                entered,release=threading.Event(),threading.Event();seen=[]
                def slow(*args):
                    seen.append((expert_runs._account_scope.get(),threading.get_ident()));entered.set();release.wait(2);return result
                with patch.object(expert_runs,operation,side_effect=slow):
                    start=time.perf_counter();pending=asyncio.create_task(self.client.request(method,route,content=b'synthetic csv' if method=='POST' else None))
                    try:
                        self.assertTrue(await asyncio.to_thread(entered.wait,1))
                        health=await self.client.get('/api/health');self.assertEqual(health.status_code,200)
                        self.assertLess(time.perf_counter()-start,.7);self.assertFalse(pending.done())
                    finally:
                        release.set();response=await asyncio.wait_for(pending,3)
                    self.assertEqual(response.status_code,200)
                    if operation=='events':self.assertEqual(response.json(),{'events':[]})
                    elif operation=='report_file':self.assertEqual(response.text,'synthetic report')
                    else:self.assertEqual(response.json(),result)
                    self.assertEqual(seen[0][0],'a'*64);self.assertNotEqual(seen[0][1],threading.get_ident())
                    self.assertIsNone(expert_runs._account_scope.get())
    async def test_concurrent_accounts_remain_separate_inside_real_scope_proxy(self):
        barrier=threading.Barrier(2)
        def analysis(_):
            before=expert_runs._account_scope.get();barrier.wait(2)
            return {'before':before,'after':expert_runs._account_scope.get()}
        async def request(scope):
            token=self.scope.set(scope)
            try:return await self.client.get('/api/expert/runs/synthetic/analysis')
            finally:self.scope.reset(token)
        with patch.object(expert_runs,'analysis',side_effect=analysis):
            first,second=await asyncio.gather(request('a'*64),request('b'*64))
        self.assertEqual(first.json(),{'before':'a'*64,'after':'a'*64})
        self.assertEqual(second.json(),{'before':'b'*64,'after':'b'*64})
        self.assertIsNone(expert_runs._account_scope.get())
    async def test_validation_and_missing_report_errors_are_preserved(self):
        for operation,method,route,error,status in [('start','POST','/api/expert/runs',ValueError('synthetic invalid csv'),400),('summary','GET','/api/expert/runs/missing',KeyError('missing'),404),('events','GET','/api/expert/runs/missing/events',KeyError('missing'),404),('analysis','GET','/api/expert/runs/missing/analysis',ValueError('synthetic invalid report'),422),('report_file','GET','/api/expert/runs/missing/report',KeyError('missing'),404)]:
            with self.subTest(operation=operation),patch.object(expert_runs,operation,side_effect=error):
                response=await self.client.request(method,route,content=b'synthetic csv' if method=='POST' else None)
                self.assertEqual(response.status_code,status);self.assertIsNone(expert_runs._account_scope.get())
    async def test_same_scope_new_generation_or_instance_rejects_late_analysis(self):
        for field in ('generation','instance'):
            with self.subTest(field=field):
                entered,release=threading.Event(),threading.Event();seen=[]
                def blocked(_):
                    seen.append(expert_runs._account_scope.get());entered.set();release.wait(2);return {'old':'synthetic A evidence'}
                with patch.object(expert_runs,'analysis',side_effect=blocked):
                    pending=asyncio.create_task(self.client.get('/api/expert/runs/synthetic/analysis'))
                    try:
                        self.assertTrue(await asyncio.to_thread(entered.wait,1))
                        if field=='generation':self.generation+=2  # A -> B -> A is the same scope with a new lease.
                        else:self.instance='replacement-instance'
                    finally:release.set()
                    response=await asyncio.wait_for(pending,3)
                self.assertEqual(response.status_code,409);self.assertNotIn('evidence',response.text)
                self.assertEqual(seen,['a'*64]);self.assertIsNone(expert_runs._account_scope.get())
    async def test_accepted_start_is_not_repeated_or_rolled_back_on_account_change(self):
        accepted=[]
        def start(*args):
            accepted.append(expert_runs._account_scope.get());self.generation+=1;return {'id':'accepted-synthetic'}
        with patch.object(expert_runs,'start',side_effect=start) as worker:
            response=await self.client.post('/api/expert/runs',content=b'synthetic csv')
        self.assertEqual(response.status_code,409);worker.assert_called_once();self.assertEqual(accepted,['a'*64])
    async def test_file_revalidates_before_response_headers(self):
        from fastapi.responses import FileResponse
        report=Path(self.folder.name)/'bound.html';report.write_text('old synthetic evidence',encoding='utf-8')
        original=FileResponse.__call__
        async def changed(response,scope,receive,send):
            self.generation+=1
            return await original(response,scope,receive,send)
        with patch.object(expert_runs,'report_file',return_value=(report,'text/html')),patch.object(FileResponse,'__call__',new=changed):
            response=await self.client.get('/api/expert/runs/synthetic/report')
        self.assertEqual(response.status_code,409);self.assertNotIn('evidence',response.text)
    async def test_unauthenticated_expert_read_never_starts_worker(self):
        self.app.state.desktop_login_gate=SimpleNamespace(status=lambda:{'authenticated':False})
        with patch.object(expert_runs,'analysis') as worker:
            response=await self.client.get('/api/expert/runs/synthetic/analysis')
        self.assertEqual(response.status_code,401);worker.assert_not_called()

if __name__=='__main__':unittest.main()

"""No sockets, real detectors, credentials, or patient CSVs: exercise the actual MCP/capability handlers."""
import asyncio
import copy
import hashlib
import json
import shutil
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from ai_assistant.detection_mcp import DetectionGateway, DetectionMcp, DetectionError, TOOLS, MAX_RESPONSE_BYTES

PAYLOAD = b'time,flow\n' + b'0,1\n' * 512
RESOURCE = 'sha256:' + hashlib.sha256(PAYLOAD).hexdigest()


def drive(operation):
    # Worker-backed ingestion needs a real event loop, still with no sockets.
    return asyncio.run(operation)


async def chunks(data=PAYLOAD, cancel=None):
    for start in range(0, len(data), 127):
        yield data[start:start + 127]
        if cancel is not None: cancel.set()


class FakeDetector:
    def __init__(self, folder):
        self.folder, self.runs, self.started = folder, {}, 0
        self.packet = {'reviewed_events': [dict(candidate_id='R' + str(i), type='reduced', start_s=i, end_s=i + 12, reason='recorded', source_name='C:/private/not-returned') for i in range(81)],
                       'decision_evidence_version': 1, 'decision_evidence': [dict(stage='review', candidate_id='Q1', source_candidate_id='Q1', published_candidate_id='R1', status='uncertain', verification={'evidence': {'remaining_fractions': [0, .2]}})]}

    def start_file(self, source, name, mode, expected_sha256):
        self.started += 1
        target = self.folder / ('run' + str(self.started) + '.csv')
        shutil.copyfile(source, target)
        ident = '20261202-100000-' + str(self.started).zfill(6)
        self.runs[ident] = SimpleNamespace(id=ident, csv_path=target, mode=mode, status='running', stage='reading', source_sha256=expected_sha256, error='api_key=SECRET C:/private/python.exe', lines=['SECRET'])
        return {'id': ident, 'lines': ['SECRET'], 'error': 'C:/private/python.exe'}

    def get(self, ident): return self.runs[ident]
    def analysis(self, ident): return self.packet


class DetectionMcpTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.backend = FakeDetector(self.root)
        self.gateway = DetectionGateway(self.root / 'grants', self.backend)
        self.cancel = threading.Event()
        self.mcp = DetectionMcp(self.gateway, self.cancel)

    def tearDown(self): self.tmp.cleanup()

    def upload(self, scope='session-a', data=PAYLOAD, resource=RESOURCE, cancel=None):
        return drive(self.gateway.ingest(scope, resource, 'synthetic.csv', len(data), chunks(data, cancel), cancel or self.cancel))

    def call(self, name, args, scope='session-a', approved=False):
        result = self.mcp.dispatch({'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}}, scope, approved)['result']
        return result['isError'], json.loads(result['content'][0]['text'])

    def start(self):
        self.upload()
        error, result = self.call('start_detection', {'resource_id': RESOURCE}, approved=True)
        self.assertFalse(error)
        return result['job_token']

    def test_catalog_works_without_database_and_lease_revocation(self):
        self.assertFalse(self.gateway.root.exists())
        listing = self.mcp.dispatch({'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'})
        self.assertEqual({item['name'] for item in listing['result']['tools']}, {item['name'] for item in TOOLS})
        self.assertFalse(self.gateway.root.exists())
        self.assertTrue(self.mcp.allows(self.mcp.token))
        self.cancel.set()
        self.assertFalse(self.mcp.allows(self.mcp.token))

    def test_scope_mode_path_and_confirmation_are_not_model_controlled(self):
        self.upload()
        for args in [{'resource_id': RESOURCE, 'conversation_id': 'session-b'}, {'resource_id': 'C:/private/data.csv'}, {'resource_id': RESOURCE, 'mode': 'bogus'}, {'resource_id': RESOURCE, 'confirmed': True}]:
            self.assertTrue(self.call('start_detection', args, approved=True)[0])
        self.assertTrue(self.call('start_detection', {'resource_id': RESOURCE}, scope='session-b', approved=True)[0])
        self.assertTrue(self.call('start_detection', {'resource_id': RESOURCE, 'mode': 'deep'})[0])
        self.assertEqual(self.backend.started, 0)

    def test_flow_is_nonblocking_owned_paged_and_reuses_completed_work(self):
        token = self.start()
        self.assertEqual(self.backend.started, 1)
        self.assertEqual(self.call('get_detection_status', {'job_token': token})[1]['status'], 'running')
        self.assertTrue(self.call('get_detection_status', {'job_token': token}, scope='session-b')[0])
        self.assertTrue(self.call('get_detection_status', {'job_token': next(iter(self.backend.runs))})[0])
        run = next(iter(self.backend.runs.values())); run.status = 'done'
        error, page = self.call('get_detection_result', {'job_token': token, 'offset': 3, 'limit': 2})
        self.assertFalse(error); self.assertEqual(page['total'], 81); self.assertEqual(page['next_offset'], 5)
        self.assertEqual([row['candidate_id'] for row in page['items']], ['R3', 'R4'])
        self.assertEqual(page['counts']['by_type'], {'reduced': 81})
        self.assertNotIn('private', json.dumps(page))
        self.assertTrue(self.call('get_detection_result', {'job_token': token, 'limit': 51})[0])
        self.assertTrue(self.call('get_detection_result', {'job_token': token, 'offset': True})[0])
        error, again = self.call('start_detection', {'resource_id': RESOURCE}, approved=True)
        self.assertFalse(error); self.assertTrue(again['reused']); self.assertEqual(again['job_token'], token)
        self.assertEqual(self.backend.started, 1)

    def test_workspace_references_bind_original_job_and_never_restart_or_hash_on_listing(self):
        token = self.start()
        ref = self.call('get_detection_status', {'job_token': token})[1]['report_ref']
        self.assertRegex(ref, r'^view_[a-f0-9]{64}$')
        with patch.object(self.backend, 'get', side_effect=AssertionError('list must not restore or hash CSV')):
            listed = self.gateway.workspace_tasks()['items']
        self.assertEqual(listed[0]['report_ref'], ref)
        self.assertNotIn('scope', listed[0]); self.assertNotIn('job_token', listed[0])
        row, run = self.gateway.workspace_job(ref)
        self.assertEqual(row['token'], token); self.assertEqual(run.csv_path.read_bytes(), PAYLOAD)
        self.assertEqual(self.backend.started, 1)
        for bad in (token, next(iter(self.backend.runs)), 'view_' + '0' * 64, '../private.csv'):
            with self.assertRaises(DetectionError): self.gateway.workspace_job(bad)
        restored = DetectionGateway(self.gateway.root, self.backend)
        self.assertEqual(restored.workspace_metadata(ref)['name'], 'synthetic.csv')
        run.csv_path.write_bytes(b'tampered')
        with self.assertRaises(DetectionError): restored.workspace_job(ref)
        self.assertEqual(self.backend.started, 1)

    def test_evidence_is_recorded_identity_not_reclassification_and_large_preview_is_bounded(self):
        token = self.start(); next(iter(self.backend.runs.values())).status = 'done'
        original = copy.deepcopy(self.backend.packet)
        error, result = self.call('get_event_evidence', {'job_token': token, 'event_id': 'R1', 'limit': 1})
        self.assertFalse(error); self.assertEqual(result['items'], original['decision_evidence'])
        error, source = self.call('get_event_evidence', {'job_token': token, 'event_id': 'Q1'})
        self.assertFalse(error); self.assertEqual(source['items'], result['items'])
        self.backend.packet['decision_evidence'][0]['verification']['evidence']['measured_weak_lobes'] = [{'excursion': i} for i in range(20000)]
        error, preview = self.call('get_event_evidence', {'job_token': token, 'event_id': 'R1', 'limit': 1})
        self.assertFalse(error); self.assertTrue(preview['truncated']); self.assertTrue(preview['truncated_fields'])
        self.assertEqual(preview['items'][0]['status'], 'uncertain')
        self.assertLess(len(json.dumps(preview).encode()), MAX_RESPONSE_BYTES)
        self.assertEqual(len(self.backend.packet['decision_evidence'][0]['verification']['evidence']['measured_weak_lobes']), 20000)

    def test_interrupted_restore_and_source_integrity(self):
        token = self.start(); run = next(iter(self.backend.runs.values()))
        run.source_sha256 = ''; run.status = 'failed'; run.mode = ''
        restored = DetectionGateway(self.gateway.root, self.backend)
        mcp = DetectionMcp(restored, threading.Event())
        body = {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': 'get_detection_status', 'arguments': {'job_token': token}}}
        packet = mcp.dispatch(body, 'session-a')['result']; value = json.loads(packet['content'][0]['text'])
        self.assertFalse(packet['isError']); self.assertEqual(value['status'], 'failed'); self.assertEqual(value['mode'], 'light')
        self.assertNotIn('SECRET', json.dumps(value)); self.assertNotIn('private', json.dumps(value))
        run.csv_path.write_bytes(b'x' * len(PAYLOAD))
        self.assertTrue(mcp.dispatch(body, 'session-a')['result']['isError'])

    def test_failed_and_cancelled_uploads_cleanup_only_their_own_partial_file(self):
        self.upload()
        existing = set(self.gateway.root.glob('*.csv'))
        with self.assertRaises(DetectionError): self.upload(data=PAYLOAD + b'x')
        self.assertEqual(set(self.gateway.root.glob('*.csv')), existing)
        cancel = threading.Event()
        with self.assertRaises(DetectionError): self.upload(cancel=cancel)
        self.assertEqual(set(self.gateway.root.glob('*.csv')), existing)
        self.assertEqual(self.backend.started, 0)

    def test_unexpected_backend_error_is_sanitized(self):
        token = self.start()
        with patch.object(self.backend, 'get', side_effect=RuntimeError('api_key=SECRET C:/private/python.exe')):
            error, result = self.call('get_detection_status', {'job_token': token})
        self.assertTrue(error); self.assertNotIn('SECRET', json.dumps(result)); self.assertNotIn('private', json.dumps(result))


class DetectionHandlerTests(unittest.TestCase):
    upload = DetectionMcpTests.upload
    call = DetectionMcpTests.call
    start = DetectionMcpTests.start
    tearDown = DetectionMcpTests.tearDown
    # Reuse fixtures only; core tests are exercised by the base class above.
    def setUp(self):
        DetectionMcpTests.setUp(self)
        import os
        from fastapi import FastAPI
        from ai_assistant.asgi import create_router
        from ai_assistant.service import AssistantService, Config
        self.env = patch.dict(os.environ, {'SOMNUS_DSH_CONFIGURED_PROVIDERS': '1', 'SOMNUS_PROFILE_CONFIG_ONLY': '1', 'SHARE_MODE': ''})
        self.env.start(); self.addCleanup(self.env.stop)
        self.service = AssistantService(self.root / 'assistant.sqlite3', Config('', '', ''))
        self.service.dsh_next_runtime.detection_gateway = self.gateway
        self.app = FastAPI(); self.app.state.assistant_service = self.service; self.app.state.session_mode = 'shared'
        with patch.dict(os.environ, {'RESPIRATORY_VIEWER_PROJECT_TOKEN': 'b' * 64}), patch('ai_assistant.project_access.sys.platform', 'win32'):
            self.router = create_router()
        async def immediate(function, *args): return function(*args)
        worker = patch('ai_assistant.asgi.anyio.to_thread.run_sync', immediate)
        worker.start(); self.addCleanup(worker.stop)
        status, self.lease = self.request('/api/assistant/dsh-next-runtime', headers={'X-Data-Agent-Native': 'b' * 64})
        self.assertEqual(status, 200)
        self.base = '/api/assistant/dsh-next-runtime/' + self.lease['id'] + '/detection'

    def request(self, path, *, headers=None, data=b'', body=None, method='POST', raw=False):
        from starlette.requests import Request
        from starlette.routing import Match
        if body is not None: data = json.dumps(body).encode()
        path, _, query = path.partition('?')
        scope = dict(type='http', method=method, scheme='http', path=path, raw_path=path.encode(), query_string=query.encode(), root_path='',
                     server=('127.0.0.1', 9876), client=('127.0.0.1', 30000), app=self.app,
                     headers=[(b'host', b'127.0.0.1:9876'), *[(key.lower().encode(), value.encode()) for key, value in (headers or {}).items()]])
        async def receive(): return dict(type='http.request', body=data, more_body=False)
        for route in self.router.routes:
            match, child = route.matches(scope)
            if match is Match.FULL:
                response = drive(route.endpoint(request=Request(dict(scope, **child), receive), **child.get('path_params', {})))
                return response.status_code, response if raw else json.loads(response.body)
        self.fail('Actual ASGI route missing: ' + path)

    def test_actual_asgi_upload_start_poll_result_evidence_and_scope_rejection(self):
        data_servers = self.lease['data_servers']
        self.assertCountEqual([server['id'] for server in data_servers],
                              ['database', 'text-to-sql', 'feedback-records'])
        token = self.lease['detection']['token']
        data_tokens = [server['token'] for server in data_servers]
        self.assertEqual(len(set([token, *data_tokens])), len(data_tokens) + 1)
        for server in data_servers:
            with self.subTest(data_server=server['id']):
                self.assertRegex(server['token'], r'\A[a-f0-9]{64}\Z')
                status, _ = self.request(self.base + '/mcp',
                    headers={'Authorization': 'Bearer ' + server['token']},
                    body={'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'})
                self.assertEqual(status, 403)
        headers = {'Authorization': 'Bearer ' + token, 'X-Somnus-Detection-Scope': 'session-a'}
        upload = dict(headers, **{'X-Somnus-Resource-Id': RESOURCE, 'X-Somnus-File-Name': 'synthetic.csv', 'X-Somnus-File-Bytes': str(len(PAYLOAD))})
        self.assertEqual(self.request(self.base + '/resources', headers=upload, data=PAYLOAD)[0], 200)
        def rpc(name, args, hdr=headers):
            return self.request(self.base + '/mcp', headers=hdr, body={'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}})
        status, denied = rpc('start_detection', {'resource_id': RESOURCE})
        self.assertEqual(status, 200); self.assertTrue(denied['result']['isError']); self.assertEqual(self.backend.started, 0)
        _, started = rpc('start_detection', {'resource_id': RESOURCE}, dict(headers, **{'X-Somnus-Detection-Approved': 'allowed-once'}))
        job = json.loads(started['result']['content'][0]['text'])['job_token']
        _, progress = rpc('get_detection_status', {'job_token': job})
        self.assertEqual(json.loads(progress['result']['content'][0]['text'])['status'], 'running')
        next(iter(self.backend.runs.values())).status = 'done'
        for name, args in [('get_detection_result', {'job_token': job, 'limit': 2}), ('get_event_evidence', {'job_token': job, 'event_id': 'R1'})]:
            status, result = rpc(name, args); self.assertEqual(status, 200); self.assertFalse(result['result']['isError'])
        _, rejected = rpc('get_detection_status', {'job_token': job}, dict(headers, **{'X-Somnus-Detection-Scope': 'session-b'}))
        self.assertTrue(rejected['result']['isError'])
        self.assertEqual(self.request(self.base + '/mcp', headers={'Authorization': 'Bearer ' + '0' * 64}, body={})[0], 403)


    def test_desktop_workspace_requires_user_desktop_auth_and_loads_same_task(self):
        gateway = self.app.state.assistant_service.dsh_next_runtime.detection_gateway
        drive(gateway.ingest('session-a', RESOURCE, 'synthetic.csv', len(PAYLOAD), chunks(PAYLOAD), threading.Event()))
        started = gateway.call('session-a', 'start_detection', {'resource_id': RESOURCE}, approved=True)
        base = '/api/assistant/detection-workspace/tasks'
        native = {'X-Data-Agent-Native': 'b' * 64}
        self.assertEqual(self.request(base, method='GET')[0], 403)
        status, listing = self.request(base, method='GET', headers=native)
        self.assertEqual(status, 200); ref = listing['items'][0]['report_ref']
        self.assertEqual(ref, started['report_ref'])
        self.assertEqual(self.request(base + '/' + ref, method='GET', headers=native)[1]['status'], 'running')
        self.assertEqual(self.request(base + '/' + ref + '/analysis', method='GET', headers=native)[0], 409)
        status, file = self.request(base + '/' + ref + '/csv', method='GET', headers=native, raw=True)
        self.assertEqual(status, 200); self.assertEqual(Path(file.path).read_bytes(), PAYLOAD)
        next(iter(self.backend.runs.values())).status = 'done'
        status, report = self.request(base + '/' + ref + '/analysis', method='GET', headers=native)
        self.assertEqual(status, 200); self.assertEqual(report, self.backend.packet)
        self.assertEqual(self.backend.started, 1)


class StreamStartTests(unittest.TestCase):
    def test_stream_file_and_existing_bytes_start_share_original_deduplication_without_running_detector(self):
        from server import expert_runs
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); source = root / 'source.csv'; source.write_bytes(PAYLOAD)
            runs = root / 'runs'; runs.mkdir()
            with patch.object(expert_runs, 'detector_dir', return_value=root), patch.object(expert_runs, 'interpreter', return_value='synthetic'), patch.object(expert_runs, 'runs_root', return_value=runs), patch.dict(expert_runs._runs, {}, clear=True), patch.object(expert_runs.threading, 'Thread') as thread:
                first = expert_runs.start_file(source, 'synthetic.csv', 'light', RESOURCE[7:])
                again = expert_runs.start(PAYLOAD, 'synthetic.csv', 'light')
                self.assertEqual(first['id'], again['id']); self.assertEqual(thread.return_value.start.call_count, 1)
                run = expert_runs.get(first['id']); self.assertEqual(run.csv_path.read_bytes(), PAYLOAD)
                with self.assertRaises(ValueError): expert_runs.start_file(source, 'synthetic.csv', 'light', '0' * 64)
                self.assertEqual(source.read_bytes(), PAYLOAD)



class AccountHttpFlow(DetectionHandlerTests):
    # Reuse the handler fixture and the original wire-contract checks above.
    def account_gate(self):
        runtime=self.service.dsh_next_runtime
        gateway_for_account=runtime.gateway_for_account
        def with_fake_detector(scope=None):
            gateway=gateway_for_account(scope)
            gateway.backend=self.backend
            return gateway
        runtime.gateway_for_account=with_fake_detector
        self.state=dict(authenticated=True,account_scope='a'*64,generation=1,instance_id='test-instance')
        self.app.state.desktop_login_gate=SimpleNamespace(status=lambda:dict(self.state),register_runtime=lambda runtime:None)

    def test_account_http_flow_preserves_same_report_and_rejects_other_account(self):
        self.account_gate()
        native={'X-Data-Agent-Native':'b'*64}
        status,lease=self.request('/api/assistant/dsh-next-runtime',headers=native)
        self.assertEqual(status,200)
        base='/api/assistant/dsh-next-runtime/'+lease['id']+'/detection'
        headers={'Authorization':'Bearer '+lease['detection']['token'],'X-Somnus-Detection-Scope':'session-a'}
        upload=dict(headers,**{'X-Somnus-Resource-Id':RESOURCE,'X-Somnus-File-Name':'synthetic.csv','X-Somnus-File-Bytes':str(len(PAYLOAD))})
        self.assertEqual(self.request(base+'/resources',headers=upload,data=PAYLOAD)[0],200)
        def rpc(name,args):
            status,packet=self.request(base+'/mcp',headers=dict(headers,**{'X-Somnus-Detection-Approved':'allowed-once'}),body={'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':name,'arguments':args}})
            self.assertEqual(status,200);self.assertFalse(packet['result']['isError'])
            return json.loads(packet['result']['content'][0]['text'])
        started=rpc('start_detection',{'resource_id':RESOURCE})
        self.assertEqual(rpc('get_detection_status',{'job_token':started['job_token']})['status'],'running')
        next(iter(self.backend.runs.values())).status='done'
        self.assertEqual(rpc('get_detection_result',{'job_token':started['job_token']})['status'],'done')
        workspace='/api/assistant/detection-workspace/tasks'
        ref=started['report_ref']
        self.assertEqual(self.request(workspace,method='GET',headers=native)[1]['items'][0]['report_ref'],ref)
        self.assertEqual(self.request(workspace+'/'+ref+'/analysis',method='GET',headers=native)[0],200)
        report=self.root/'reviewed_events.csv';report.write_text('type,start_s,end_s\nreduced,0,12')
        self.backend.report_file=lambda ident,name:(report,'text/csv')
        report_response=self.request(workspace+'/'+ref+'/report',method='GET',headers=native,raw=True)
        self.assertEqual(report_response[0],200)
        self.assertEqual(Path(report_response[1].path).read_text(),report.read_text())
        for bad in ('../secret.csv','comparison.html','config.json'):
            self.assertEqual(self.request(workspace+'/'+ref+'/report?name='+bad,method='GET',headers=native)[0],400)
        response=self.request(workspace+'/'+ref+'/csv',method='GET',headers=native,raw=True)[1]
        self.assertEqual(Path(response.path).read_bytes(),PAYLOAD)
        self.state.update(account_scope='b'*64,generation=2)
        status,new=self.request('/api/assistant/dsh-next-runtime',headers=native)
        self.assertEqual(status,200)
        self.assertEqual(self.request(workspace,method='GET',headers=native)[1]['items'],[])
        for suffix in ('','/analysis','/csv','/report'):
            self.assertEqual(self.request(workspace+'/'+ref+suffix,method='GET',headers=native)[0],403)
        self.assertEqual(self.request(base+'/mcp',headers=headers,body={'jsonrpc':'2.0','id':1,'method':'tools/list'})[0],403)
        self.assertEqual(self.backend.started,1)
        self.assertTrue(next(iter(self.backend.runs.values())).csv_path.exists())

    def test_mutation_during_open_revokes_newly_created_stale_lease(self):
        self.account_gate()
        runtime=self.service.dsh_next_runtime
        original=runtime.open
        def raced(remote,scope=None,*args):
            self.state.update(authenticated=False,generation=2)
            return original(remote,scope,*args)
        runtime.open=raced
        status,_=self.request('/api/assistant/dsh-next-runtime',headers={'X-Data-Agent-Native':'b'*64})
        self.assertEqual(status,401)
        self.assertIsNone(runtime.host)

if __name__=='__main__':unittest.main()

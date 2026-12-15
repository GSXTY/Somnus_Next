"""Conversation-scoped respiratory detection capabilities for the trusted native DSH bridge."""
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import threading
import anyio
from collections import Counter
from contextlib import contextmanager
from pathlib import Path

MAX_CSV_BYTES = 256 * 1024 * 1024
MAX_RESPONSE_BYTES = 128 * 1024
RESOURCE = re.compile(r'sha256:([a-f0-9]{64})\Z')
SCOPE = re.compile(r'[A-Za-z0-9_.:-]{1,200}\Z')
VIEW = re.compile(r'view_[a-f0-9]{64}\Z')
JOB = re.compile(r'job_[a-f0-9]{64}\Z')
MODES = ('light', 'fast', 'deep')


def tool(name, description, properties, required):
    return dict(name=name, description=description,
                inputSchema=dict(type='object', properties=properties, required=required, additionalProperties=False),
                annotations=dict(readOnlyHint=name != 'start_detection', destructiveHint=False))


PAGE = {'offset': {'type': 'integer', 'minimum': 0, 'default': 0},
        'limit': {'type': 'integer', 'minimum': 1, 'maximum': 50, 'default': 20}}
TOOLS = [
    tool('start_detection', '对本会话明确上传并授权的 CSV 启动检测，立即返回任务。默认 light；可能的模型外发和费用需走宿主审核。',
         {'resource_id': {'type': 'string', 'description': '本会话 CSV 附件标识 sha256:...，不能是文件路径'},
          'mode': {'type': 'string', 'enum': list(MODES), 'default': 'light'}}, ['resource_id']),
    tool('get_detection_status', '读取本会话获授权检测任务的进度，不等待整夜检测结束。',
         {'job_token': {'type': 'string'}}, ['job_token']),
    tool('get_detection_result', '分页读取本会话任务已发布的正式事件，不返回整夜采样数据。',
         {'job_token': {'type': 'string'}, **PAGE}, ['job_token']),
    tool('get_event_evidence', '按明确发布事件或原候选标识，分页读取已发布判定证据；未记录不代表正常。',
         {'job_token': {'type': 'string'}, 'event_id': {'type': 'string'}, **PAGE}, ['job_token', 'event_id']),
]


class DetectionError(Exception):
    def __init__(self, code, message):
        self.code, self.message = code, message
        super().__init__(message)


def fail(code, message):
    raise DetectionError(code, message)


def valid_scope(scope):
    if not isinstance(scope, str) or not SCOPE.fullmatch(scope):
        fail('invalid_scope', '缺少受信的当前会话身份。')
    return scope


class DetectionGateway:
    def __init__(self, directory, backend=None):
        self.root = Path(directory)
        if backend is None:
            from server import expert_runs
            backend = expert_runs
        self.backend = backend
        self.lock = threading.RLock()
        self.verified = {}
        self.uploads = threading.BoundedSemaphore(4)

    @contextmanager
    def db(self):
        self.root.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.root / 'capabilities.sqlite3', timeout=5)
        try:
            db.row_factory = sqlite3.Row
            db.execute('CREATE TABLE IF NOT EXISTS resources(scope TEXT,id TEXT,path TEXT,name TEXT,sha TEXT,size INTEGER,PRIMARY KEY(scope,id))')
            db.execute('CREATE TABLE IF NOT EXISTS jobs(token TEXT PRIMARY KEY,scope TEXT,resource TEXT,run TEXT,sha TEXT,size INTEGER,mode TEXT)')
            db.execute('CREATE TABLE IF NOT EXISTS report_views(ref TEXT PRIMARY KEY,job TEXT UNIQUE NOT NULL)')
            with db:
                yield db
        finally:
            db.close()

    async def ingest(self, scope, resource_id, name, size, chunks, cancel):
        valid_scope(scope)
        match = RESOURCE.fullmatch(resource_id) if isinstance(resource_id, str) else None
        if not match or type(size) is not int or not 1024 <= size <= MAX_CSV_BYTES:
            fail('invalid_csv_resource', 'CSV 资源标识或文件大小无效；单文件上限 256 MiB。')
        if not isinstance(name, str) or not name.lower().endswith('.csv') or any(c in name for c in '/\\\x00') or len(name) > 255:
            fail('invalid_csv_name', '请选择名称有效的 CSV 文件附件。')
        if not self.uploads.acquire(blocking=False):
            fail('upload_busy', '正在上传的检测文件过多，请稍后再试。')
        path = self.root / (secrets.token_hex(32) + '.csv')
        digest, received, prefix = hashlib.sha256(), 0, bytearray()
        committed = False
        stream = None
        try:
            await anyio.to_thread.run_sync(lambda: self.root.mkdir(parents=True, exist_ok=True))
            stream = await anyio.to_thread.run_sync(path.open, 'xb')
            async for chunk in chunks:
                if cancel.is_set(): fail('capability_revoked', '检测会话连接已关闭。')
                received += len(chunk)
                if received > size or received > MAX_CSV_BYTES:
                    fail('csv_too_large', 'CSV 上传超过声明大小或 256 MiB 限制。')
                if len(prefix) < 2048: prefix.extend(chunk[:2048 - len(prefix)])
                # One sequential worker operation owns hashing and writing each chunk.
                # Never hold a thread-owned lock/SQLite connection across an await.
                await anyio.to_thread.run_sync(self._write_upload_chunk, stream, digest, chunk)
            await anyio.to_thread.run_sync(stream.close)
            stream = None
            if cancel.is_set(): fail('capability_revoked', '检测会话连接已关闭。')
            if received != size or digest.hexdigest() != match[1] or prefix.count(b'\n') < 1:
                fail('csv_integrity_mismatch', 'CSV 大小、内容摘要或格式校验不一致。')
            committed = await anyio.to_thread.run_sync(self._commit_upload, scope, resource_id, path.name, name, match[1], size)
            return dict(resource_id=resource_id, name=name, bytes=size, authorized=True)
        finally:
            # ASGI disconnection must still close/delete only this upload's partial file.
            with anyio.CancelScope(shield=True):
                try:
                    await anyio.to_thread.run_sync(self._finish_upload, stream, path, committed)
                finally:
                    self.uploads.release()

    @staticmethod
    def _write_upload_chunk(stream, digest, chunk):
        digest.update(chunk)
        stream.write(chunk)

    def _commit_upload(self, scope, resource_id, path_name, name, digest, size):
        with self.lock, self.db() as db:
            existing = db.execute('SELECT id FROM resources WHERE scope=? AND id=?', (scope, resource_id)).fetchone()
            if existing:
                return False
            db.execute('INSERT INTO resources VALUES(?,?,?,?,?,?)', (scope, resource_id, path_name, name, digest, size))
            return True

    @staticmethod
    def _finish_upload(stream, path, committed):
        try:
            if stream is not None:
                stream.close()
        finally:
            if not committed:
                path.unlink(missing_ok=True)

    def _resource(self, scope, ident):
        if not isinstance(ident, str) or not RESOURCE.fullmatch(ident):
            fail('invalid_resource', '请使用本会话明确上传的 CSV 附件标识，不能传本地路径。')
        with self.db() as db:
            row = db.execute('SELECT * FROM resources WHERE scope=? AND id=?', (scope, ident)).fetchone()
        if not row: fail('resource_not_authorized', '此 CSV 尚未授权给当前会话，请在本会话重新选择文件附件。')
        path = self.root / row['path']
        if path.parent.resolve() != self.root.resolve() or not path.is_file() or path.is_symlink() or path.is_junction():
            fail('resource_unavailable', '该授权 CSV 已不可用，请重新选择文件。')
        return row, path

    def _job(self, scope, token):
        if not isinstance(token, str) or not JOB.fullmatch(token):
            fail('invalid_job', '请使用当前会话工具返回的 job_token，不能传原始 run_id。')
        with self.db() as db:
            row = db.execute('SELECT * FROM jobs WHERE token=? AND scope=?', (token, scope)).fetchone()
        if not row: fail('job_not_authorized', '当前会话无权读取此检测任务，或授权已不可用。')
        run = self.backend.get(row['run'])
        stat = run.csv_path.stat()
        fingerprint = (str(run.csv_path), stat.st_size, stat.st_mtime_ns)
        if (run.source_sha256 and run.source_sha256 != row['sha']) or stat.st_size != row['size']:
            fail('source_mismatch', '检测任务与授权 CSV 来源不一致，已拒绝读取。')
        if self.verified.get(token) != fingerprint:
            with run.csv_path.open('rb') as stream:
                actual = hashlib.file_digest(stream, 'sha256').hexdigest()
            if actual != row['sha']: fail('source_mismatch', '检测文件内容与授权摘要不一致。')
            self.verified[token] = fingerprint
        return row, run

    def report_reference(self, token):
        # Only called after _job has authenticated scope and verified the original CSV.
        with self.db() as db:
            row = db.execute('SELECT ref FROM report_views WHERE job=?', (token,)).fetchone()
            if row: return row['ref']
            ref = 'view_' + secrets.token_hex(32)
            db.execute('INSERT OR IGNORE INTO report_views VALUES(?,?)', (ref, token))
            return db.execute('SELECT ref FROM report_views WHERE job=?', (token,)).fetchone()['ref']

    def workspace_job(self, ref):
        # This method is for authenticated desktop user selection, never an MCP tool.
        if not isinstance(ref, str) or not VIEW.fullmatch(ref):
            fail('invalid_report_reference', '报告引用无效，请从会话任务列表选择。')
        with self.db() as db:
            binding = db.execute('SELECT j.scope,j.token FROM report_views v JOIN jobs j ON j.token=v.job WHERE v.ref=?', (ref,)).fetchone()
        if not binding: fail('report_not_authorized', '报告引用不存在或不属于已授权会话任务。')
        return self._job(binding['scope'], binding['token'])

    def workspace_metadata(self, ref):
        row, run = self.workspace_job(ref)
        resource, _ = self._resource(row['scope'], row['resource'])
        result = self.status(row['token'], run, row['mode'])
        result.pop('job_token', None)
        return dict(result, report_ref=ref, name=resource['name'], bytes=row['size'])

    def workspace_tasks(self):
        # Listing never opens CSVs, restores runs, hashes sources, or reads reports.
        with self.db() as db:
            jobs = db.execute('SELECT j.token,j.mode,r.name,r.size FROM jobs j JOIN resources r ON r.scope=j.scope AND r.id=j.resource ORDER BY j.rowid DESC LIMIT 30').fetchall()
        items = []
        for row in jobs:
            # Source identity is rechecked only after the user explicitly selects a ref.
            items.append(dict(report_ref=self.report_reference(row['token']), name=row['name'], bytes=row['size'], mode=row['mode'], status='saved'))
        return {'items': items}

    @staticmethod
    def status(token, run, mode=None):
        result = dict(job_token=token, status=run.status, stage=run.stage,
                      mode=mode or run.mode, finished=run.status in ('done', 'failed'),
                      poll_after_seconds=3 if run.status not in ('done', 'failed') else None)
        if run.status == 'failed':
            result['error'] = {'code': 'detection_failed', 'message': '检测未完成，请在客户端查看任务日志；工具不返回敏感路径或凭据。'}
        return result

    def call(self, scope, name, args, approved=False, cancel=None):
        valid_scope(scope)
        schema = next((item['inputSchema'] for item in TOOLS if item['name'] == name), None)
        if not schema or not isinstance(args, dict) or set(args) - set(schema['properties']) or any(key not in args for key in schema['required']):
            fail('invalid_arguments', '工具参数无效；不接受路径、会话身份或原始 run_id。')
        if cancel is not None and cancel.is_set(): fail('capability_revoked', '检测连接已关闭。')
        if name == 'start_detection':
            mode = args.get('mode', 'light')
            if mode not in MODES: fail('invalid_mode', '检测模式必须为 light、fast 或 deep。')
            if approved is not True: fail('approval_required', '启动检测需经宿主权限审核，模型不能自行声明已确认。')
            with self.lock:
                resource, path = self._resource(scope, args['resource_id'])
                with self.db() as db:
                    previous = db.execute('SELECT token FROM jobs WHERE scope=? AND resource=? AND mode=? ORDER BY rowid DESC', (scope, args['resource_id'], mode)).fetchall()
                for previous_job in previous:
                    _, run = self._job(scope, previous_job['token'])
                    if run.status in ('running', 'done'):
                        return dict(self.status(previous_job['token'], run, mode), reused=True, report_ref=self.report_reference(previous_job['token']))
                if cancel is not None and cancel.is_set(): fail('capability_revoked', '检测连接已关闭。')
                started = self.backend.start_file(path, resource['name'], mode, resource['sha'])
                token = 'job_' + secrets.token_hex(32)
                with self.db() as db:
                    db.execute('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)', (token, scope, args['resource_id'], started['id'], resource['sha'], resource['size'], mode))
                _, run = self._job(scope, token)
                return dict(self.status(token, run, mode), reused=False, report_ref=self.report_reference(token))
        row, run = self._job(scope, args['job_token'])
        if name == 'get_detection_status': return dict(self.status(args['job_token'], run, row['mode']), report_ref=self.report_reference(args['job_token']))
        offset, limit = args.get('offset', 0), args.get('limit', 20)
        if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 50:
            fail('invalid_page', '分页参数无效：offset ≥ 0，1 ≤ limit ≤ 50。')
        if run.status != 'done': return dict(self.status(args['job_token'], run, row['mode']), report_ref=self.report_reference(args['job_token']))
        packet = self.backend.analysis(row['run'])
        if name == 'get_detection_result':
            source = packet.get('reviewed_events') or []
            keys = ('candidate_id', 'source_candidate_id', 'type', 'start_s', 'end_s', 'duration_s', 'reason',
                    'duration_lower_bound_s', 'status', 'event_status', 'verification_code',
                    'flow_excursion_remaining_fraction', 'flow_rms_remaining_fraction')
            items = [{key: event[key] for key in keys if key in event} for event in source[offset:offset + limit]]
            return dict(job_token=args['job_token'], report_ref=self.report_reference(args['job_token']), status='done', offset=offset, total=len(source), items=items,
                        next_offset=offset + len(items) if offset + len(items) < len(source) else None,
                        counts={'formal_events': len(source), 'by_type': dict(Counter(str(item.get('type') or 'unrecorded') for item in source))},
                        evidence_version=packet.get('decision_evidence_version'), evidence_note=packet.get('decision_evidence_note'))
        event_id = args['event_id']
        if not isinstance(event_id, str) or not re.fullmatch(r'[A-Za-z0-9_.:-]{1,100}', event_id):
            fail('invalid_event_id', '请提供明确的发布事件或原候选标识。')
        published = [item for item in packet.get('decision_evidence') or [] if item.get('published_candidate_id') == event_id]
        source = published or [item for item in packet.get('decision_evidence') or []
                               if item.get('candidate_id') == event_id or item.get('source_candidate_id') == event_id
                               or event_id in (item.get('source_candidate_ids') or [])]
        return dict(job_token=args['job_token'], report_ref=self.report_reference(args['job_token']), event_id=event_id, offset=offset, total=len(source),
                    items=source[offset:offset + limit], next_offset=offset + limit if offset + limit < len(source) else None,
                    note=packet.get('decision_evidence_note') or '仅返回已有发布审计记录；未记录不等于正常或已排除。')


def bounded_preview(value):
    def encoded(item): return json.dumps(item, ensure_ascii=False, allow_nan=False)
    if len(encoded(value).encode('utf-8')) <= MAX_RESPONSE_BYTES:
        return value
    for limit, chars in ((16, 2000), (4, 500), (1, 200)):
        truncated = []
        def trim(item, path='$', depth=0):
            if isinstance(item, str) and len(item) > chars:
                truncated.append({'field': path, 'original_characters': len(item)})
                return item[:chars]
            if isinstance(item, list):
                if len(item) > limit: truncated.append({'field': path, 'original_items': len(item)})
                return [trim(child, path + '[' + str(index) + ']', depth + 1) for index, child in enumerate(item[:limit])]
            if isinstance(item, dict):
                if depth > 12:
                    truncated.append({'field': path, 'reason': 'nested_preview_limit'})
                    return None
                return {key: trim(child, path + '.' + str(key), depth + 1) for key, child in item.items()}
            return item
        result = trim(value)
        if isinstance(result.get('items'), list) and len(result['items']) != len(value.get('items', [])):
            following = result.get('offset', 0) + len(result['items'])
            result['next_offset'] = following if following < result.get('total', 0) else None
        result['truncated'] = True
        result['truncated_fields'] = truncated
        result['preview_note'] = '有界证据预览；截断字段及原条目数已标注。未重新计算指标或修改发布报告。'
        if len(encoded(result).encode('utf-8')) <= MAX_RESPONSE_BYTES:
            return result
    fail('response_too_large', '该记录超过有界预览限额，请在客户端查看完整已发布证据。')


class DetectionMcp:
    def __init__(self, gateway, cancel):
        self.gateway, self.cancel, self.token = gateway, cancel, secrets.token_hex(32)

    def allows(self, token):
        return isinstance(token, str) and not self.cancel.is_set() and hmac.compare_digest(token, self.token)

    def dispatch(self, body, scope=None, approved=False):
        ident = body.get('id') if isinstance(body, dict) else None
        packet = dict(jsonrpc='2.0', id=ident if type(ident) in (int, str) else None)
        if not isinstance(body, dict) or body.get('jsonrpc') != '2.0':
            return dict(packet, error=dict(code=-32600, message='Invalid Request'))
        method = body.get('method')
        if 'id' not in body and isinstance(method, str) and method.startswith('notifications/'): return None
        if type(ident) not in (int, str): return dict(packet, error=dict(code=-32600, message='Invalid Request'))
        if method == 'initialize':
            result = dict(protocolVersion='2025-11-25', capabilities={'tools': {}}, serverInfo={'name': 'respiratory_detection', 'version': '1.0.0'})
        elif method == 'tools/list': result = {'tools': TOOLS}
        elif method == 'ping': result = {}
        elif method == 'tools/call':
            params = body.get('params') or {}
            try:
                result = self.gateway.call(scope, params.get('name'), params.get('arguments', {}), approved=approved, cancel=self.cancel)
                result = bounded_preview(result)
                encoded = json.dumps(result, ensure_ascii=False, allow_nan=False)
                result = dict(content=[dict(type='text', text=encoded)], isError=False)
            except DetectionError as error:
                result = dict(content=[dict(type='text', text=json.dumps({'error': {'code': error.code, 'message': error.message}}, ensure_ascii=False))], isError=True)
            except Exception:
                result = dict(content=[dict(type='text', text='{"error":{"code":"detection_unavailable","message":"检测服务暂不可用，请在客户端查看状态。"}}')], isError=True)
        else: return dict(packet, error=dict(code=-32601, message='Method not found'))
        return dict(packet, result=result)

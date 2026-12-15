"""Desktop-side relay for the configured HTTPS data gateway."""
from dataclasses import dataclass, field
import base64
import http.client
import json
import math
from datetime import date,datetime
import os
from pathlib import Path
import ssl
import re
from threading import Lock
from time import monotonic
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPSHandler, HTTPRedirectHandler, ProxyHandler, Request, build_opener

import anyio
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from data_gateway.routes import (
    DEEP_ARTIFACT_BYTES, DEEP_ARTIFACT_PATH, DEEP_ARTIFACT_TYPES, DEEP_FILE, DEEP_RASTER_TYPES,
    DEEP_SAMPLE, DEEP_TASK_PATH, DEEP_UPLOAD_BYTES, DEEP_UPLOAD_TYPES,
    HEALTH_PATH, MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES, PRESENCE_PATH, TOKEN, deep_method_allowed, method_for,
)
from server.business_connection import SESSION, NoRedirect, certificate, endpoint


FILENAME_DISPOSITION = re.compile(
    r"""(?:attachment|inline)(; filename="[^"\\\r\n]{1,768}"|; filename\*=utf-8''[A-Za-z0-9%._~!$&+\-]{1,768})?\Z""",
    re.IGNORECASE,
)


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@dataclass(frozen=True)
class RemoteData:
    mode: str = 'local'
    url: str | None = None
    token: str = field(default='', repr=False)
    opener: object | None = field(default=None, repr=False)
    _mcp_health_lock: object = field(default_factory=Lock, init=False, repr=False, compare=False)
    _mcp_health: dict = field(default_factory=dict, init=False, repr=False, compare=False)

    @classmethod
    def from_env(cls):
        url = os.getenv('DATA_AGENT_REMOTE_URL', '').strip()
        token = os.getenv('DATA_AGENT_REMOTE_TOKEN', '').strip()
        ca = os.getenv('DATA_AGENT_REMOTE_CA', '').strip()
        if not (url or token or ca):
            return cls()
        try:
            parts = urlsplit(url)
            if (parts.scheme != 'https' or not parts.hostname or parts.username or parts.password
                    or parts.path not in ('', '/') or parts.query or parts.fragment
                    or parts.port == 0 or not TOKEN.fullmatch(token)
                    or any(character.isspace() for character in url)):
                return cls('invalid')
            context = ssl.create_default_context()
            if ca:
                context.load_verify_locations(cafile=str(Path(ca).expanduser()))
            opener = build_opener(ProxyHandler({}), HTTPSHandler(context=context), NoRedirects())
        except (OSError, ValueError):
            return cls('invalid')
        return cls('remote', f'https://{parts.netloc}', token, opener)

    def status(self):
        return {'mode': self.mode, 'url': self.url}

    def sql_mcp_capabilities(self):
        if self.mode != 'remote' or not self.opener:
            return False, False
        with self._mcp_health_lock:
            if self._mcp_health.get('until', 0) > monotonic():
                return self._mcp_health['capabilities']
            capabilities = self._probe_sql_mcp_capabilities()
            self._mcp_health.update(capabilities=capabilities, until=monotonic() + (60 if capabilities[0] else 15))
            return capabilities

    def _probe_sql_mcp_capabilities(self):
        request = Request(self.url + HEALTH_PATH,
                          headers={'Authorization': f'Bearer {self.token}', 'Accept': 'application/json'})
        try:
            with self.opener.open(request, timeout=2) as response:
                if response.getcode() != 200 or response.headers.get_content_type() != 'application/json':
                    return False, False
                data = response.read(4097)
                packet = json.loads(data) if len(data) <= 4096 else None
            if (isinstance(packet, dict) and packet.get('service') == 'data-agent-gateway'
                    and packet.get('sql_enabled') is True):
                return True, packet.get('sql_proposal_enabled') is True
        except HTTPError as exc:
            exc.close()
        except (OSError, URLError, ValueError, RecursionError, http.client.HTTPException):
            pass
        return False, False

    async def report_presence(self, version):
        # The managed desktop shuts down independently of a blocked gateway call.
        while self.mode == 'remote':
            await anyio.to_thread.run_sync(self._send_presence, version, abandon_on_cancel=True)
            await anyio.sleep(60)

    def _send_presence(self, version):
        request = Request(self.url + PRESENCE_PATH, data=b'', method='POST',
                          headers={'Authorization': f'Bearer {self.token}', 'X-VV-MAN-Version': version})
        try:
            with self.opener.open(request, timeout=8):
                pass
        except HTTPError as exc:
            exc.close()
        except (OSError, URLError, ValueError, http.client.HTTPException):
            pass

    async def relay(self, request):
        path = request.url.path
        deep = deep_method_allowed(path, request.method)
        if not deep and request.method != method_for(path):
            return self.error('未找到此网关接口。', 404)
        if self.mode != 'remote':
            return self.error('远程数据配置无效，请检查本机配置并重启。', 503, deep=deep)
        # Reconstruct target from the allowlisted route and validated HTTPS origin.
        query = urlencode(request.query_params.multi_items())
        target = self.url + quote(path, safe='/') + ('?' + query if query else '')
        headers = {'Authorization': f'Bearer {self.token}', 'Accept': 'application/json'}
        body = None
        if request.method == 'POST':
            content_type = request.headers.get('content-type', '').split(';', 1)[0].strip().lower()
            maximum = MAX_REQUEST_BYTES
            if path == DEEP_FILE:
                filename = request.headers.get('x-filename', '')
                if not filename or len(filename) > 1024 or not filename.isascii() or any(ord(char) < 32 for char in filename):
                    return self.error('文件名称无效。', 400, deep=True)
                if content_type not in DEEP_UPLOAD_TYPES:
                    return self.error('请选择 CSV 或 Excel 文件。', 415, deep=True)
                headers['X-Filename'] = filename
                maximum = DEEP_UPLOAD_BYTES
            elif content_type != 'application/json' and not (
                    deep and DEEP_TASK_PATH.fullmatch(path) and path.endswith('/cancel') and not content_type):
                return self.error('请求体必须是 JSON。', 415, deep=deep)
            buffer = bytearray()
            async for chunk in request.stream():
                if len(buffer) + len(chunk) > maximum:
                    return self.error('请求内容过大。', 413, deep=deep)
                buffer.extend(chunk)
            body = bytes(buffer)
            if content_type:
                headers['Content-Type'] = content_type
        download = deep and (path == DEEP_SAMPLE or DEEP_ARTIFACT_PATH.fullmatch(path))
        if download:
            headers['Accept'] = '*/*'
        outbound = Request(target, data=body, headers=headers, method=request.method)
        return await run_in_threadpool(self._send, outbound, deep, bool(download))

    def request_tool_data(self, path, method, *, fields=None, upload=None):
        """Call an existing data route; the upstream credential stays in this service."""
        deep = deep_method_allowed(path, method)
        if not deep and method != method_for(path):
            raise ValueError('未知的数据工具接口。')
        if self.mode != 'remote':
            raise ValueError('远程数据网关未配置或配置无效。')
        headers = {'Authorization': f'Bearer {self.token}', 'Accept': 'application/json'}
        body = None
        if upload is not None:
            name, body = upload
            if path != DEEP_FILE or method != 'POST' or len(body) > DEEP_UPLOAD_BYTES:
                raise ValueError('表格超过网关上传限制。')
            headers.update({'Content-Type': 'text/csv', 'X-Filename': quote(name, safe='')})
        elif fields is not None:
            body = json.dumps(fields, ensure_ascii=False).encode('utf-8')
            if len(body) > MAX_REQUEST_BYTES:
                raise ValueError('数据请求过大。')
            headers['Content-Type'] = 'application/json'
        request = Request(self.url + quote(path, safe='/'), data=body, headers=headers, method=method)
        response = self._send(request, deep)
        packet = json.loads(response.body)
        if response.status_code >= 400:
            # Public status categories only. Do not relay upstream error strings to an Agent.
            status = response.status_code
            if status in (401, 403):
                raise ValueError('数据网关未授权此操作。')
            if status == 404:
                raise ValueError('数据网关没有找到所请求的资源。')
            if status in (400, 413, 415, 422):
                raise ValueError('数据网关拒绝了查询或文件，请检查请求范围和格式。')
            raise ValueError('远程数据工具当前不可用。')
        return packet

    def _send(self, request, deep=False, download=False):
        try:
            try:
                response = self.opener.open(request, timeout=90)
            except HTTPError as exc:
                response = exc
            with response:
                status = response.getcode()
                content_type = response.headers.get_content_type()
                if download and status == 200 and content_type in DEEP_ARTIFACT_TYPES:
                    return self._artifact(response, content_type)
                if status not in (200, 201, 202, 400, 401, 403, 404, 409, 413, 415, 422, 429, 503):
                    return self.error('远程数据网关返回了无效响应。', 502, deep=deep)
                if content_type != 'application/json' or (download and status == 200):
                    return self.error('远程数据网关返回了无效响应。', 502, deep=deep)
                raw = response.read(MAX_RESPONSE_BYTES + 1)
                if len(raw) > MAX_RESPONSE_BYTES:
                    return self.error('远程数据网关响应过大。', 502, deep=deep)
                packet = json.loads(raw)
                if not isinstance(packet, dict):
                    return self.error('远程数据网关返回了无效响应。', 502, deep=deep)
                if deep and status >= 400 and not isinstance(packet.get('error'), dict):
                    return self.error(packet['error'] if isinstance(packet.get('error'), str)
                                      else '远程深度分析请求失败。', status, deep=True)
                return JSONResponse(packet, status_code=status, headers={'Cache-Control': 'no-store'})
        except (OSError, URLError, ValueError, RecursionError, http.client.HTTPException):
            return self.error('无法连接远程数据网关，请检查网络、地址和证书。', 502, deep=deep)

    def _artifact(self, response, content_type):
        raw = response.read(DEEP_ARTIFACT_BYTES + 1)
        if len(raw) > DEEP_ARTIFACT_BYTES:
            return self.error('远程产物超过下载大小限制。', 502, deep=True)
        source = response.headers.get('Content-Disposition', '')
        disposition = 'inline' if content_type in DEEP_RASTER_TYPES else 'attachment'
        if source.isascii() and FILENAME_DISPOSITION.fullmatch(source) and ';' in source:
            disposition += ';' + source.split(';', 1)[1]
        return Response(raw, media_type=content_type, headers={
            'Cache-Control': 'no-store',
            'Content-Disposition': disposition,
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
        })

    @staticmethod
    def error(message, status, *, deep=False):
        error = {'code': 'remote_deep_request_failed', 'message': message} if deep else message
        return JSONResponse({'error': error}, status_code=status, headers={'Cache-Control': 'no-store'})


SQL_METHODS={'/api/sql/schema':'GET','/api/sql/query':'POST','/api/sql/ask':'POST','/api/sql/propose':'POST'}
SQL_ERRORS={
    'feature_upgrade_required':'服务器尚未支持所选统计周期，请升级服务端后重试。',
    'dashboard_disabled':'服务器尚未向当前账号开放运营概览，请联系管理员升级或启用。',
    'dashboard_unavailable':'服务器暂时无法生成真实运营概览，请稍后重试。',
    'session_expired':'登录已失效，请重新登录。','desktop_login_required':'请先登录 Somnus。',
    'routing_disabled':'本机已停用服务器查询。','sql_not_available':'服务器尚未向当前账号开放只读查询。',
    'sql_forbidden':'当前账号无权执行服务器查询。','settings_changed':'账号或查询设置已改变，请重试。',
    'invalid_request':'查询内容不符合要求。','request_too_large':'查询内容过长。',
    'tls_error':'服务器证书验证失败，请检查连接设置。','timeout':'服务器查询超时，请稍后重试。',
    'connection_failed':'暂时无法连接查询服务器，请稍后重试。',
    'invalid_response':'服务器返回的查询结果不符合要求。',
    'sql_failed':'服务器未能完成只读查询，请检查 SQL 或稍后重试。',
    'secure_storage_unavailable':'无法读取本机加密登录凭证，请重新登录。',
}


class AccountSqlError(ValueError):
    def __init__(self,code,status=400):
        self.code,self.status=code,status
        super().__init__(SQL_ERRORS[code])


def _sql_projection(path,value):
    """Only SQL results/schema, never upstream connection settings or credentials."""
    if not isinstance(value,dict) or 'error' in value:raise AccountSqlError('invalid_response',502)
    if path=='/api/sql/schema':
        tables=value.get('tables')
        if not isinstance(tables,list) or len(tables)>200:raise AccountSqlError('invalid_response',502)
        clean=[]
        for table in tables:
            if not isinstance(table,dict) or not isinstance(table.get('table'),str) or len(table['table'])>128:
                raise AccountSqlError('invalid_response',502)
            columns=table.get('columns')
            if not isinstance(columns,list) or len(columns)>4096:raise AccountSqlError('invalid_response',502)
            names=[]
            for column in columns:
                if (not isinstance(column,dict) or not isinstance(column.get('name'),str) or len(column['name'])>128
                        or not isinstance(column.get('type'),str) or len(column['type'])>2048):
                    raise AccountSqlError('invalid_response',502)
                names.append({'name':column['name'],'type':column['type']})
            clean.append({'table':table['table'],'columns':names})
        maximum=value.get('max_rows')
        if type(maximum) is not int or not 1<=maximum<=100000:raise AccountSqlError('invalid_response',502)
        return dict(database='服务器只读数据库',driver=value.get('driver') if value.get('driver') in ('mysql','sqlite') else 'remote',
                    max_rows=maximum,tables=clean)
    statement=value.get('sql')
    if not isinstance(statement,str) or len(statement)>65536:raise AccountSqlError('invalid_response',502)
    if path=='/api/sql/propose':return {'sql':statement}
    columns,rows=value.get('columns'),value.get('rows')
    if (not isinstance(columns,list) or not all(isinstance(name,str) and len(name)<=128 for name in columns)
            or len(columns)>4096 or not isinstance(rows,list) or len(rows)>100000
            or any(not isinstance(row,list) or len(row)!=len(columns) for row in rows)
            or type(value.get('truncated')) is not bool or type(value.get('elapsed_ms')) is not int):
        raise AccountSqlError('invalid_response',502)
    for row in rows:
        if any(cell is not None and type(cell) not in (str,int,float,bool) for cell in row):
            raise AccountSqlError('invalid_response',502)
    result=dict(sql=statement,columns=columns,rows=rows,truncated=value['truncated'],elapsed_ms=value['elapsed_ms'])
    if path=='/api/sql/ask':
        if not isinstance(value.get('question'),str) or len(value['question'])>2000:raise AccountSqlError('invalid_response',502)
        result.update(question=value['question'],database='服务器只读数据库',
                      tables=[name for name in value.get('tables',[]) if isinstance(name,str)][:200],cached=value.get('cached') is True)
    return result


class AccountSqlRemoteData:
    """SQL-only, dynamically bound to the currently verified personal account."""
    mode='remote'

    def __init__(self,connection,gate):
        self.connection,self.gate=connection,gate
        self._health_lock=Lock();self._health={}

    def _snapshot(self):
        connection,gate=self.connection,self.gate
        with connection.lock:
            value=connection._read()
            if not connection.routing_enabled(value):raise AccountSqlError('routing_disabled',403)
            if value.get('auth_mode')!='account' or not connection._account_status(value)['authenticated']:
                raise AccountSqlError('session_expired',401)
            if not gate.status()['authenticated']:raise AccountSqlError('desktop_login_required',401)
            with gate.lock:generation=gate.generation
            try:
                token=connection.protect(base64.b64decode(value['account_session']['token_encrypted'],validate=True),decrypt=True).decode('ascii')
                if not SESSION.fullmatch(token):raise ValueError
            except Exception:raise AccountSqlError('secure_storage_unavailable',401) from None
            return value,token,connection.account_identity(value),connection.routing_revision,generation

    def _check(self,snapshot):
        _,_,identity,routing_revision,generation=snapshot
        with self.connection.lock:
            if (self.connection.account_identity(self.connection._read())!=identity
                    or self.connection.routing_revision!=routing_revision or not self.connection.routing_enabled()):
                raise AccountSqlError('settings_changed',409)
            if not self.gate.status()['authenticated']:raise AccountSqlError('desktop_login_required',401)
            with self.gate.lock:
                if self.gate.generation!=generation:raise AccountSqlError('settings_changed',409)

    def _invalidate_bound(self,error,snapshot):
        value,_,identity,_,generation=snapshot
        with self.connection.lock:
            if self.connection.account_identity(self.connection._read())!=identity:
                raise AccountSqlError('settings_changed',409)
            if error.code=='session_expired':
                current=self.connection._read();current.pop('account_session',None);self.connection._write(current)
            if error.code in ('session_expired','tls_error'):
                with self.gate.lock:
                    if self.gate.generation==generation:self.gate.invalidate(error.code)

    def _failure(self,error,snapshot):
        self._invalidate_bound(error,snapshot)
        self.connection.record_data_probe(snapshot[0],sql_enabled=False if error.code=='sql_forbidden' else None,code=error.code)

    @staticmethod
    def _fields(path,method,fields):
        if SQL_METHODS.get(path)!=method:raise AccountSqlError('invalid_request')
        if method=='GET':
            if fields is not None:raise AccountSqlError('invalid_request')
            return None
        key='sql' if path=='/api/sql/query' else 'question'
        if (not isinstance(fields,dict) or set(fields)!={key} or not isinstance(fields[key],str)
                or not fields[key].strip() or len(fields[key])>(20000 if key=='sql' else 2000) or '\0' in fields[key]):
            raise AccountSqlError('invalid_request')
        try:data=json.dumps(fields,ensure_ascii=False,allow_nan=False).encode('utf-8')
        except (ValueError,UnicodeError):raise AccountSqlError('invalid_request') from None
        if len(data)>MAX_REQUEST_BYTES:raise AccountSqlError('request_too_large',413)
        return data

    def _request(self,path,method,*,fields=None,snapshot=None):
        data=self._fields(path,method,fields)
        snapshot=snapshot or self._snapshot()
        self._check(snapshot)
        value,token,_,_,_=snapshot
        try:
            context=self.connection.tls_context(value)
            opener=self.connection.opener(ProxyHandler({}),HTTPSHandler(context=context),NoRedirect())
            request=Request(endpoint(value['url'])+path,data=data,method=method,
                headers={'Authorization':'Bearer '+token,'Accept':'application/json','Content-Type':'application/json'})
            self._check(snapshot)
            with opener.open(request,timeout=90) as response:
                if response.status!=200 or response.headers.get('Content-Type','').partition(';')[0].strip().lower()!='application/json':
                    raise AccountSqlError('invalid_response',502)
                raw=response.read(MAX_RESPONSE_BYTES+1)
            if len(raw)>MAX_RESPONSE_BYTES:raise AccountSqlError('invalid_response',502)
            packet=_sql_projection(path,json.loads(raw))
            self._check(snapshot)
            previous=self.connection.routing_status(value)
            self.connection.record_data_probe(value,sql_enabled=True,
                sql_proposal_enabled=True if path in ('/api/sql/ask','/api/sql/propose') else previous.get('sql_proposal_enabled'),code='ready')
            return packet
        except HTTPError as exc:
            status=exc.code;exc.close()
            error=AccountSqlError('session_expired' if status==401 else 'sql_forbidden' if status==403 else
                'sql_not_available' if status in (404,503) else 'sql_failed' if status in (400,409,413,422,429) else 'connection_failed',
                status if status in (400,401,403,404,409,413,422,429,503) else 502)
        except AccountSqlError as exc:error=exc
        except (ssl.SSLError,ssl.CertificateError):error=AccountSqlError('tls_error',502)
        except (TimeoutError,http.client.IncompleteRead):error=AccountSqlError('timeout',504)
        except URLError as exc:error=AccountSqlError('tls_error' if isinstance(exc.reason,ssl.SSLError) else 'connection_failed',502)
        except (ConnectionError,OSError):error=AccountSqlError('connection_failed',502)
        except (ValueError,RecursionError,TypeError,KeyError):error=AccountSqlError('invalid_response',502)
        self._failure(error,snapshot)
        raise error

    async def relay(self,request):
        try:
            path,method=request.url.path,request.method
            if SQL_METHODS.get(path)!=method or request.query_params:raise AccountSqlError('invalid_request')
            snapshot=await run_in_threadpool(self._snapshot)
            fields=None
            if method=='POST':
                if request.headers.get('content-type','').partition(';')[0].strip().lower()!='application/json':
                    raise AccountSqlError('invalid_request',415)
                buffer=bytearray()
                async for chunk in request.stream():
                    if len(buffer)+len(chunk)>MAX_REQUEST_BYTES:raise AccountSqlError('request_too_large',413)
                    buffer.extend(chunk)
                try:fields=json.loads(buffer)
                except (ValueError,UnicodeError,RecursionError):raise AccountSqlError('invalid_request') from None
            packet=await run_in_threadpool(self._request,path,method,fields=fields,snapshot=snapshot)
            return JSONResponse(packet,headers={'Cache-Control':'no-store'})
        except AccountSqlError as exc:
            return JSONResponse({'error':str(exc),'code':exc.code},status_code=exc.status,headers={'Cache-Control':'no-store'})

    def request_tool_data(self,path,method,*,fields=None,upload=None):
        if upload is not None:raise AccountSqlError('invalid_request')
        return self._request(path,method,fields=fields)

    def sql_mcp_capabilities(self):
        try:
            snapshot=self._snapshot();value,_,identity,routing_revision,generation=snapshot
            key=(identity,routing_revision,generation)
            with self._health_lock:
                if self._health.get('key')==key and self._health.get('until',0)>monotonic():return self._health['capabilities']
                result=self.connection._probe(value);self._check(snapshot)
                if not result.get('online') and result.get('code') in ('unauthorized','tls_error'):
                    error=AccountSqlError('session_expired' if result['code']=='unauthorized' else 'tls_error',
                                          401 if result['code']=='unauthorized' else 502)
                    self._failure(error,snapshot)
                    return False,False
                available=result.get('online') is True and result.get('sql_enabled') is True
                proposal=available and result.get('sql_proposal_enabled') is True
                self.connection.record_data_probe(value,sql_enabled=result.get('sql_enabled') if result.get('online') else None,
                    sql_proposal_enabled=result.get('sql_proposal_enabled') if result.get('online') else None,
                    dashboard_enabled=result.get('dashboard_enabled') if result.get('online') else None,
                    code='ready' if available else 'sql_not_available' if result.get('online') else result.get('code','connection_failed'))
                self._health=dict(key=key,until=monotonic()+15,capabilities=(available,proposal))
                return available,proposal
        except (AccountSqlError,ValueError,OSError):return False,False


def dashboard_query(params):
    if not isinstance(params,dict) or set(params)-{'source','model','days'}:
        raise AccountSqlError('invalid_request')
    if params.get('source','live')!='live':raise AccountSqlError('invalid_request')
    model=params.get('model','all')
    if not isinstance(model,str) or not model.strip() or len(model)>64 or any(ord(c)<32 or ord(c)==127 for c in model):
        raise AccountSqlError('invalid_request')
    days=params.get('days','7')
    if not isinstance(days,str) or days not in ('7','14','30'):raise AccountSqlError('invalid_request')
    return {'source':'live','model':model,**({'days':days} if days!='7' else {})}


def dashboard_projection(value):
    """Aggregate dashboard DTO only; users, alerts and arbitrary private keys never cross."""
    def fail():raise AccountSqlError('invalid_response',502)
    def text(item,limit=1024):
        if not isinstance(item,str) or len(item)>limit or '\0' in item:fail()
        return item
    def number(item):
        if item is None:return None
        if type(item) not in (int,float) or not math.isfinite(item):fail()
        return item
    def day(item):
        try:
            if not isinstance(item,str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}',item):raise ValueError
            date.fromisoformat(item)
        except ValueError:fail()
        return item
    def mapping(item):
        if not isinstance(item,dict):fail()
        return item
    def items(item,maximum):
        if not isinstance(item,list) or len(item)>maximum:fail()
        return item
    if not isinstance(value,dict) or value.get('schema_version')!=1 or 'error' in value:fail()
    source=mapping(value.get('source'))
    if source.get('mode')!='live' or source.get('connected') is not True:
        raise AccountSqlError('dashboard_unavailable',503)
    generated=text(value.get('generated_at'),80)
    try:datetime.fromisoformat(generated)
    except ValueError:fail()
    period=mapping(value.get('period'))
    if period.get('time_zone')!='Asia/Shanghai':fail()
    clean_period={key:day(period.get(key)) for key in ('start_date','end_date','kpi_date')}
    clean_period.update(time_zone='Asia/Shanghai',date_basis=text(period.get('date_basis')))
    def metric(item):
        item=mapping(item)
        return dict(value=number(item.get('value')),previous=number(item.get('previous')),
                    trend=[number(point) for point in items(item.get('trend',[]),400)],
                    unit=text(item.get('unit'),80),label=text(item.get('label'),160))
    kpis=mapping(value.get('kpis'))
    clean_kpis={key:metric(kpis.get(key)) for key in ('active_users','treatment_hours','reported_events')}
    if 'online_rate' in kpis:clean_kpis['online_rate']=metric(kpis['online_rate'])
    if 'avg_ahi' in kpis:clean_kpis['avg_ahi']=metric(kpis['avg_ahi'])
    daily=[]
    for row in items(value.get('daily'),400):
        row=mapping(row)
        daily.append(dict(date=day(row.get('date')),**{key:number(row.get(key)) for key in ('active_users','treatment_hours','event_count','online_rate')}))
    fleet=mapping(value.get('fleet'));quality=mapping(value.get('data_quality'))
    result=dict(schema_version=1,source=dict(mode='live',connected=True,label='服务器数据',origin='business-server'),
        generated_at=generated,period=clean_period,model_scope=[text(item,64) for item in items(value.get('model_scope'),256)],
        kpis=clean_kpis,daily=daily,users=[],alerts=[],alert_distribution=[],
        fleet={key:number(fleet.get(key)) for key in ('online','total','in_therapy','offline','latency_seconds')},
        data_quality={**{key:number(quality.get(key)) for key in ('expected_records','received_records','lost_records','loss_rate')},
                      'unit':'records','basis':text(quality.get('basis'))},
        constraints=[text(item,2048) for item in items(value.get('constraints'),100)],insights=[])
    if 'model_options' in value:
        options=[]
        for option in items(value['model_options'],256):
            option=mapping(option)
            cleaned=dict(value=text(option.get('value'),64),label=text(option.get('label'),160))
            if 'home_only' in option:
                if type(option['home_only']) is not bool:fail()
                cleaned['home_only']=option['home_only']
            options.append(cleaned)
        result['model_options']=options
    if 'home' in value:
        home=mapping(value['home']);metrics=[];charts=[]
        for item in items(home.get('metrics'),200):
            item=mapping(item);cleaned=dict(label=text(item.get('label'),160),value=number(item.get('value')),unit=text(item.get('unit'),80))
            if 'digits' in item:
                if type(item['digits']) is not int or not 0<=item['digits']<=12:fail()
                cleaned['digits']=item['digits']
            metrics.append(cleaned)
        for chart in items(home.get('charts'),100):
            chart=mapping(chart);points=[]
            for point in items(chart.get('points'),400):
                point=mapping(point);points.append(dict(date=day(point.get('date')),value=number(point.get('value'))))
            charts.append(dict(label=text(chart.get('label'),160),unit=text(chart.get('unit'),80),points=points))
        result['home']=dict(metrics=metrics,charts=charts)
    # Optional additions are copied only when explicitly declared by a new
    # gateway. An old payload cannot prove completeness or a new metric basis.
    if 'product' in value:
        product=mapping(value['product'])
        if product.get('family') not in ('ya70','ya50','ya43','ya46'):fail()
        result['product']=dict(family=product['family'],label=text(product.get('label'),80))
    if 'reporting' in value:
        reporting=mapping(value['reporting'])
        if reporting.get('completeness')!='unknown' or reporting.get('missing_days')!='unknown' or reporting.get('source_updated_at') is not None:fail()
        result['reporting']=dict(completeness='unknown',source_updated_at=None,missing_days='unknown')
    if 'metric_basis' in value:
        basis=mapping(value['metric_basis'])
        allowed={
            'active_users':('reported_users','users_with_usage'),
            'treatment_hours':('reported_minutes_sum','user_day_max_minutes'),
            'avg_ahi':('report_mean_ahi','user_day_mean_breath_event_index'),
            'reported_events':('unverified_reported_count_sum',),
        }
        if set(basis)-set(allowed) or any(item not in allowed[key] for key,item in basis.items()):fail()
        result['metric_basis']=dict(basis)
    for insight in items(value.get('insights',[]),100):
        insight=mapping(insight)
        if insight.get('kind') not in ('summary','observation','next_step'):fail()
        result['insights'].append(dict(kind=insight['kind'],title=text(insight.get('title'),160),
            text=text(insight.get('text'),8192),evidence=[text(item,2048) for item in items(insight.get('evidence'),100)]))
    # Derive only from this validated aggregate projection, never from an
    # upstream operations/users extension or a separate local data source.
    from agent_core.operations_overview import attach_operations
    return attach_operations(result)


class AccountDashboardRemoteData(AccountSqlRemoteData):
    """A separate GET-only aggregate service, sharing account authority, never SQL paths."""
    def request_tool_data(self,*args,**kwargs):
        raise AccountSqlError('invalid_request')

    def _failure(self,error,snapshot):
        self._invalidate_bound(error,snapshot)
        self.connection.record_dashboard_probe(snapshot[0],enabled=False if error.code=='dashboard_disabled' else None,code=error.code)

    def request_dashboard(self,params,*,snapshot=None):
        query=dashboard_query(params)
        snapshot=snapshot or self._snapshot();self._check(snapshot)
        value,token,_,_,_=snapshot
        try:
            context=self.connection.tls_context(value)
            opener=self.connection.opener(ProxyHandler({}),HTTPSHandler(context=context),NoRedirect())
            request=Request(endpoint(value['url'])+'/api/workbench?'+urlencode(query),method='GET',
                            headers={'Authorization':'Bearer '+token,'Accept':'application/json'})
            self._check(snapshot)
            with opener.open(request,timeout=90) as response:
                if response.status!=200 or response.headers.get('Content-Type','').partition(';')[0].strip().lower()!='application/json':
                    raise AccountSqlError('invalid_response',502)
                raw=response.read(1024*1024+1)
            if len(raw)>1024*1024:raise AccountSqlError('invalid_response',502)
            packet=dashboard_projection(json.loads(raw));self._check(snapshot)
            requested_days=int(query.get('days','7'))
            period=packet['period']
            actual_days=(date.fromisoformat(period['end_date'])-date.fromisoformat(period['start_date'])).days+1
            if actual_days!=requested_days:raise AccountSqlError('feature_upgrade_required',409)
            self.connection.record_dashboard_probe(value,enabled=True,code='ready')
            return packet
        except HTTPError as exc:
            status=exc.code;exc.close()
            if query.get('days') in ('14','30') and status in (400,409,422):
                raise AccountSqlError('feature_upgrade_required',409) from None
            error=AccountSqlError('session_expired' if status==401 else 'dashboard_disabled' if status in (403,404)
                else 'dashboard_unavailable' if status in (429,500,502,503,504) else 'invalid_request' if status in (400,413,422) else 'connection_failed',
                status if status in (400,401,403,404,413,422,429,503) else 502)
        except AccountSqlError as exc:error=exc
        except (ssl.SSLError,ssl.CertificateError):error=AccountSqlError('tls_error',502)
        except (TimeoutError,http.client.IncompleteRead):error=AccountSqlError('timeout',504)
        except URLError as exc:error=AccountSqlError('tls_error' if isinstance(exc.reason,ssl.SSLError) else 'connection_failed',502)
        except (ConnectionError,OSError):error=AccountSqlError('connection_failed',502)
        except (ValueError,RecursionError,TypeError,KeyError):error=AccountSqlError('invalid_response',502)
        if error.code!='feature_upgrade_required':self._failure(error,snapshot)
        raise error

    async def relay(self,request):
        try:
            if request.method!='GET' or request.url.path!='/api/workbench':raise AccountSqlError('invalid_request')
            pairs=list(request.query_params.multi_items());params=dict(pairs)
            if len(params)!=len(pairs):raise AccountSqlError('invalid_request')
            dashboard_query(params)
            snapshot=await run_in_threadpool(self._snapshot)
            packet=await run_in_threadpool(self.request_dashboard,params,snapshot=snapshot)
            return JSONResponse(packet,headers={'Cache-Control':'no-store'})
        except AccountSqlError as exc:
            return JSONResponse({'error':{'code':exc.code,'message':str(exc)}},status_code=exc.status,
                                headers={'Cache-Control':'no-store'})


class SqlRoutedRemoteData:
    """Preserve the existing data/deep source; override only SQL selection."""
    def __init__(self,base,account_sql):
        self.base,self.account_sql=base,account_sql
        self.account_dashboard=AccountDashboardRemoteData(account_sql.connection,account_sql.gate)
    def __getattr__(self,name):return getattr(self.base,name)
    @property
    def sql_remote_data(self):
        return self.account_sql if self.account_sql.connection.routing_enabled() else self.base
    @property
    def dashboard_remote_data(self):
        return self.account_dashboard if self.account_sql.connection.routing_enabled() else self.base
    def request_tool_data(self,path,method,*,fields=None,upload=None):
        source=self.sql_remote_data if path in SQL_METHODS else self.base
        return source.request_tool_data(path,method,fields=fields,upload=upload)

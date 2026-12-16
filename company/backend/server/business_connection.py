"""Profile-owned, health-only business gateway connection; never changes data routing."""
import base64
import ctypes
import hashlib
from http.client import IncompleteRead
import json
import os
from pathlib import Path
import re
import socket
import ssl
import sys
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPSHandler, HTTPRedirectHandler, ProxyHandler, Request as UrlRequest, build_opener
import uuid

import anyio
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

LIMIT = 96 * 1024
CERT_LIMIT = 64 * 1024
USER_ID = re.compile(r'[a-f0-9]{32}\Z')
# Upper bound for a session the business server may issue. It must not be tighter than
# the server's own SESSION_SECONDS: a legitimate longer session was rejected as
# invalid_account_response (502) and made every sign-in fail. 7 days matches accounts.py;
# the 60s slack absorbs clock skew between this machine and the server.
SESSION_MAX_SECONDS = 7 * 24 * 60 * 60 + 60

class AccountError(ValueError):
    def __init__(self, code, status=400, *, transient=False):
        self.code, self.status, self.transient = code, status, transient
        super().__init__(code)

def public_user(user):
    if (not isinstance(user, dict) or not USER_ID.fullmatch(str(user.get('id', '')))
            or not isinstance(user.get('username'), str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{2,63}', user['username'])
            or not isinstance(user.get('display_name'), str) or len(user['display_name']) > 80
            or user.get('role') not in ('admin', 'member') or type(user.get('active')) is not bool):
        raise AccountError('invalid_account_response', 502)
    return {key: user[key] for key in ('id', 'username', 'display_name', 'role', 'active')}

SESSION = re.compile(r'acct_[A-Za-z0-9_-]{64}\Z')
TOKEN = re.compile(r'[A-Za-z0-9_-]{32,256}\Z')


def linked(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return path.is_symlink() or bool(getattr(info, 'st_file_attributes', 0) & 0x400)


def dpapi(data, *, decrypt=False):
    """Windows current-user encryption, with no plaintext fallback or UI prompt."""
    if sys.platform != 'win32':
        raise ValueError('secure_storage_unavailable')
    from ctypes import wintypes
    class Blob(ctypes.Structure):
        _fields_ = [('size', wintypes.DWORD), ('data', ctypes.POINTER(ctypes.c_byte))]
    buffer = ctypes.create_string_buffer(data)
    source = Blob(len(data), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_byte)))
    result = Blob()
    crypt = ctypes.WinDLL('crypt32', use_last_error=True)
    function = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    function.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p,
                         ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
    function.restype = wintypes.BOOL
    if not function(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise ValueError('secure_storage_unavailable')
    free = ctypes.WinDLL('kernel32').LocalFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = ctypes.c_void_p
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        free(ctypes.cast(result.data, ctypes.c_void_p))


def endpoint(value):
    if not isinstance(value, str) or len(value) > 2048 or any(c.isspace() for c in value) or '\\' in value:
        raise ValueError('invalid_url')
    try:
        parts = urlsplit(value)
        if (parts.scheme != 'https' or not parts.hostname or parts.username or parts.password
                or parts.path not in ('', '/') or parts.query or parts.fragment
                or '%' in parts.hostname or parts.port == 0):
            raise ValueError
    except ValueError:
        raise ValueError('invalid_url') from None
    return 'https://' + parts.netloc


def certificate(pem):
    if not isinstance(pem, str) or len(pem.encode('utf-8')) > CERT_LIMIT:
        raise ValueError('invalid_certificate')
    if not re.fullmatch(r'\s*-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*', pem):
        raise ValueError('invalid_certificate')
    try:
        der = ssl.PEM_cert_to_DER_cert(pem)
        ssl.create_default_context().load_verify_locations(cadata=pem)
    except (ValueError, ssl.SSLError):
        raise ValueError('invalid_certificate') from None
    return hashlib.sha256(der).hexdigest()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


class BusinessConnection:
    def __init__(self, folder, *, protect=dpapi, opener=build_opener, defaults=None):
        self.folder = Path(folder) / 'business-server'
        self.file = self.folder / 'connection.json'
        self.routing_file = self.folder / 'data-routing.json'
        self.recent_file = self.folder / 'recent-accounts.json'
        self.protect, self.opener = protect, opener
        self.lock = threading.RLock()
        self.last_test = None
        self.revision = 0
        self.probing = False
        self.routing_revision = 0
        self.last_data_test = None
        self.last_data_identity = None
        self.defaults = defaults
        # Outside business-server/: deleting connection.json or its directory must
        # not silently turn an existing profile back into a first installation.
        self.bootstrap_file = Path(folder) / 'business-server-initialized.json'

    def _read(self):
        if self.defaults is not None:
            self._bootstrap_defaults()
        return self._read_raw()

    def _read_raw(self):
        if linked(self.folder) or linked(self.file):
            raise ValueError('configuration_unavailable')
        if not self.file.exists():
            return {}
        try:
            if self.file.stat().st_size > LIMIT:
                raise ValueError
            value = json.loads(self.file.read_text(encoding='utf-8'))
            if not isinstance(value, dict) or value.get('version') != 1:
                raise ValueError
            if 'url' in value:
                endpoint(value['url'])
            if 'default_trust_version' in value:
                if (self.defaults is None or value['default_trust_version'] != self.defaults.version
                        or value.get('url') != self.defaults.origin):
                    raise ValueError
            return value
        except (OSError, ValueError):
            raise ValueError('configuration_unavailable') from None

    def _bootstrap_defaults(self):
        if linked(self.folder.parent) or linked(self.folder) or linked(self.file) or linked(self.bootstrap_file):
            raise ValueError('configuration_unavailable')
        if self.bootstrap_file.exists():
            try:
                if (self.bootstrap_file.stat().st_size > 1024
                        or json.loads(self.bootstrap_file.read_text()) != {'version': 1}
                        or not self.file.is_file()):
                    raise ValueError
            except (OSError, ValueError):
                raise ValueError('configuration_unavailable') from None
            return
        existed = self.file.exists()
        value = self._read_raw()  # Validate legacy data before creating any marker.
        if not existed and self.folder.exists():
            raise ValueError('configuration_unavailable')
        changed = False
        if not existed:
            value = dict(version=1, url=self.defaults.origin, auth_mode='account',
                         default_trust_version=self.defaults.version)
            changed = True
        elif (value.get('url') == self.defaults.origin
              and not any(key in value for key in ('certificate_pem', 'certificate_sha256', 'certificate_name', 'default_trust_version'))):
            # One-time upgrade for this origin only. Never replace an imported cert.
            value['default_trust_version'] = self.defaults.version
            changed = True
        if changed:
            self.defaults.certificate_pem()
        self.folder.parent.mkdir(parents=True, exist_ok=True)
        try:
            with os.fdopen(os.open(self.bootstrap_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'w') as stream:
                json.dump({'version': 1}, stream)
                stream.flush(); os.fsync(stream.fileno())
        except FileExistsError:
            # Another local process won first initialization; read its committed
            # configuration, or fail closed while it is incomplete.
            if not self.file.is_file():
                raise ValueError('configuration_unavailable') from None
            return
        if changed:
            try:
                self._write(value)
            except OSError:
                raise ValueError('configuration_unavailable') from None

    def _certificate_metadata(self, value):
        if value.get('certificate_pem'):
            digest = certificate(value['certificate_pem'])
            if value.get('certificate_sha256') != digest:
                raise ValueError('configuration_unavailable')
            return dict(certificate_name=value.get('certificate_name', ''), certificate_sha256=digest)
        if any(key in value for key in ('certificate_pem', 'certificate_sha256', 'certificate_name')):
            # Legacy display metadata never establishes TLS trust or permits a
            # fallback to the bundled certificate.
            return dict(certificate_name=value.get('certificate_name', ''),
                        certificate_sha256=value.get('certificate_sha256', ''))
        if value.get('default_trust_version'):
            return self.defaults.metadata()
        return dict(certificate_name='', certificate_sha256='')

    def tls_context(self, value):
        """One transport policy for login, health, SQL, dashboard and feedback."""
        context = ssl.create_default_context()
        try:
            self._certificate_metadata(value)
            if not value.get('certificate_pem') and any(key in value for key in ('certificate_pem', 'certificate_sha256', 'certificate_name')):
                raise ValueError('configuration_unavailable')
            if value.get('certificate_pem'):
                context.load_verify_locations(cadata=value['certificate_pem'])
            elif value.get('default_trust_version'):
                if (self.defaults is None or value.get('url') != self.defaults.origin
                        or value['default_trust_version'] != self.defaults.version):
                    raise ValueError('configuration_unavailable')
                context.load_verify_locations(cadata=self.defaults.certificate_pem())
        except (ValueError, OSError):
            raise ssl.SSLError('business_server_trust_unavailable') from None
        return context

    def status(self):
        with self.lock:
            value = self._read()
            return dict(url=value.get('url', ''), token_saved=bool(value.get('token_encrypted')),
                        **self._certificate_metadata(value),
                        last_test=self.last_test, data_routing_enabled=self.routing_enabled(value),
                        data_routing=self.routing_status(value), auth_mode=value.get('auth_mode', 'legacy'),
                        account=self._account_status(value), recent_accounts=self._recent_accounts(value))

    @staticmethod
    def _recent_item(user):
        if (not isinstance(user,dict) or set(user)!={'username','display_name'}
                or not isinstance(user['username'],str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{2,63}',user['username'])
                or not isinstance(user['display_name'],str) or len(user['display_name'])>80
                or any(ord(c)<32 or ord(c)==127 for c in user['display_name'])):
            raise ValueError('recent_accounts_unavailable')
        user['display_name'].encode('utf-8')
        return {'username':user['username'],'display_name':user['display_name']}

    def _read_recent(self):
        try:
            if linked(self.folder) or linked(self.recent_file): return None
            if not self.recent_file.exists(): return {'version':1,'servers':[]}
            if not self.recent_file.is_file() or self.recent_file.stat().st_size>16384: return None
            history=json.loads(self.recent_file.read_text(encoding='utf-8'))
            if (not isinstance(history,dict) or set(history)!={'version','servers'} or type(history['version']) is not int or history['version']!=1
                    or not isinstance(history['servers'],list) or len(history['servers'])>3): return None
            urls=set()
            for server in history['servers']:
                if not isinstance(server,dict) or set(server)!={'url','accounts'}: return None
                url=endpoint(server['url'])
                if url!=server['url'] or url in urls: return None
                urls.add(url)
                accounts=server['accounts']
                if not isinstance(accounts,list) or len(accounts)>3: return None
                names=set()
                for item in accounts:
                    checked=self._recent_item(item)
                    if checked['username'] in names: return None
                    names.add(checked['username'])
            return history
        except (OSError,ValueError,TypeError,KeyError,RecursionError):
            return None

    def _recent_accounts(self,value,history=None):
        history=self._read_recent() if history is None else history
        if history is None: return []
        url=value.get('url','')
        for server in history['servers']:
            if server['url']==url: return [dict(item) for item in server['accounts']]
        # Read-only migration projection, never proof of authentication. Persisting an
        # empty server bucket on explicit removal prevents this seed from reappearing.
        session=value.get('account_session') or {}
        if value.get('auth_mode')=='account' and session.get('url')==url:
            try:
                user=public_user(session.get('user'))
                return [self._recent_item({key:user[key] for key in ('username','display_name')})]
            except (ValueError,KeyError,TypeError): pass
        return []

    def _write_recent(self,history):
        if linked(self.folder) or linked(self.recent_file): raise ValueError('recent_accounts_unavailable')
        self.folder.mkdir(parents=True,exist_ok=True)
        temporary=self.folder/(uuid.uuid4().hex+'.tmp')
        try:
            with os.fdopen(os.open(temporary,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600),'w',encoding='utf-8') as stream:
                json.dump(history,stream,ensure_ascii=True)
                stream.flush();os.fsync(stream.fileno())
            os.replace(temporary,self.recent_file)
        finally: temporary.unlink(missing_ok=True)
        # This metadata has no bearing on session identity, proof or auth revision.

    def _remember_recent(self,value,user):
        history=self._read_recent()
        if history is None: return
        item=self._recent_item({key:user[key] for key in ('username','display_name')})
        accounts=self._recent_accounts(value,history)
        accounts=[item]+[row for row in accounts if row['username']!=item['username']]
        server={'url':value['url'],'accounts':accounts[:3]}
        history['servers']=([server]+[row for row in history['servers'] if row['url']!=value['url']])[:3]
        self._write_recent(history)

    def account_recent_remove(self,body):
        if (not isinstance(body,dict) or set(body)!={'username'} or not isinstance(body['username'],str)
                or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{2,63}',body['username'])):
            raise AccountError('invalid_recent_account_request')
        with self.lock:
            value=self._read();url=value.get('url')
            if not url: raise AccountError('configuration_incomplete')
            history=self._read_recent()
            if history is None: raise AccountError('recent_accounts_unavailable')
            accounts=[item for item in self._recent_accounts(value,history) if item['username']!=body['username']]
            history['servers']=([{'url':url,'accounts':accounts}]+[row for row in history['servers'] if row['url']!=url])[:3]
            self._write_recent(history)
            return self.status()

    @staticmethod
    def account_identity(value):
        session=value.get('account_session') or {}
        return hashlib.sha256(json.dumps((value.get('url'),value.get('auth_mode'),value.get('certificate_pem'),value.get('default_trust_version'),
            session.get('url'),session.get('token_encrypted'),session.get('expires_at'),session.get('user')),
            sort_keys=True,separators=(',',':')).encode()).hexdigest()

    def routing_enabled(self, value=None):
        with self.lock:
            value=self._read() if value is None else value
            if linked(self.folder) or linked(self.routing_file):raise ValueError('configuration_unavailable')
            if not self.routing_file.exists():return value.get('auth_mode')=='account'
            try:
                if self.routing_file.stat().st_size>2048:raise ValueError
                preference=json.loads(self.routing_file.read_text(encoding='utf-8'))
                if (not isinstance(preference,dict) or set(preference)!={'version','enabled'}
                        or preference['version']!=1 or type(preference['enabled']) is not bool):raise ValueError
                return preference['enabled']
            except (OSError,ValueError,KeyError):raise ValueError('configuration_unavailable') from None

    def routing_status(self,value=None):
        value=self._read() if value is None else value
        if not self.routing_enabled(value):
            return dict(sql_enabled=None,sql_proposal_enabled=None,dashboard_enabled=None,code='disabled',checked_at=None)
        if self.last_data_test is not None and self.last_data_identity==self.account_identity(value):
            return dict(self.last_data_test)
        return dict(sql_enabled=None,sql_proposal_enabled=None,dashboard_enabled=None,code='verification_required',checked_at=None)

    def record_data_probe(self,value,*,sql_enabled=None,sql_proposal_enabled=None,code='verification_required',dashboard_enabled='unchanged'):
        with self.lock:
            if self.account_identity(self._read())!=self.account_identity(value):return
            previous=self.routing_status(value)
            self.last_data_identity=self.account_identity(value)
            self.last_data_test=dict(sql_enabled=sql_enabled,sql_proposal_enabled=sql_proposal_enabled,
                                     dashboard_enabled=previous.get('dashboard_enabled') if dashboard_enabled=='unchanged' else dashboard_enabled,
                                     code=code,checked_at=int(time.time()))

    def record_dashboard_probe(self,value,*,enabled=None,code='verification_required'):
        with self.lock:
            if self.account_identity(self._read())!=self.account_identity(value):return
            previous=self.routing_status(value)
            self.last_data_identity=self.account_identity(value)
            self.last_data_test=dict(previous,dashboard_enabled=enabled,dashboard_code=code,dashboard_checked_at=int(time.time()))

    def _write_routing(self,enabled):
        # Deliberately separate from authentication settings: changing the local
        # SQL preference must not invalidate login leases or overwrite in-flight /me.
        if linked(self.folder) or linked(self.routing_file):raise ValueError('configuration_unavailable')
        self.folder.mkdir(parents=True,exist_ok=True)
        temporary=self.folder/(uuid.uuid4().hex+'.tmp')
        try:
            with os.fdopen(os.open(temporary,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600),'w',encoding='utf-8') as stream:
                json.dump({'version':1,'enabled':enabled},stream)
            os.replace(temporary,self.routing_file)
        finally:temporary.unlink(missing_ok=True)
        self.routing_revision+=1

    def data_routing(self,body,*,authorize=None):
        if not isinstance(body,dict) or set(body)!={'enabled'} or type(body['enabled']) is not bool:
            raise AccountError('invalid_routing_request')
        enabled=body['enabled']
        with self.lock:
            value=self._read();identity=self.account_identity(value);routing_revision=self.routing_revision
            if value.get('auth_mode')!='account' or not self._account_status(value)['authenticated']:
                raise AccountError('session_expired',401)
        if enabled:
            account=self.account_me()['account']
            if not account.get('authenticated') or not account.get('user',{}).get('active'):
                raise AccountError('session_expired',401)
            with self.lock:
                current=self._read()
                if self.account_identity(current)!=identity:raise AccountError('settings_changed',409)
            result=self._probe(current)
            self.record_data_probe(current,sql_enabled=result.get('sql_enabled') if result.get('online') else None,
                sql_proposal_enabled=result.get('sql_proposal_enabled') if result.get('online') else None,
                dashboard_enabled=result.get('dashboard_enabled') if result.get('online') else None,
                code='ready' if result.get('online') and result.get('sql_enabled') else 'sql_not_available' if result.get('online') else result['code'])
            if not result.get('online'):
                if result.get('code')=='unauthorized':
                    with self.lock:
                        if self.account_identity(self._read())!=identity:raise AccountError('settings_changed',409)
                        latest=self._read();latest.pop('account_session',None);self._write(latest)
                    raise AccountError('session_expired',401)
                raise AccountError(result.get('code','connection_failed'),502)
            if result.get('sql_enabled') is not True:raise AccountError('sql_not_available',503)
        with self.lock:
            if identity!=self.account_identity(self._read()):
                raise AccountError('settings_changed',409)
            if routing_revision!=self.routing_revision:raise AccountError('routing_changed',409)
            if authorize is not None:authorize()
            self._write_routing(enabled)
            return self.status()

    def _write(self, value):
        if linked(self.folder) or linked(self.file):
            raise ValueError('configuration_unavailable')
        self.folder.mkdir(parents=True, exist_ok=True)
        temporary = self.folder / (uuid.uuid4().hex + '.tmp')
        try:
            with os.fdopen(os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'w', encoding='utf-8') as stream:
                json.dump(value, stream)
            os.replace(temporary, self.file)
        finally:
            temporary.unlink(missing_ok=True)
        self.last_test = None
        self.revision += 1

    def save(self, body):
        with self.lock:
            url = endpoint(body.get('url'))
            token = body.get('token', '')
            if not isinstance(token, str) or (token and not TOKEN.fullmatch(token)):
                raise ValueError('invalid_token')
            value = self._read()
            mode = body.get('auth_mode', value.get('auth_mode', 'legacy'))
            if mode not in ('legacy', 'account'): raise ValueError('invalid_auth_mode')
            if mode == 'legacy' and value.get('token_encrypted') and value.get('url') != url and not token:
                raise ValueError('token_required_for_new_url')
            if value.get('url') != url:
                value.pop('account_session', None)
                value.pop('token_encrypted', None)
                value.pop('default_trust_version', None)
            if self.defaults is not None and url == self.defaults.origin and not value.get('certificate_pem'):
                self.defaults.certificate_pem()
                value['default_trust_version'] = self.defaults.version
            if token:
                value['token_encrypted'] = base64.b64encode(self.protect(token.encode())).decode('ascii')
            value.update(version=1, url=url, auth_mode=mode)
            self._write(value)
            return self.status()

    def import_certificate(self, body):
        with self.lock:
            pem = body.get('pem')
            fingerprint = certificate(pem)
            name = body.get('name', '')
            if not isinstance(name, str) or not re.fullmatch(r'[^/\\\x00-\x1f]{1,128}', name):
                raise ValueError('invalid_certificate')
            value = self._read()
            value.pop('account_session', None)
            value.pop('default_trust_version', None)
            value.update(version=1, certificate_pem=pem, certificate_name=name, certificate_sha256=fingerprint)
            self._write(value)
            return self.status()

    def clear(self):
        with self.lock:
            self._read()  # Reject linked or malformed config rather than touching another file.
            self._write({'version': 1})
            return self.status()

    def probe(self):
        with self.lock:
            if self.probing:
                raise ValueError('test_in_progress')
            value = self._read()
            if not value.get('url') or not (value.get('account_session') if value.get('auth_mode') == 'account' else value.get('token_encrypted')):
                raise ValueError('configuration_incomplete')
            self.probing = True
            revision = self.revision
        try:
            result = self._probe(value)
            result['checked_at'] = int(time.time())
            with self.lock:
                # A save/clear while probing must never make newer settings look online.
                if revision == self.revision:
                    if value.get('auth_mode') == 'account' and result.get('code') in ('unauthorized','session_expired'):
                        value.pop('account_session', None); self._write(value); result['code'] = 'session_expired'
                    self.last_test = result
                return self.status()
        finally:
            with self.lock:
                self.probing = False

    @staticmethod
    def _account_status(value):
        session = value.get('account_session') or {}
        if not session: return dict(saved=False, authenticated=False, needs_login=True)
        try:
            user = public_user(session['user'])
            expiry = session['expires_at']
            valid = type(expiry) in (int, float) and expiry > time.time() and user['active'] and session.get('url') == value.get('url')
            return dict(saved=True, authenticated=bool(valid), needs_login=not valid, expires_at=expiry, user=user)
        except (ValueError, KeyError):
            return dict(saved=True, authenticated=False, needs_login=True)


    def _remote_account(self, value, path, *, token=None, body=None):
        try:
            context = self.tls_context(value)
            headers = {'Accept': 'application/json'}
            if token: headers['Authorization'] = 'Bearer ' + token
            if body is not None: headers['Content-Type'] = 'application/json'
            req = UrlRequest(endpoint(value['url']) + '/api/accounts/' + path, headers=headers,
                             data=json.dumps(body).encode() if body is not None else None,
                             method='POST' if body is not None else 'GET')
            opener = self.opener(ProxyHandler({}), HTTPSHandler(context=context), NoRedirect())
            with opener.open(req, timeout=5) as response:
                if response.status != 200 or response.headers.get('Content-Type', '').partition(';')[0].strip().lower() != 'application/json':
                    raise AccountError('invalid_account_response', 502)
                raw = response.read(65537)
            if len(raw) > 65536: raise AccountError('invalid_account_response', 502)
            packet = json.loads(raw)
            if not isinstance(packet, dict): raise AccountError('invalid_account_response', 502)
            return packet
        except HTTPError as error:
            try:
                upstream_code = None
                if path == 'password' and error.code in (400,401):
                    try: upstream_code = json.loads(error.read(4097)).get('error', {}).get('code')
                    except Exception: pass
                code = ('invalid_current_password' if upstream_code in ('invalid_credentials','invalid_current_password') else
                        'account_api_unavailable' if error.code == 404 or 500 <= error.code <= 599 else
                        'invalid_credentials' if error.code == 401 and path == 'login' else
                        'session_expired' if error.code == 401 else 'forbidden' if error.code == 403 else
                        'account_conflict' if error.code == 409 else 'login_rate_limited' if error.code == 429 else
                        'redirect_refused' if 300 <= error.code < 400 else 'account_request_failed')
                raise AccountError(code, error.code if error.code in (400,401,403,409,429) else 502,
                                   transient=500 <= error.code <= 599) from None
            finally: error.close()
        except AccountError: raise
        except (ssl.SSLError, ssl.CertificateError): raise AccountError('tls_error', 502) from None
        except (TimeoutError, socket.timeout): raise AccountError('timeout', 504, transient=True) from None
        except (ConnectionError,IncompleteRead): raise AccountError('connection_failed',502,transient=True) from None
        except URLError as error:
            tls=isinstance(error.reason, ssl.SSLError)
            raise AccountError('tls_error' if tls else 'connection_failed',502,transient=not tls) from None
        except Exception: raise AccountError('invalid_account_response', 502) from None

    def account_login(self, body):
        if set(body) != {'username', 'password'}: raise AccountError('invalid_credentials_request')
        username, password = body.get('username'), body.get('password')
        if not isinstance(username, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{2,63}', username) or not isinstance(password, str) or not 6 <= len(password) <= 128 or len(password.encode('utf-8')) > 512:
            raise AccountError('invalid_credentials_request')
        with self.lock:
            value = self._read(); revision = self.revision
            if not value.get('url'): raise AccountError('configuration_incomplete')
        packet = self._remote_account(value, 'login', body={'username': username, 'password': password})
        token = packet.get('token'); expiry = packet.get('expires_at'); user = public_user(packet.get('user'))
        if not isinstance(token, str) or not SESSION.fullmatch(token) or type(expiry) not in (int, float) or not time.time() < expiry < time.time() + SESSION_MAX_SECONDS or not user['active']:
            raise AccountError('invalid_account_response', 502)
        try: encrypted = base64.b64encode(self.protect(token.encode())).decode('ascii')
        except Exception:
            try: self._remote_account(value, 'logout', token=token, body={})
            except ValueError: pass
            raise AccountError('secure_storage_unavailable') from None
        with self.lock:
            if revision == self.revision:
                value['account_session'] = dict(url=value['url'], token_encrypted=encrypted, expires_at=expiry, user=user)
                value['auth_mode'] = 'account'; self._write(value)
                try: self._remember_recent(value,user)
                except Exception: pass  # Optional display metadata must never undo successful authentication.
                return self.status()
        try: self._remote_account(value, 'logout', token=token, body={})
        except ValueError: pass
        raise AccountError('settings_changed', 409)

    def _account_request(self, path, body=None, *, admin=False):
        with self.lock:
            value = self._read(); revision = self.revision
            if not self._account_status(value)['authenticated']: raise AccountError('session_expired', 401)
            if admin and value['account_session']['user']['role'] != 'admin': raise AccountError('forbidden', 403)
            try:
                token = self.protect(base64.b64decode(value['account_session']['token_encrypted'], validate=True), decrypt=True).decode('ascii')
                if not SESSION.fullmatch(token): raise ValueError
            except Exception: raise AccountError('secure_storage_unavailable') from None
        try: result = self._remote_account(value, path, token=token, body=body)
        except AccountError as error:
            if error.code == 'session_expired':
                with self.lock:
                    if revision == self.revision:
                        value.pop('account_session', None); self._write(value)
            raise
        with self.lock:
            if revision != self.revision: raise AccountError('settings_changed', 409)
            if path == 'password':
                if result.get('changed') is not True: raise AccountError('invalid_account_response', 502)
                value.pop('account_session', None); self._write(value)
                return self.status()
            if path == 'me':
                user = public_user(result.get('user'))
                if not user['active']:
                    value.pop('account_session', None); self._write(value)
                    raise AccountError('session_expired', 401)
                # An unchanged online identity must not rewrite encrypted settings
                # or revoke a valid desktop proof every time /me is checked.
                if value['account_session']['user'] != user:
                    value['account_session']['user'] = user; self._write(value)
                return self.status()
        if path == 'members' and body is None:
            members = result.get('members')
            if not isinstance(members, list) or len(members) > 100: raise AccountError('invalid_account_response', 502)
            return {'members': [public_user(user) for user in members]}
        user = public_user(result.get('user'))
        if path.endswith('/password') and user['id'] == value['account_session']['user']['id']:
            with self.lock:
                if revision != self.revision: raise AccountError('settings_changed', 409)
                value.pop('account_session', None); self._write(value)
        return {'user': user}

    def account_me(self): return self._account_request('me')
    def account_members(self): return self._account_request('members', admin=True)

    def account_member(self, body):
        action = body.get('action'); ident = body.get('id')
        if action == 'create':
            if set(body) != {'action','username','display_name','password','role'}: raise AccountError('invalid_member_request')
            data = {k: body[k] for k in ('username','display_name','password','role')}
            if not isinstance(data['username'],str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{2,63}',data['username']) or not isinstance(data['display_name'],str) or len(data['display_name']) > 80 or data['role'] not in ('admin','member'):
                raise AccountError('invalid_member_request')
            path = 'members'
        elif action in ('status','password') and isinstance(ident,str) and USER_ID.fullmatch(ident):
            field = 'active' if action == 'status' else 'password'
            if set(body) != {'action','id',field}: raise AccountError('invalid_member_request')
            data = {field: body[field]}; path = 'members/' + ident + '/' + action
            if field == 'active' and type(data[field]) is not bool: raise AccountError('invalid_member_request')
        else: raise AccountError('invalid_member_request')
        if 'password' in data and (not isinstance(data['password'],str) or not 6 <= len(data['password']) <= 128 or len(data['password'].encode('utf-8')) > 512): raise AccountError('invalid_member_request')
        return self._account_request(path,data,admin=True)

    def account_password(self, body):
        if set(body) != {'current_password','new_password'} or any(not isinstance(body[key],str) or not 6 <= len(body[key]) <= 128 or len(body[key].encode('utf-8')) > 512 for key in body):
            raise AccountError('invalid_credentials_request')
        return self._account_request('password',body)

    def account_logout(self):
        with self.lock:
            value = self._read(); session = value.pop('account_session', None)
            self._write(value)
        confirmed = not session
        if session:
            try:
                token = self.protect(base64.b64decode(session['token_encrypted'],validate=True),decrypt=True).decode('ascii')
                if not SESSION.fullmatch(token): raise ValueError
                packet = self._remote_account(value,'logout',token=token,body={}); confirmed = packet.get('ok') is True
            except AccountError as error: confirmed = error.code == 'session_expired'
            except Exception: pass
        return dict(self.status(), logout_remote_confirmed=confirmed)

    def _probe(self, value):
        try:
            saved = value['account_session']['token_encrypted'] if value.get('auth_mode') == 'account' else value['token_encrypted']
            if value.get('auth_mode') == 'account' and not self._account_status(value)['authenticated']:
                return dict(online=False, code='session_expired')
            token = self.protect(base64.b64decode(saved, validate=True), decrypt=True).decode('ascii')
            if not (SESSION if value.get('auth_mode') == 'account' else TOKEN).fullmatch(token):
                raise ValueError
        except Exception:
            return dict(online=False, code='secure_storage_unavailable')
        try:
            context = self.tls_context(value)
            request = UrlRequest(endpoint(value['url']) + '/api/data-gateway/health',
                                 headers={'Authorization': 'Bearer ' + token, 'Accept': 'application/json'}, method='GET')
            opener = self.opener(ProxyHandler({}), HTTPSHandler(context=context), NoRedirect())
            with opener.open(request, timeout=5) as response:
                if response.status != 200:
                    return dict(online=False, code='http_error')
                if response.headers.get('Content-Type', '').partition(';')[0].strip().lower() != 'application/json':
                    raise ValueError
                raw = response.read(65537)
            if len(raw) > 65536:
                raise ValueError
            packet = json.loads(raw)
            if (not isinstance(packet, dict) or packet.get('service') != 'data-agent-gateway'
                    or not isinstance(packet.get('version'), str)
                    or not re.fullmatch(r'[A-Za-z0-9.+_-]{1,64}', packet['version'])
                    or type(packet.get('sql_enabled')) is not bool
                    or type(packet.get('deep_analysis_enabled')) is not bool):
                raise ValueError
            return dict(online=True, code='ok', version=packet['version'],
                        sql_enabled=packet['sql_enabled'], sql_proposal_enabled=packet.get('sql_proposal_enabled') is True,
                        dashboard_enabled=packet.get('dashboard_enabled') is True,
                        deep_analysis_enabled=packet['deep_analysis_enabled'])
        except HTTPError as error:
            try:
                return dict(online=False, code='unauthorized' if error.code in (401, 403) else 'redirect_refused' if 300 <= error.code < 400 else 'http_error')
            finally:
                error.close()
        except (ssl.SSLError, ssl.CertificateError):
            return dict(online=False, code='tls_error')
        except (TimeoutError, socket.timeout):
            return dict(online=False, code='timeout')
        except URLError as error:
            return dict(online=False, code='tls_error' if isinstance(error.reason, ssl.SSLError) else 'timeout' if isinstance(error.reason, TimeoutError) else 'connection_failed')
        except (ValueError, UnicodeError, KeyError):
            return dict(online=False, code='invalid_health')
        except Exception:
            return dict(online=False, code='connection_failed')


def create_router(allowed):
    router = APIRouter(prefix='/business-server', tags=['business-server'])
    messages = {'invalid_url': '请输入不含路径或账号的 HTTPS 服务器地址', 'invalid_token': '令牌格式无效',
                'token_required_for_new_url': '服务器地址已更改，请重新填写令牌后保存',
                'invalid_certificate': '请选择有效的 PEM 证书，大小不超过 64KB',
                'configuration_incomplete': '请先保存服务器地址和令牌', 'test_in_progress': '正在测试连接',
                'secure_storage_unavailable': 'Windows 安全存储不可用，请重新保存令牌',
                'configuration_unavailable': '连接配置不可用'}

    account_messages = {'account_api_unavailable': '账号服务尚未启用或暂时不可用，请联系管理员；可保留原有令牌连接方式。',
        'invalid_credentials': '账号或密码错误；若服务端尚未升级，请使用原有令牌方式。',
        'session_expired': '登录已过期或被撤销，请重新登录。', 'forbidden': '当前账号没有成员管理权限。',
        'account_conflict': '操作冲突：请勿禁用自己，并至少保留一名活跃管理员。',
        'invalid_current_password': '当前密码不正确，请重新输入。',
        'login_rate_limited': '登录尝试过于频繁，请稍后再试。', 'settings_changed': '连接配置已改变，请重新操作。',
        'invalid_credentials_request': '用户名需3–64位字母数字或_.-，密码需6–128字符。',
        'invalid_member_request': '成员信息无效，请检查用户名、角色和密码长度。',
        'tls_error': '证书验证失败，请检查服务器地址与可信证书。', 'timeout': '账号服务器连接超时。',
        'connection_failed': '无法连接账号服务器。', 'secure_storage_unavailable': 'Windows安全存储不可用。',
        'configuration_incomplete': '请先保存服务器地址和证书。'}

    messages['default_certificate_unavailable'] = '\u5185\u7f6e\u670d\u52a1\u5668\u8bc1\u4e66\u7f3a\u5931\u6216\u5df2\u635f\u574f\uff0c\u8bf7\u4fee\u590d\u5b89\u88c5\u6216\u8054\u7cfb\u7ba1\u7406\u5458'

    def store(request):
        if not getattr(request.app.state, 'business_connection_enabled', False) or not allowed(request, native=True):
            raise PermissionError
        return request.app.state.business_connection

    async def action(request, method):
        gate = getattr(request.app.state, 'desktop_login_gate', None)
        changing = False
        generation = None
        try:
            connection = store(request)
            if gate is not None and method in ('account_logout','account_login','save','import_certificate','clear','account_password'):
                gate.begin_mutation()
                changing = True
            if gate is not None:
                with gate.lock: generation=gate.generation
            body = {}
            if method in ('save','import_certificate','account_login','account_member','account_password','data_routing','account_recent_remove'):
                raw = bytearray()
                async for chunk in request.stream():
                    if len(raw) + len(chunk) > LIMIT:
                        return JSONResponse({'error': '请求过大'}, status_code=413)
                    raw.extend(chunk)
                try:
                    body = json.loads(raw)
                    if not isinstance(body, dict):
                        raise ValueError
                except ValueError:
                    return JSONResponse({'error': '请求格式无效'}, status_code=400)
            function = getattr(connection, method)
            if method=='data_routing':
                if gate is None:raise AccountError('session_expired',401)
                def authorize_routing():
                    if not gate.status()['authenticated']:raise AccountError('session_expired',401)
                    with gate.lock:
                        if generation!=gate.generation:raise AccountError('settings_changed',409)
                result=await anyio.to_thread.run_sync(lambda:function(body,authorize=authorize_routing))
            elif gate is not None and method == 'account_me':
                state = await anyio.to_thread.run_sync(gate.verify)
                if not state['authenticated']:
                    raise AccountError(state['reason'], 401 if state['reason'] == 'session_expired' else 502)
                result = await anyio.to_thread.run_sync(connection.status)
            else:
                result = await anyio.to_thread.run_sync(function, body) if method in ('save', 'import_certificate', 'account_login', 'account_member', 'account_password', 'account_recent_remove') else await anyio.to_thread.run_sync(function)
            if gate is not None:
                if method in ('save', 'import_certificate', 'clear', 'account_login', 'account_password', 'account_logout'):
                    gate.invalidate('verification_required')
                else:
                    await anyio.to_thread.run_sync(gate.status)
            return JSONResponse(result, headers={'Cache-Control': 'no-store'})
        except AccountError as error:
            if gate is not None and error.code in ('session_expired','tls_error',
                    'invalid_account_response','secure_storage_unavailable','settings_changed'):
                with gate.lock:
                    if generation == gate.generation:
                        gate.invalidate(error.code)
            return JSONResponse({'error': {'code': error.code, 'message': account_messages.get(error.code, '账号请求失败，请稍后重试。')}}, status_code=error.status)
        except PermissionError:
            return JSONResponse({'error': '仅可信本机桌面可管理服务器连接'}, status_code=403)
        except ValueError as error:
            return JSONResponse({'error': messages.get(str(error), '连接操作失败')}, status_code=400)
        except Exception:
            return JSONResponse({'error': '连接操作失败'}, status_code=500)
        finally:
            if changing:
                gate.end_mutation()

    @router.get('/status')
    async def status(request: Request):
        return await action(request, 'status')

    @router.post('/save')
    async def save(request: Request):
        return await action(request, 'save')

    @router.post('/certificate')
    async def import_certificate(request: Request):
        return await action(request, 'import_certificate')

    @router.post('/test')
    async def test(request: Request):
        return await action(request, 'probe')

    @router.post('/clear')
    async def clear(request: Request):
        return await action(request, 'clear')
    @router.post('/account/login')
    async def account_login(request: Request): return await action(request, 'account_login')

    @router.post('/account/recent/remove')
    async def account_recent_remove(request: Request): return await action(request,'account_recent_remove')

    @router.post('/data-routing')
    async def data_routing(request: Request):return await action(request,'data_routing')

    @router.get('/account/me')
    async def account_me(request: Request): return await action(request, 'account_me')

    @router.post('/account/logout')
    async def account_logout(request: Request): return await action(request, 'account_logout')

    @router.post('/account/password')
    async def account_password(request: Request): return await action(request, 'account_password')

    @router.get('/account/members')
    async def account_members(request: Request): return await action(request, 'account_members')

    @router.post('/account/members')
    async def account_member(request: Request): return await action(request, 'account_member')

    return router

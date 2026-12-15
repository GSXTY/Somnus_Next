"""Independent gateway accounts. No analytics/database-service permissions are granted."""
from contextlib import contextmanager
import hashlib
import hmac
import os
from pathlib import Path
import re
import secrets
import sqlite3
import threading
import time
import uuid

USERNAME = re.compile(r'[a-z0-9][a-z0-9_.-]{2,63}\Z')
SESSION = re.compile(r'acct_[A-Za-z0-9_-]{64}\Z')
HASH_GATE = threading.BoundedSemaphore(2)
# A desktop application is expected to stay signed in across a working week rather than
# ask for the password again every eight hours; the session is still revoked on logout,
# on a password change, and by the account being deactivated.
SESSION_SECONDS = 7 * 24 * 60 * 60
RATE_WINDOW = 15 * 60


class AccountError(Exception):
    def __init__(self, code, message, status):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def invalid():
    return AccountError('invalid_request', '账号请求格式无效', 400)


def username(value):
    if not isinstance(value, str):
        raise invalid()
    value = value.strip().lower()
    if not USERNAME.fullmatch(value):
        raise invalid()
    return value


def password_bytes(value):
    if not isinstance(value, str) or not 6 <= len(value) <= 128:
        raise invalid()
    try:
        value = value.encode('utf-8')
    except UnicodeError:
        raise invalid() from None
    if len(value) > 512:
        raise invalid()
    return value


def derive(password, salt):
    # 32 MiB per operation, CPU cost p=3; at most two simultaneous operations.
    with HASH_GATE:
        return hashlib.scrypt(password, salt=salt, n=32768, r=8, p=3, maxmem=64 * 1024 * 1024, dklen=32)


def password_hash(value):
    salt = secrets.token_bytes(16)
    return salt.hex() + ':' + derive(password_bytes(value), salt).hex()


def check_password(value, stored):
    salt, expected = stored.split(':')
    return hmac.compare_digest(derive(value, bytes.fromhex(salt)), bytes.fromhex(expected))


def user_packet(row):
    return {key: bool(row[key]) if key == 'active' else row[key]
            for key in ('id', 'username', 'display_name', 'role', 'active')}


class Accounts:
    def __init__(self, database, *, clock=time.time):
        self.database = Path(database).expanduser().absolute()
        self.clock = clock
        self.database.parent.mkdir(parents=True, exist_ok=True)
        if self.database.is_symlink() or getattr(self.database.lstat() if self.database.exists() else None, 'st_file_attributes', 0) & 0x400:
            raise ValueError('Account database must be a regular local file')
        with self._db(write=True) as db:
            version = db.execute('PRAGMA user_version').fetchone()[0]
            existing = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
            if version not in (0, 1) or (version == 0 and existing):
                raise ValueError('Use a new, dedicated account SQLite database')
            db.execute('''CREATE TABLE IF NOT EXISTS account_users (
                id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('admin','member')), active INTEGER NOT NULL CHECK(active IN (0,1)),
                password_hash TEXT NOT NULL, created_at INTEGER NOT NULL)''')
            db.execute('''CREATE TABLE IF NOT EXISTS account_sessions (
                token_hash BLOB PRIMARY KEY, user_id TEXT NOT NULL REFERENCES account_users(id),
                expires_at INTEGER NOT NULL)''')
            db.execute('CREATE INDEX IF NOT EXISTS account_session_user ON account_sessions(user_id)')
            db.execute('''CREATE TABLE IF NOT EXISTS account_login_limits (
                bucket BLOB PRIMARY KEY, started_at INTEGER NOT NULL, attempts INTEGER NOT NULL)''')
            db.execute('PRAGMA user_version=1')
        try:
            os.chmod(self.database, 0o600)
        except OSError:
            raise ValueError('Account database permissions could not be secured') from None
        # Constant dummy verifier means absent/disabled accounts still pay password KDF cost.
        self.dummy_hash = secrets.token_bytes(16).hex() + ':' + ('00' * 32)

    @contextmanager
    def _db(self, *, write=False):
        db = sqlite3.connect(self.database, timeout=10, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA secure_delete=ON')
            db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    def initialize_admin(self, name, display_name, password):
        name, display_name = self._fields(name, display_name, 'admin')
        hashed = password_hash(password)
        with self._db(write=True) as db:
            if db.execute('SELECT 1 FROM account_users LIMIT 1').fetchone():
                raise AccountError('conflict', '账号数据库已有成员，拒绝重复初始化', 409)
            ident = uuid.uuid4().hex
            db.execute('INSERT INTO account_users VALUES (?,?,?,?,?,?,?)',
                       (ident, name, display_name, 'admin', 1, hashed, int(self.clock())))
            return user_packet(db.execute('SELECT * FROM account_users WHERE id=?', (ident,)).fetchone())

    @staticmethod
    def _fields(name, display, role):
        name = username(name)
        if display is None:
            display = name
        if (not isinstance(display, str) or not 1 <= len(display.strip()) <= 80
                or any(ord(c) < 32 or ord(c) == 127 for c in display) or role not in ('admin', 'member')):
            raise invalid()
        try:
            display.encode('utf-8')
        except UnicodeError:
            raise invalid() from None
        return name, display.strip()

    def _reserve_login(self, name, client):
        now = int(self.clock())
        blocked = False
        with self._db(write=True) as db:
            db.execute('DELETE FROM account_login_limits WHERE started_at<=?', (now - RATE_WINDOW,))
            for prefix, value, limit in [('client', str(client)[:256], 60), ('user', name, 8)]:
                bucket = hashlib.sha256((prefix + ':' + value).encode('utf-8', errors='replace')).digest()
                row = db.execute('SELECT attempts FROM account_login_limits WHERE bucket=?', (bucket,)).fetchone()
                if row and row['attempts'] >= limit:
                    blocked = True
                    break
                else:
                    db.execute('INSERT INTO account_login_limits VALUES (?,?,1) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1', (bucket, now))
        if blocked:
            raise AccountError('login_rate_limited', '登录尝试过多，请稍后再试', 429)

    def login(self, name, password, client):
        try:
            normalized = username(name)
        except AccountError:
            normalized = str(name)[:256].lower()
        self._reserve_login(normalized, client)
        try:
            raw = password_bytes(password)
        except AccountError:
            raw = b'invalid-password-dummy'
            valid_shape = False
        else:
            valid_shape = True
        with self._db() as db:
            user = db.execute('SELECT * FROM account_users WHERE username=?', (normalized,)).fetchone()
        stored = user['password_hash'] if user else self.dummy_hash
        matched = check_password(raw, stored)
        if not valid_shape or not user or not user['active'] or not matched:
            raise AccountError('invalid_credentials', '用户名或密码错误', 401)
        token = 'acct_' + secrets.token_urlsafe(48)
        expires = int(self.clock()) + SESSION_SECONDS
        with self._db(write=True) as db:
            latest = db.execute('SELECT * FROM account_users WHERE id=?', (user['id'],)).fetchone()
            if not latest['active'] or latest['password_hash'] != stored:
                raise AccountError('invalid_credentials', '用户名或密码错误', 401)
            db.execute('DELETE FROM account_sessions WHERE expires_at<=?', (int(self.clock()),))
            db.execute('INSERT INTO account_sessions VALUES (?,?,?)', (self._token_hash(token), user['id'], expires))
            db.execute('DELETE FROM account_login_limits WHERE bucket=?', (hashlib.sha256(('user:' + normalized).encode()).digest(),))
        return dict(token=token, expires_at=expires, user=user_packet(latest))

    @staticmethod
    def _token_hash(token):
        if not isinstance(token, str) or not SESSION.fullmatch(token):
            raise AccountError('unauthorized', '请重新登录', 401)
        return hashlib.sha256(token.encode('ascii')).digest()

    def _session(self, db, token, *, admin=False):
        row = db.execute('''SELECT u.* FROM account_sessions s JOIN account_users u ON u.id=s.user_id
            WHERE s.token_hash=? AND s.expires_at>? AND u.active=1''', (self._token_hash(token), int(self.clock()))).fetchone()
        if row is None:
            raise AccountError('unauthorized', '请重新登录', 401)
        if admin and row['role'] != 'admin':
            raise AccountError('forbidden', '此操作需要管理员权限', 403)
        return row

    def me(self, token):
        with self._db() as db:
            return user_packet(self._session(db, token))

    def logout(self, token):
        with self._db(write=True) as db:
            self._session(db, token)
            db.execute('DELETE FROM account_sessions WHERE token_hash=?', (self._token_hash(token),))
        return {'ok': True}

    def members(self, token):
        with self._db() as db:
            self._session(db, token, admin=True)
            return [user_packet(row) for row in db.execute('SELECT * FROM account_users ORDER BY created_at,id')]

    def create(self, token, body):
        with self._db() as db:
            self._session(db, token, admin=True)
        role = body.get('role', 'member')
        name, display = self._fields(body.get('username'), body.get('display_name'), role)
        hashed = password_hash(body.get('password'))
        ident = uuid.uuid4().hex
        with self._db(write=True) as db:
            self._session(db, token, admin=True)
            if db.execute('SELECT COUNT(*) FROM account_users').fetchone()[0] >= 100:
                raise AccountError('conflict', '成员数量已达到 100 人上限', 409)
            try:
                db.execute('INSERT INTO account_users VALUES (?,?,?,?,?,?,?)', (ident, name, display, role, 1, hashed, int(self.clock())))
            except sqlite3.IntegrityError:
                raise AccountError('conflict', '用户名已存在', 409) from None
            return user_packet(db.execute('SELECT * FROM account_users WHERE id=?', (ident,)).fetchone())

    def set_status(self, token, ident, active):
        if type(active) is not bool:
            raise invalid()
        with self._db(write=True) as db:
            actor = self._session(db, token, admin=True)
            target = self._target(db, ident)
            if not active:
                if actor['id'] == ident:
                    raise AccountError('conflict', '不能禁用当前登录的管理员', 409)
                if target['active'] and target['role'] == 'admin' and db.execute("SELECT COUNT(*) FROM account_users WHERE role='admin' AND active=1").fetchone()[0] <= 1:
                    raise AccountError('conflict', '必须保留至少一位可用管理员', 409)
                db.execute('DELETE FROM account_sessions WHERE user_id=?', (ident,))
            db.execute('UPDATE account_users SET active=? WHERE id=?', (int(active), ident))
            return user_packet(db.execute('SELECT * FROM account_users WHERE id=?', (ident,)).fetchone())

    def reset_password(self, token, ident, password):
        with self._db() as db:
            self._session(db, token, admin=True)
            self._target(db, ident)
        hashed = password_hash(password)
        with self._db(write=True) as db:
            self._session(db, token, admin=True)
            target = self._target(db, ident)
            db.execute('UPDATE account_users SET password_hash=? WHERE id=?', (hashed, ident))
            db.execute('DELETE FROM account_sessions WHERE user_id=?', (ident,))
            return user_packet(target)

    def change_password(self, token, current_password, new_password):
        with self._db() as db:
            actor = self._session(db, token)
        self._reserve_login('password:' + actor['id'], 'password:' + actor['id'])
        try:
            current = password_bytes(current_password)
        except AccountError:
            current = b'invalid-password-dummy'
            valid_shape = False
        else:
            valid_shape = True
        matched = check_password(current, actor['password_hash'])
        if not valid_shape or not matched:
            raise AccountError('invalid_current_password', '当前密码错误', 400)
        hashed = password_hash(new_password)
        with self._db(write=True) as db:
            latest = self._session(db, token)
            if latest['password_hash'] != actor['password_hash']:
                raise AccountError('unauthorized', '请重新登录', 401)
            db.execute('UPDATE account_users SET password_hash=? WHERE id=?', (hashed, actor['id']))
            db.execute('DELETE FROM account_sessions WHERE user_id=?', (actor['id'],))
        return {'changed': True}

    @staticmethod
    def _target(db, ident):
        if not isinstance(ident, str) or not re.fullmatch(r'[a-f0-9]{32}', ident):
            raise invalid()
        target = db.execute('SELECT * FROM account_users WHERE id=?', (ident,)).fetchone()
        if not target:
            raise AccountError('not_found', '成员不存在', 404)
        return target

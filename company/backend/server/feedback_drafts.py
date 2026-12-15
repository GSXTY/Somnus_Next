"""Profile-local feedback drafts. The native caller supplies verified scope/auth.

Nothing here authenticates accounts or contacts the business server. The caller
must compare the request's expected scope and retain its native generation guard.
"""
from contextlib import contextmanager
import hashlib
import json
import re
import sqlite3
import time

from server.feedback_storage_security import private_directory, safe_path


SCOPE_LIMIT = 30 * 1024 * 1024
JSON_LIMIT = 512 * 1024
IMAGE_LIMIT = 5 * 1024 * 1024
KEY = re.compile(r'[A-Za-z0-9:_-]{1,120}')
IMAGE_ID = re.compile(r'[A-Za-z0-9_-]{16,80}')
MIMES = ('image/png', 'image/jpeg', 'image/webp')


class DraftError(Exception):
    def __init__(self, code='draft_storage_failed', status=503):
        super().__init__(code)
        self.code, self.status = code, status


def checked(value, pattern):
    if not isinstance(value, str) or pattern.fullmatch(value) is None:
        raise DraftError('invalid_draft', 400)
    return value


class NativeFeedbackDrafts:
    def __init__(self, directory, scope, authorize, *, clock=None):
        self.scope = checked(scope, re.compile('[a-f0-9]{64}'))
        if not callable(authorize):
            raise DraftError('draft_scope_changed', 409)
        self.authorize = authorize
        self.clock = clock or time.time
        self.authorize()
        root = private_directory(directory)
        self.directory = private_directory(root / scope)
        self.database = safe_path(self.directory / 'drafts.sqlite3')
        with self._db(write=True) as db:
            db.execute('CREATE TABLE IF NOT EXISTS drafts (key TEXT PRIMARY KEY, data TEXT NOT NULL, byte_count INTEGER NOT NULL, updated_at INTEGER NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS images (draft_key TEXT NOT NULL, id TEXT NOT NULL, mime TEXT NOT NULL, byte_count INTEGER NOT NULL, sha256 TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(draft_key,id))')

    @contextmanager
    def _db(self, *, write=False):
        self.authorize()
        safe_path(self.database)
        db = None
        try:
            db = sqlite3.connect(self.database, timeout=10)
            db.row_factory = sqlite3.Row
            if write:
                db.execute('BEGIN IMMEDIATE')
            yield db
            self.authorize()
            if write:
                db.commit()
        except sqlite3.Error:
            if db is not None:
                db.rollback()
            raise DraftError() from None
        except BaseException:
            if db is not None:
                db.rollback()
            raise
        finally:
            if db is not None:
                db.close()

    @staticmethod
    def _total(db):
        return db.execute('SELECT COALESCE(SUM(byte_count),0) FROM drafts').fetchone()[0] + db.execute('SELECT COALESCE(SUM(byte_count),0) FROM images').fetchone()[0]

    @staticmethod
    def _record(row):
        if row is None:
            return None
        try:
            data = json.loads(row['data'])
            if not isinstance(data, dict):
                raise ValueError
        except (ValueError, TypeError, UnicodeError, RecursionError):
            raise DraftError('draft_corrupt', 503) from None
        return dict(schema=1, key=row['key'], updated_at=row['updated_at'], data=data)

    def read(self, key):
        key = checked(key, KEY)
        with self._db() as db:
            result = dict(record=self._record(db.execute('SELECT * FROM drafts WHERE key=?', (key,)).fetchone()))
        return result

    def save(self, key, data, image_ids=None):
        key = checked(key, KEY)
        if not isinstance(data, dict) or not isinstance(image_ids, list) or len(image_ids) > 10:
            raise DraftError('invalid_draft', 400)
        refs = [checked(ident, IMAGE_ID) for ident in image_ids]
        if len(set(refs)) != len(refs):
            raise DraftError('invalid_draft', 400)
        try:
            encoded = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
            size = len(encoded.encode('utf-8'))
        except (ValueError, TypeError, UnicodeError, RecursionError):
            raise DraftError('invalid_draft', 400) from None
        if size > JSON_LIMIT:
            raise DraftError('draft_too_large', 413)
        with self._db(write=True) as db:
            stored = {row[0]: row[1] for row in db.execute('SELECT id,byte_count FROM images WHERE draft_key=?', (key,))}
            if any(ref not in stored for ref in refs):
                raise DraftError('draft_image_missing', 409)
            old = db.execute('SELECT byte_count FROM drafts WHERE key=?', (key,)).fetchone()
            if old is None and db.execute('SELECT COUNT(*) FROM drafts').fetchone()[0] >= 100:
                raise DraftError('draft_capacity_reached', 413)
            obsolete = sum(count for ident, count in stored.items() if ident not in refs)
            if self._total(db) - (old[0] if old else 0) - obsolete + size > SCOPE_LIMIT:
                raise DraftError('draft_capacity_reached', 413)
            for ident in stored.keys() - set(refs):
                db.execute('DELETE FROM images WHERE draft_key=? AND id=?', (key, ident))
            updated = int(self.clock() * 1000)
            db.execute('INSERT INTO drafts VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data,byte_count=excluded.byte_count,updated_at=excluded.updated_at', (key, encoded, size, updated))
            result = dict(record=dict(schema=1, key=key, updated_at=updated, data=json.loads(encoded)))
        return result

    def delete(self, key):
        key = checked(key, KEY)
        with self._db(write=True) as db:
            db.execute('DELETE FROM images WHERE draft_key=?', (key,))
            db.execute('DELETE FROM drafts WHERE key=?', (key,))
        return dict(deleted=True)

    def put_image(self, key, image_id, data, mime):
        key, image_id = checked(key, KEY), checked(image_id, IMAGE_ID)
        if not isinstance(data, bytes) or not data or len(data) > IMAGE_LIMIT:
            raise DraftError('draft_too_large', 413)
        if mime not in MIMES:
            raise DraftError('invalid_draft_image', 415)
        self.authorize()
        from data_gateway.feedback_images import validate_image
        try:
            validate_image(data, mime)
        except Exception:
            raise DraftError('invalid_draft_image', 400) from None
        digest = hashlib.sha256(data).hexdigest()
        with self._db(write=True) as db:
            existing = db.execute('SELECT sha256,mime,byte_count FROM images WHERE draft_key=? AND id=?', (key, image_id)).fetchone()
            if existing:
                if existing['sha256'] != digest or existing['mime'] != mime:
                    raise DraftError('draft_image_conflict', 409)
            else:
                # Ten live screenshots plus a bounded replacement staging set.
                if db.execute('SELECT COUNT(*) FROM images WHERE draft_key=?', (key,)).fetchone()[0] >= 20:
                    raise DraftError('draft_capacity_reached', 413)
                if self._total(db) + len(data) > SCOPE_LIMIT:
                    raise DraftError('draft_capacity_reached', 413)
                db.execute('INSERT INTO images VALUES (?,?,?,?,?,?)', (key, image_id, mime, len(data), digest, data))
        return dict(id=image_id, mime=mime, bytes=len(data))

    def image(self, key, image_id):
        key, image_id = checked(key, KEY), checked(image_id, IMAGE_ID)
        with self._db() as db:
            row = db.execute('SELECT mime,payload,sha256 FROM images WHERE draft_key=? AND id=?', (key, image_id)).fetchone()
            if row is None:
                raise DraftError('draft_image_missing', 404)
            data = bytes(row['payload'])
            if hashlib.sha256(data).hexdigest() != row['sha256']:
                raise DraftError('draft_image_corrupt', 503)
            result = dict(data=data, mime=row['mime'])
        return result

"""Explicitly budgeted, independent append-only Chinese display translations."""
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import sqlite3
import time
import uuid

from .store import PipelineError, canonical, safe_path

POLICY = 'app-display-zh-1'
TABLES = {'translation_jobs', 'translation_results', 'translation_meta', 'translation_audit'}


def database_path(pipeline_database):
    path = Path(pipeline_database)
    if not path.is_absolute():
        raise PipelineError('absolute_server_path_required', 503)
    return safe_path(path.with_name(path.stem + '.display-zh.sqlite3'))


def text_hash(title, summary):
    return hashlib.sha256(canonical([title, summary]).encode()).hexdigest()


def has_han(text):
    return any(0x3400 <= ord(char) <= 0x9FFF or 0x20000 <= ord(char) <= 0x323AF for char in text)


def needs_chinese(text):
    """Conservative display rule, not a linguistic assertion about Han-only Japanese."""
    if not isinstance(text, str) or not text.strip() or not any(char.isalpha() for char in text):
        return False
    # Preserve Chinese mixed with ASCII product tokens; other scripts remain candidates.
    other_script = any(char.isalpha() and not ('A' <= char <= 'Z' or 'a' <= char <= 'z')
                       and not (0x3400 <= ord(char) <= 0x9FFF or 0x20000 <= ord(char) <= 0x323AF)
                       for char in text)
    return other_script or not has_han(text)


def eligible(row):
    if row['state'] != 'ready' or row['review_json'] or not row['result_id'] or not row['effective_json']:
        return None
    result = json.loads(row['effective_json'])
    title, summary = result.get('title'), result.get('summary')
    if any(not isinstance(value, str) or not value.strip() or len(value) > limit
           for value, limit in [(title, 120), (summary, 1200)]):
        return None
    fields = [field for field, value in [('title', title), ('summary', summary)] if needs_chinese(value)]
    if not fields:
        return None
    return dict(origin_result_id=row['result_id'], source_id=row['source_id'], source_hash=row['current_hash'],
                input_hash=text_hash(title, summary), title=title, summary=summary, translate_fields=fields)


def validate_result(result, job):
    if not isinstance(result, dict) or set(result) != {'id', 'title', 'summary'} or result['id'] != job['id']:
        raise PipelineError('translation_response_invalid', 502)
    original = json.loads(job['input_json'])
    for field, limit in [('title', 120), ('summary', 1200)]:
        value = result[field]
        if not isinstance(value, str) or not value.strip() or len(value) > limit:
            raise PipelineError('translation_response_invalid', 502)
        if any(ord(char) < 32 and char not in '\n\t\r' for char in value):
            raise PipelineError('translation_response_invalid', 502)
        if field in original['translate_fields']:
            if needs_chinese(value) or not has_han(value):
                raise PipelineError('translation_not_chinese', 502)
        elif value != original[field]:
            raise PipelineError('translation_changed_chinese', 502)
    return dict(title=result['title'], summary=result['summary'])


def check_schema(db):
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
    if db.execute('PRAGMA user_version').fetchone()[0] != 1 or tables != TABLES:
        raise PipelineError('invalid_translation_database', 503)


def project(item, pipeline_database):
    """No create, migration, enqueue or provider access on a read path."""
    analysis = item['analysis']
    if analysis['state'] != 'ready' or analysis['method'] == 'human_review' or not analysis['result_id']:
        return item
    path = database_path(pipeline_database)
    if not path.exists():
        return item
    from contextlib import closing
    try:
        with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            check_schema(db)
            row = db.execute('''SELECT r.*,j.input_json FROM translation_results r
                JOIN translation_jobs j ON j.id=r.job_id WHERE j.policy_id=?
                AND j.origin_result_id=? AND j.source_hash=? AND j.input_hash=?
                ORDER BY r.generated_at DESC,r.id DESC LIMIT 1''',
                (POLICY, analysis['result_id'], item['source']['source_hash'],
                 text_hash(analysis['title'], analysis['summary']))).fetchone()
            if row:
                output = json.loads(row['result_json'])
                # Validate retained output again before publication, using the exact bound input.
                job = dict(id=row['job_id'], input_json=row['input_json'])
                output = validate_result(dict(output, id=job['id']), job)
                analysis.update(output)
                analysis['display_translation'] = dict(version=1, target_language='zh', policy_id=POLICY,
                    state='ready', origin_result_id=analysis['result_id'], generated_at=row['generated_at'])
    except (sqlite3.Error, ValueError, TypeError, KeyError):
        # An unavailable or incompatible optional sidecar never makes originals disappear.
        pass
    return item


class TranslationStore:
    def __init__(self, pipeline_database, *, clock=time.time):
        self.database = database_path(pipeline_database)
        self.clock = clock
        self.database.parent.mkdir(parents=True, exist_ok=True)
        with self.db(write=True, initializing=True) as db:
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
            version = db.execute('PRAGMA user_version').fetchone()[0]
            if version == 0 and not tables:
                statements = '''
CREATE TABLE translation_jobs(id TEXT PRIMARY KEY,policy_id TEXT NOT NULL,origin_result_id TEXT NOT NULL,source_id TEXT NOT NULL,source_hash TEXT NOT NULL,input_hash TEXT NOT NULL,input_json TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,provider_started INTEGER NOT NULL DEFAULT 0,lease_id TEXT,lease_until INTEGER,error_code TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(policy_id,origin_result_id,source_hash,input_hash));
CREATE TABLE translation_results(id TEXT PRIMARY KEY,job_id TEXT NOT NULL,result_json TEXT NOT NULL,profile_json TEXT NOT NULL,generated_at INTEGER NOT NULL);
CREATE TABLE translation_meta(key TEXT PRIMARY KEY,value_json TEXT NOT NULL);
CREATE TABLE translation_audit(id INTEGER PRIMARY KEY,action TEXT NOT NULL,job_id TEXT,details_json TEXT NOT NULL,created_at INTEGER NOT NULL);
PRAGMA user_version=1;
'''
                for statement in statements.split(';'):
                    if statement.strip():
                        db.execute(statement)
                self.set_meta(db, 'budget', dict(approved_total=0, attempts_total=0))
            else:
                check_schema(db)
        if __import__('os').name != 'nt':
            self.database.chmod(0o600)

    @contextmanager
    def db(self, *, write=False, initializing=False):
        db = sqlite3.connect(self.database, timeout=15, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute('PRAGMA busy_timeout=15000')
            db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
            if not initializing:
                check_schema(db)
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    @staticmethod
    def meta(db, key, default=None):
        row = db.execute('SELECT value_json FROM translation_meta WHERE key=?', (key,)).fetchone()
        return json.loads(row[0]) if row else default

    @staticmethod
    def set_meta(db, key, value):
        db.execute('INSERT INTO translation_meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json', (key, canonical(value)))

    def audit(self, db, action, job_id=None, details=None):
        db.execute('INSERT INTO translation_audit(action,job_id,details_json,created_at) VALUES (?,?,?,?)',
                   (action, job_id, canonical(details or {}), int(self.clock())))

    def enqueue(self, candidates, budget, *, limit=20):
        if type(budget) is not int or not 1 <= budget <= 100:
            raise PipelineError('invalid_translation_budget')
        now = int(self.clock())
        with self.db(write=True) as db:
            saved = self.meta(db, 'budget', {})
            if budget < saved.get('approved_total', 0) or budget < saved.get('attempts_total', 0):
                raise PipelineError('translation_budget_cannot_shrink')
            # This is an absolute lifetime ceiling, never an increment on each invocation.
            saved['approved_total'] = budget
            self.set_meta(db, 'budget', saved)
            created = 0
            for candidate in candidates:
                if created >= limit:
                    break
                input_value = {key: candidate[key] for key in ('title', 'summary', 'translate_fields')}
                ident = uuid.uuid4().hex
                inserted = db.execute('''INSERT OR IGNORE INTO translation_jobs
                    (id,policy_id,origin_result_id,source_id,source_hash,input_hash,input_json,state,created_at,updated_at)
                    VALUES (?,?,?,?,?,?,?,'queued',?,?)''',
                    (ident, POLICY, candidate['origin_result_id'], candidate['source_id'],
                     candidate['source_hash'], candidate['input_hash'], canonical(input_value), now, now)).rowcount
                created += inserted
                if inserted:
                    # Metadata-only analysis reuse must not buy the same translation again.
                    previous = db.execute('''SELECT r.* FROM translation_results r JOIN translation_jobs j
                        ON j.id=r.job_id WHERE j.policy_id=? AND j.source_id=? AND j.input_hash=?
                        ORDER BY r.generated_at DESC,r.id DESC LIMIT 1''',
                        (POLICY, candidate['source_id'], candidate['input_hash'])).fetchone()
                    if previous:
                        output = json.loads(previous['result_json'])
                        validate_result(dict(output, id=ident), dict(id=ident, input_json=canonical(input_value)))
                        db.execute('INSERT INTO translation_results VALUES (?,?,?,?,?)',
                                   (uuid.uuid4().hex, ident, canonical(output), previous['profile_json'], now))
                        db.execute("UPDATE translation_jobs SET state='ready' WHERE id=?", (ident,))
                        self.audit(db, 'reused', ident)
            self.audit(db, 'enqueue', details=dict(created=created, approved_total=budget))
        return dict(enqueued=created, approved_total=budget)

    def claim(self):
        now = int(self.clock())
        with self.db(write=True) as db:
            db.execute('''UPDATE translation_jobs SET state=CASE WHEN provider_started=1 THEN 'needs_review' ELSE 'queued' END,
                error_code=CASE WHEN provider_started=1 THEN 'provider_outcome_unknown' ELSE 'lease_expired_before_call' END,
                lease_id=NULL,lease_until=NULL,updated_at=? WHERE state='processing' AND lease_until<?''', (now, now))
            row = db.execute("SELECT * FROM translation_jobs WHERE state='queued' AND attempts=0 ORDER BY created_at,id LIMIT 1").fetchone()
            if row is None:
                return None
            token = uuid.uuid4().hex
            db.execute("UPDATE translation_jobs SET state='processing',lease_id=?,lease_until=?,updated_at=? WHERE id=?", (token, now + 300, now, row['id']))
            return dict(row, lease_id=token)

    def provider_started(self, job):
        with self.db(write=True) as db:
            budget = self.meta(db, 'budget', {})
            if budget.get('attempts_total', 0) >= budget.get('approved_total', 0):
                db.execute("UPDATE translation_jobs SET state='queued',lease_id=NULL,lease_until=NULL WHERE id=? AND lease_id=? AND provider_started=0", (job['id'], job['lease_id']))
                return False
            changed = db.execute("UPDATE translation_jobs SET provider_started=1,attempts=attempts+1,updated_at=? WHERE id=? AND lease_id=? AND state='processing' AND attempts=0 AND provider_started=0",
                                 (int(self.clock()), job['id'], job['lease_id'])).rowcount
            if changed != 1:
                raise PipelineError('translation_claim_lost', 409)
            budget['attempts_total'] = budget.get('attempts_total', 0) + 1
            self.set_meta(db, 'budget', budget)
            self.audit(db, 'provider_started', job['id'])
            return True

    def finish(self, job, *, result=None, profile=None, error=None, ambiguous=False, stale=False):
        now = int(self.clock())
        with self.db(write=True) as db:
            current = db.execute("SELECT * FROM translation_jobs WHERE id=? AND lease_id=? AND state='processing'", (job['id'], job['lease_id'])).fetchone()
            if current is None:
                raise PipelineError('translation_claim_lost', 409)
            if result is not None:
                value = validate_result(result, job)
                # Retain a paid result even if source/review changed while the request was in flight.
                db.execute('INSERT INTO translation_results VALUES (?,?,?,?,?)',
                           (uuid.uuid4().hex, job['id'], canonical(value), canonical(profile or {}), now))
            state = 'stale' if stale else 'ready' if result is not None else 'needs_review' if ambiguous else 'failed'
            db.execute('UPDATE translation_jobs SET state=?,error_code=?,lease_id=NULL,lease_until=NULL,updated_at=? WHERE id=?', (state, error, now, job['id']))
            self.audit(db, 'finish', job['id'], dict(state=state, error_code=error))

    def status(self):
        with self.db() as db:
            budget = self.meta(db, 'budget', {})
            counts = dict(db.execute('SELECT state,COUNT(*) FROM translation_jobs GROUP BY state'))
        return dict(policy_id=POLICY, budget=budget, counts=counts)

"""Dedicated SQLite source revisions, durable jobs, analysis and human reviews."""
from contextlib import contextmanager
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import time
import uuid

SCOPE_FROM='2026-11-01'
TAXONOMY='1'
PROMPT='app-feedback-1'
MODULES=('app','device','connectivity','data','other','unknown')
TYPES=('bug','usage','feature','other','unknown')
STATES=('queued','processing','ready','failed','needs_review','stale')
FIELDS=('id','pid','userid','information','img_names','content','type','app_type','update_time','create_time')
SYSTEM_ACTOR='system:app-feedback-worker'

class PipelineError(ValueError):
    def __init__(self,code,status=400):self.code,self.status=code,status;super().__init__(code)

def canonical(value):return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'))
def digest(value):return hashlib.sha256(canonical(value).encode()).hexdigest()
def safe_path(path):
    path=Path(path).expanduser().absolute()
    for part in (path,*path.parents):
        if part.exists() and (part.is_symlink() or getattr(part.lstat(),'st_file_attributes',0)&0x400):raise PipelineError('linked_storage',503)
    return path

def validate_source(row):
    if not isinstance(row,dict) or set(row)!=set(FIELDS):raise PipelineError('invalid_source_schema',503)
    if row.get('id') is None:raise PipelineError('invalid_source_record',503)
    value={}
    for key in FIELDS:
        item=row[key]
        if key in ('id','userid','pid','type','app_type'):
            if item is not None:
                if type(item) is int:
                    if abs(item)>9007199254740991:raise PipelineError('unsafe_numeric_id',503)
                    item=str(item)
                if not isinstance(item,str) or not re.fullmatch(r'-?\d{1,19}',item):raise PipelineError('invalid_source_record',503)
                if key=='id' and (int(item)<=0 or int(item)>9223372036854775807):raise PipelineError('invalid_source_record',503)
        elif item is not None and (not isinstance(item,str) or len(item.encode())>262144):raise PipelineError('source_record_too_large',503)
        value[key]=item
    try:
        created=datetime.fromisoformat(value['create_time'])
        if created.strftime('%Y-%m-%d')<SCOPE_FROM or created.year>2100:raise ValueError()
    except (ValueError,TypeError):raise PipelineError('invalid_source_date',503) from None
    return value

class PipelineStore:
    def __init__(self,database,*,clock=time.time):
        self.database=safe_path(database);self.clock=clock
        self.database.parent.mkdir(parents=True,exist_ok=True)
        with self.db(write=True) as db:
            version=db.execute('PRAGMA user_version').fetchone()[0]
            tables={row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
            expected={'pipeline_sources','pipeline_source_revisions','pipeline_jobs','pipeline_results','pipeline_reviews','pipeline_meta','pipeline_audit'}
            if version not in (0,1) or version==0 and tables or version==1 and tables!=expected:raise PipelineError('invalid_pipeline_database',503)
            schema='''
CREATE TABLE IF NOT EXISTS pipeline_sources(id TEXT PRIMARY KEY,source_id TEXT NOT NULL UNIQUE,current_hash TEXT NOT NULL,feedback_date TEXT NOT NULL,first_seen INTEGER NOT NULL,last_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pipeline_source_revisions(source_id TEXT NOT NULL,source_hash TEXT NOT NULL,raw_json TEXT NOT NULL,observed_at INTEGER NOT NULL,PRIMARY KEY(source_id,source_hash));
CREATE TABLE IF NOT EXISTS pipeline_jobs(id TEXT PRIMARY KEY,source_id TEXT NOT NULL,source_hash TEXT NOT NULL,taxonomy_version TEXT NOT NULL,prompt_version TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 1,lease_id TEXT,lease_until INTEGER,provider_started INTEGER NOT NULL DEFAULT 0,error_code TEXT,not_before INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(source_id,source_hash,taxonomy_version,prompt_version));
CREATE INDEX IF NOT EXISTS pipeline_job_queue ON pipeline_jobs(state,not_before,created_at);
CREATE TABLE IF NOT EXISTS pipeline_results(id TEXT PRIMARY KEY,job_id TEXT NOT NULL,source_id TEXT NOT NULL,source_hash TEXT NOT NULL,taxonomy_version TEXT NOT NULL,prompt_version TEXT NOT NULL,result_json TEXT NOT NULL,profile_json TEXT NOT NULL,generated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS pipeline_result_source ON pipeline_results(source_id,source_hash,generated_at);
CREATE TABLE IF NOT EXISTS pipeline_reviews(id TEXT PRIMARY KEY,source_id TEXT NOT NULL,source_hash TEXT NOT NULL,version INTEGER NOT NULL,review_json TEXT NOT NULL,actor_id TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(source_id,source_hash,version));
CREATE TABLE IF NOT EXISTS pipeline_meta(key TEXT PRIMARY KEY,value_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pipeline_audit(id INTEGER PRIMARY KEY,actor_id TEXT NOT NULL,action TEXT NOT NULL,target_id TEXT NOT NULL,details_json TEXT NOT NULL,created_at INTEGER NOT NULL);
PRAGMA user_version=1;
'''
            for statement in schema.split(';'):
                if statement.strip():db.execute(statement)
        if __import__('os').name!='nt':self.database.chmod(0o600)

    @contextmanager
    def db(self,*,write=False):
        db=sqlite3.connect(self.database,timeout=15,isolation_level=None,uri=True);db.row_factory=sqlite3.Row
        try:
            db.execute('PRAGMA busy_timeout=15000');db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
            yield db;db.commit()
        except BaseException:db.rollback();raise
        finally:db.close()

    @staticmethod
    def meta(db,key,default=None):
        row=db.execute('SELECT value_json FROM pipeline_meta WHERE key=?',(key,)).fetchone()
        return json.loads(row[0]) if row else default

    @staticmethod
    def set_meta(db,key,value):db.execute('INSERT INTO pipeline_meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json',(key,canonical(value)))

    def ingest(self,db,raw):
        raw=validate_source(raw);source_id=raw['id'];source_hash=digest(raw);now=int(self.clock())
        ident=uuid.uuid5(uuid.NAMESPACE_URL,'somnus:user_feedback:'+source_id).hex
        previous=db.execute('SELECT current_hash FROM pipeline_sources WHERE source_id=?',(source_id,)).fetchone()
        encoded=canonical(raw)
        db.execute('INSERT OR IGNORE INTO pipeline_source_revisions VALUES (?,?,?,?)',(source_id,source_hash,encoded,now))
        db.execute('INSERT INTO pipeline_sources VALUES (?,?,?,?,?,?) ON CONFLICT(source_id) DO UPDATE SET current_hash=excluded.current_hash,feedback_date=excluded.feedback_date,last_seen=excluded.last_seen',(ident,source_id,source_hash,raw['create_time'][:10],now,now))
        if previous and previous['current_hash']!=source_hash:
            db.execute("UPDATE pipeline_jobs SET state='stale',version=version+1,updated_at=? WHERE source_id=? AND source_hash<>? AND state IN ('queued','failed')",(now,source_id,source_hash))
        db.execute('INSERT OR IGNORE INTO pipeline_jobs(id,source_id,source_hash,taxonomy_version,prompt_version,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',(uuid.uuid4().hex,source_id,source_hash,TAXONOMY,PROMPT,'queued',now,now))
        job=db.execute('SELECT * FROM pipeline_jobs WHERE source_id=? AND source_hash=? AND taxonomy_version=? AND prompt_version=?',(source_id,source_hash,TAXONOMY,PROMPT)).fetchone()
        if job['state']=='queued' and job['attempts']==0:
            reusable=db.execute("SELECT a.* FROM pipeline_results a JOIN pipeline_source_revisions r ON r.source_id=a.source_id AND r.source_hash=a.source_hash WHERE a.source_id=? AND a.taxonomy_version=? AND a.prompt_version=? AND COALESCE(json_extract(r.raw_json,'$.content'),'')=? ORDER BY a.generated_at DESC LIMIT 1",(source_id,TAXONOMY,PROMPT,raw.get('content') or '')).fetchone()
            if reusable:
                result=json.loads(reusable['result_json']);result.update(id=job['id'],_method='reused',origin_result_id=reusable['id'])
                db.execute('INSERT INTO pipeline_results VALUES (?,?,?,?,?,?,?,?,?)',(uuid.uuid4().hex,job['id'],source_id,source_hash,TAXONOMY,PROMPT,canonical(result),reusable['profile_json'],now))
                db.execute("UPDATE pipeline_jobs SET state='ready',version=version+1,updated_at=? WHERE id=?",(now,job['id']))
            elif previous and previous['current_hash']!=source_hash:
                old_raw=db.execute('SELECT raw_json FROM pipeline_source_revisions WHERE source_id=? AND source_hash=?',(source_id,previous['current_hash'])).fetchone()
                old_job=db.execute('SELECT * FROM pipeline_jobs WHERE source_id=? AND source_hash=? AND taxonomy_version=? AND prompt_version=?',(source_id,previous['current_hash'],TAXONOMY,PROMPT)).fetchone()
                if old_raw and old_job and (json.loads(old_raw['raw_json']).get('content') or '')==(raw.get('content') or '') and old_job['attempts']:
                    state='needs_review' if old_job['state']=='processing' else old_job['state']
                    if state=='stale':state='failed'
                    db.execute('UPDATE pipeline_jobs SET state=?,attempts=?,error_code=?,not_before=?,version=version+1 WHERE id=?',(state,old_job['attempts'],old_job['error_code'],old_job['not_before'],job['id']))
        return 'unchanged' if previous and previous['current_hash']==source_hash else 'updated' if previous else 'created'

    def recover(self,db):
        now=int(self.clock())
        db.execute("UPDATE pipeline_jobs SET state=CASE WHEN provider_started=1 THEN 'needs_review' ELSE 'queued' END,error_code=CASE WHEN provider_started=1 THEN 'provider_outcome_unknown' ELSE 'lease_expired_before_call' END,lease_id=NULL,lease_until=NULL,version=version+1,updated_at=? WHERE state='processing' AND lease_until<?",(now,now))

    def claim(self,limit=5,*,only_job_id=None):
        if type(limit) is not int or not 1<=limit<=5:raise PipelineError('invalid_limit')
        now=int(self.clock());lease=uuid.uuid4().hex
        with self.db(write=True) as db:
            self.recover(db)
            only='' if only_job_id is None else ' AND j.id=?'
            values=(now,limit) if only_job_id is None else (now,only_job_id,limit)
            rows=db.execute("SELECT j.*,r.raw_json FROM pipeline_jobs j JOIN pipeline_sources s ON s.source_id=j.source_id AND s.current_hash=j.source_hash JOIN pipeline_source_revisions r ON r.source_id=j.source_id AND r.source_hash=j.source_hash WHERE j.state='queued' AND j.not_before<=? AND j.attempts<2 AND NOT EXISTS(SELECT 1 FROM pipeline_reviews v WHERE v.source_id=j.source_id AND v.source_hash=j.source_hash)"+only+" ORDER BY j.created_at,j.id LIMIT ?",values).fetchall()
            for row in rows:db.execute("UPDATE pipeline_jobs SET state='processing',lease_id=?,lease_until=?,provider_started=0,version=version+1,updated_at=? WHERE id=?",(lease,now+300,now,row['id']))
            return [dict(row,lease_id=lease) for row in rows]

    def mark_provider_started(self,jobs):
        now=int(self.clock());started=[]
        with self.db(write=True) as db:
            for job in jobs:
                eligible = db.execute("""SELECT 1 FROM pipeline_sources s
                    WHERE s.source_id=? AND s.current_hash=? AND NOT EXISTS (
                        SELECT 1 FROM pipeline_reviews v WHERE v.source_id=s.source_id AND v.source_hash=s.current_hash)""",
                    (job['source_id'],job['source_hash'])).fetchone()
                if not eligible:
                    db.execute("""UPDATE pipeline_jobs SET state='stale',error_code='source_or_review_changed',
                        lease_id=NULL,lease_until=NULL,version=version+1,updated_at=?
                        WHERE id=? AND lease_id=? AND state='processing' AND provider_started=0""",
                        (now,job['id'],job['lease_id']))
                    continue
                changed=db.execute("UPDATE pipeline_jobs SET provider_started=1,attempts=attempts+1,version=version+1,updated_at=? WHERE id=? AND lease_id=? AND state='processing' AND provider_started=0 AND attempts<2",(now,job['id'],job['lease_id'])).rowcount
                if changed!=1:raise PipelineError('job_claim_lost',409)
                started.append(job)
        return started

    def finish(self,jobs,results,profile,error=None,*,ambiguous=False):
        now=int(self.clock());by_id={item['id']:item for item in results}
        with self.db(write=True) as db:
            for job in jobs:
                current=db.execute('SELECT * FROM pipeline_jobs WHERE id=?',(job['id'],)).fetchone()
                if current is None or current['state']!='processing' or current['lease_id']!=job['lease_id']:continue
                source=db.execute('SELECT current_hash FROM pipeline_sources WHERE source_id=?',(job['source_id'],)).fetchone()
                reviewed=db.execute('SELECT 1 FROM pipeline_reviews WHERE source_id=? AND source_hash=?',(job['source_id'],job['source_hash'])).fetchone()
                result=by_id.get(job['id']);state='ready' if result else 'needs_review' if ambiguous else 'failed';code=None if result else error or 'invalid_ai_response'
                retry_at=0
                if not result and error=='rate_limited' and current['attempts']<2:
                    state='queued';retry_at=now+300
                if source is None or source['current_hash']!=job['source_hash'] or reviewed:state='stale';code='source_or_review_changed'
                if result:
                    db.execute('INSERT INTO pipeline_results VALUES (?,?,?,?,?,?,?,?,?)',(uuid.uuid4().hex,job['id'],job['source_id'],job['source_hash'],TAXONOMY,PROMPT,canonical(result),canonical(profile),now))
                db.execute('UPDATE pipeline_jobs SET state=?,error_code=?,not_before=?,lease_id=NULL,lease_until=NULL,version=version+1,updated_at=? WHERE id=?',(state,code,retry_at,now,job['id']))

    def recover_legacy_parser_failures(self,db,parser_version):
        """After a validated new-parser probe only: one audited bounded recovery."""
        now=int(self.clock());count=0
        rows=db.execute("SELECT j.* FROM pipeline_jobs j JOIN pipeline_sources s ON s.source_id=j.source_id AND s.current_hash=j.source_hash WHERE j.state='failed' AND j.error_code='invalid_ai_response' AND j.attempts<2 AND NOT EXISTS(SELECT 1 FROM pipeline_reviews v WHERE v.source_id=j.source_id AND v.source_hash=j.source_hash) AND NOT EXISTS(SELECT 1 FROM pipeline_audit a WHERE a.action='parser_recovery' AND a.target_id=j.id AND json_extract(a.details_json,'$.parser_version')=?)",(parser_version,)).fetchall()
        for row in rows:
            db.execute("UPDATE pipeline_jobs SET state='queued',error_code=NULL,not_before=?,provider_started=0,version=version+1,updated_at=? WHERE id=?",(now+60,now,row['id']))
            db.execute('INSERT INTO pipeline_audit(actor_id,action,target_id,details_json,created_at) VALUES (?,?,?,?,?)',(SYSTEM_ACTOR,'parser_recovery',row['id'],canonical({'parser_version':parser_version,'source_hash':row['source_hash'],'attempts_retained':row['attempts']}),now))
            count+=1
        return count

    @staticmethod
    def validation_paused(policy):
        from .classification import VALIDATION_ERRORS
        return bool(policy.get('halted') and policy.get('error_code') in VALIDATION_ERRORS | {'provider_outcome_unknown','rate_limited'})

    def retry(self,ident,actor,body):
        if not isinstance(body,dict) or set(body)!={'expected_job_version','expected_source_hash','acknowledge_possible_charge'} or body['acknowledge_possible_charge'] is not True:raise PipelineError('explicit_retry_required')
        with self.db(write=True) as db:
            row=db.execute('SELECT j.* FROM pipeline_jobs j JOIN pipeline_sources s ON s.source_id=j.source_id AND s.current_hash=j.source_hash WHERE s.id=? AND j.taxonomy_version=? AND j.prompt_version=?',(ident,TAXONOMY,PROMPT)).fetchone()
            if row is None:raise PipelineError('not_found',404)
            if body['expected_source_hash']!=row['source_hash'] or type(body['expected_job_version']) is not int or body['expected_job_version']!=row['version']:raise PipelineError('version_conflict',409)
            policy = self.meta(db,'validation_policy',{})
            paused = self.validation_paused(policy)
            fresh_probe = paused and row['state']=='queued' and row['attempts']==0
            if not fresh_probe and (row['state'] not in ('failed','needs_review') or row['attempts']>=2):raise PipelineError('retry_not_allowed',409)
            if db.execute('SELECT 1 FROM pipeline_reviews WHERE source_id=? AND source_hash=?',(row['source_id'],row['source_hash'])).fetchone():raise PipelineError('human_review_protected',409)
            now=int(self.clock());db.execute("UPDATE pipeline_jobs SET state='queued',error_code=NULL,not_before=0,provider_started=0,version=version+1,updated_at=? WHERE id=?",(now,row['id']))
            # After a protocol/ambiguous probe halt, the admin-approved item is
            # the sole probe. The worker still checks its profile and call budget.
            if paused:
                policy.update(halted=False, validated=False, probe_job_id=row['id'], explicit_probe=True)
                self.set_meta(db,'validation_policy',policy)
            db.execute('INSERT INTO pipeline_audit(actor_id,action,target_id,details_json,created_at) VALUES (?,?,?,?,?)',(actor,'retry',row['id'],canonical({'prior_state':row['state'],'attempts':row['attempts']}),now))
        return {'queued':True}

    def review(self,ident,actor,body):
        required={'expected_review_version','expected_source_hash','module','problem_type','title','summary'}
        if not isinstance(body,dict) or set(body)!=required or body['module'] not in MODULES or body['problem_type'] not in TYPES:raise PipelineError('invalid_review')
        for key,limit in [('title',120),('summary',1200)]:
            if not isinstance(body[key],str) or not 1<=len(body[key])<=limit:raise PipelineError('invalid_review')
        with self.db(write=True) as db:
            source=db.execute('SELECT * FROM pipeline_sources WHERE id=?',(ident,)).fetchone()
            if source is None:raise PipelineError('not_found',404)
            previous=db.execute('SELECT MAX(version) FROM pipeline_reviews WHERE source_id=? AND source_hash=?',(source['source_id'],source['current_hash'])).fetchone()[0] or 0
            if body['expected_source_hash']!=source['current_hash'] or type(body['expected_review_version']) is not int or body['expected_review_version']!=previous:raise PipelineError('version_conflict',409)
            value={key:body[key] for key in ('module','problem_type','title','summary')};now=int(self.clock())
            db.execute('INSERT INTO pipeline_reviews VALUES (?,?,?,?,?,?,?)',(uuid.uuid4().hex,source['source_id'],source['current_hash'],previous+1,canonical(value),actor,now))
            db.execute('INSERT INTO pipeline_audit(actor_id,action,target_id,details_json,created_at) VALUES (?,?,?,?,?)',(actor,'review',ident,canonical({'version':previous+1}),now))
        return {'review_version':previous+1}

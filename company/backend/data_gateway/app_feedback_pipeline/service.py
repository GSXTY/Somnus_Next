"""Server worker and side-effect-free views over the durable pipeline store."""
import json
import os
from pathlib import Path
import re
import time
import uuid
from datetime import date,datetime,timedelta
from zoneinfo import ZoneInfo
from contextlib import contextmanager
from . import handling as human
from .presentation import item_presentation,mark_page_duplicates
from .translation_store import project as project_translation
from .store import MODULES,TYPES,STATES,SCOPE_FROM,TAXONOMY,PROMPT,PipelineError,canonical,digest
from .sync import sync
from .classification import PARSER_VERSION,VALIDATION_ERRORS,public_diagnostics

SCOPE={'from':SCOPE_FROM,'timezone':'Asia/Shanghai'}

CURRENT_SQL='''WITH current AS (
SELECT s.id,s.source_id,s.current_hash,s.feedback_date,r.raw_json,
j.id AS job_id,j.version AS job_version,j.attempts,j.error_code,
a.id AS result_id,a.generated_at,a.result_json,a.profile_json,
v.version AS review_version,v.created_at AS reviewed_at,v.review_json,
CASE WHEN v.id IS NOT NULL THEN 'ready' WHEN j.state='ready' AND a.id IS NULL THEN 'failed' ELSE COALESCE(j.state,'queued') END AS state,
COALESCE(v.review_json,a.result_json) AS effective_json,
CASE WHEN v.id IS NOT NULL OR a.id IS NOT NULL THEN COALESCE(json_extract(COALESCE(v.review_json,a.result_json),'$.module'),'unknown') ELSE 'unclassified' END AS analysis_module,
CASE WHEN v.id IS NOT NULL OR a.id IS NOT NULL THEN COALESCE(json_extract(COALESCE(v.review_json,a.result_json),'$.problem_type'),'unknown') ELSE 'unclassified' END AS analysis_type
FROM pipeline_sources s
JOIN pipeline_source_revisions r ON r.source_id=s.source_id AND r.source_hash=s.current_hash
LEFT JOIN pipeline_jobs j ON j.source_id=s.source_id AND j.source_hash=s.current_hash AND j.taxonomy_version='1' AND j.prompt_version='app-feedback-1'
LEFT JOIN pipeline_results a ON a.id=(SELECT x.id FROM pipeline_results x WHERE x.job_id=j.id AND x.source_hash=s.current_hash ORDER BY x.generated_at DESC,x.id DESC LIMIT 1)
LEFT JOIN pipeline_reviews v ON v.id=(SELECT x.id FROM pipeline_reviews x WHERE x.source_id=s.source_id AND x.source_hash=s.current_hash ORDER BY x.version DESC LIMIT 1)
) '''

def filters(params,*,pagination=False,actor=None,now=None):
    params=dict(params or {});allowed={'analysis_module','analysis_type','state','date_from','date_to','q','handling_status','assignee_id','priority','followed','backlog'}|({'offset','limit'} if pagination else set())
    if set(params)-allowed:raise PipelineError('invalid_filter')
    clauses=['feedback_date>=?'];values=[SCOPE_FROM]
    for key,choices in [('analysis_module',(*MODULES,'unclassified')),('analysis_type',(*TYPES,'unclassified')),('state',STATES)]:
        if key in params:
            if params[key] not in choices:raise PipelineError('invalid_filter')
            clauses.append(key+'=?');values.append(params[key])
    for key,op in [('date_from','>='),('date_to','<=')]:
        if key in params:
            value=params[key]
            try:
                if not isinstance(value,str) or date.fromisoformat(value).isoformat()!=value or not '1970-01-01'<=value<='2100-12-31':raise ValueError()
            except ValueError:raise PipelineError('invalid_date') from None
            clauses.append('feedback_date'+op+'?');values.append(value)
    if params.get('date_from','')>params.get('date_to','9999'):raise PipelineError('invalid_date')
    if params.get('q'):
        value=params['q']
        if not isinstance(value,str) or len(value)>64:raise PipelineError('invalid_filter')
        escaped=value.replace('\\','\\\\').replace('%','\\%').replace('_','\\_')
        clauses.append("json_extract(raw_json,'$.content') LIKE ? ESCAPE '\\'");values.append('%'+escaped+'%')
    if 'handling_status' in params:
        value=params['handling_status']
        if value in ('open','active'):clauses.append("handling_status IN ('new','in_progress','deferred')")
        elif value in human.STATUSES:clauses.append('handling_status=?');values.append(value)
        else:raise PipelineError('invalid_handling_filter')
    if 'assignee_id' in params:
        value=params['assignee_id']
        if value=='unassigned':clauses.append('handling_assignee_id IS NULL')
        else:
            if value=='me':
                if not actor:raise PipelineError('current_actor_required',401)
                value=actor['id']
            if not isinstance(value,str) or not re.fullmatch('[a-f0-9]{32}',value):raise PipelineError('invalid_handling_filter')
            clauses.append('handling_assignee_id=?');values.append(value)
    if 'priority' in params:
        if params['priority'] not in human.PRIORITIES:raise PipelineError('invalid_handling_filter')
        clauses.append('handling_priority=?');values.append(params['priority'])
    if 'followed' in params:
        if params['followed'] not in ('yes','no'):raise PipelineError('invalid_handling_filter')
        clauses.append('handling_first_followed_at IS '+('NOT NULL' if params['followed']=='yes' else 'NULL'))
    if 'backlog' in params:
        if params['backlog'] not in ('older7','older30'):raise PipelineError('invalid_handling_filter')
        today=datetime.fromtimestamp(time.time() if now is None else now,ZoneInfo('Asia/Shanghai')).date()
        days=7 if params['backlog']=='older7' else 30
        clauses.extend(["handling_status IN ('new','in_progress','deferred')",'feedback_date<?']);values.append((today-timedelta(days=days)).isoformat())
    return ' WHERE '+' AND '.join(clauses),values

def attachment_names(raw):
    text=raw.get('img_names')
    if not text:return []
    try:
        values=json.loads(text)
        if not isinstance(values,list):raise ValueError()
    except (ValueError,TypeError):values=re.split(r'[,;\n\r]+',str(text))
    return [value.strip() for value in values if isinstance(value,str) and value.strip()][:20]

def item_dto(row,*,full=False):
    raw=json.loads(row['raw_json']);result=json.loads(row['effective_json']) if row['effective_json'] else None
    evidence=[]
    for span in (result or {}).get('evidence',[]):
        evidence.append(dict(text=span['quote'],source_start=span['start'],source_end=span['end']))
    source=dict(source_hash=row['current_hash'],userid=raw.get('userid'),content_preview=(raw.get('content') or '')[:240],create_time=raw.get('create_time'),update_time=raw.get('update_time'),attachment_count=len(attachment_names(raw)))
    if full:source['content']=raw.get('content') or ''
    analysis=dict(state=row['state'],result_id=row['result_id'],source_hash=row['current_hash'],title=(result or {}).get('title'),summary=(result or {}).get('summary'),module=(result or {}).get('module'),problem_type=(result or {}).get('problem_type'),generated_at=row['reviewed_at'] if row['review_json'] else row['generated_at'],method='human_review' if row['review_json'] else result.get('_method','server_ai') if result else None,evidence=evidence,error_code=None if row['review_json'] else row['error_code'],review_state='reviewed' if row['review_json'] else 'not_reviewed',reviewed_at=row['reviewed_at'],origin_result_id=(result or {}).get('origin_result_id'),job_version=row['job_version'],attempts=row['attempts'] or 0)
    return dict(id=row['id'],source_id=row['source_id'],source=source,analysis=analysis,review_version=row['review_version'] or 0)

class PipelineService:
    def __init__(self,store,accounts,reader=None,classifier=None,handling_store=None):
        self.store,self.accounts,self.reader,self.classifier=store,accounts,reader,classifier
        self.handling_store=handling_store
    @contextmanager
    def read_db(self):
        path=human.safe_path(self.store.database)
        db=__import__('sqlite3').connect(path.as_uri()+'?mode=ro',uri=True,timeout=15,isolation_level=None)
        db.row_factory=__import__('sqlite3').Row
        try:
            db.execute('PRAGMA busy_timeout=15000');db.execute('BEGIN')
            human.attach_readonly(db,path)
            yield db;db.commit()
        except BaseException:db.rollback();raise
        finally:db.close()

    @staticmethod
    def handling_available(db):return any(row[1]=='handling' for row in db.execute('PRAGMA database_list'))
    @staticmethod
    def workflow_meta(actor,available):
        public=None if not actor else {key:actor.get(key,'') for key in ('id','username','display_name')}
        return dict(workflow_version=1,handling_supported=bool(available),current_actor=public)
    def account_info(self,ident,db=None):
        if not ident or self.accounts is None or not hasattr(self.accounts,'_db'):return None
        if db is None:
            with self.accounts._db() as opened:return self.account_info(ident,opened)
        row=db.execute('SELECT id,username,display_name,active FROM account_users WHERE id=?',(ident,)).fetchone()
        return None if row is None else dict(id=row['id'],username=row['username'],display_name=row['display_name'],active=bool(row['active']))
    def make_item(self,row,*,full=False,actor=None,enabled=False,resolve_owner=True):
        value=item_dto(row,full=full);current=human.current_from_row(row)
        value['presentation']=item_presentation(json.loads(row['raw_json']))
        value['handling']=human.dto(current,actor,row['current_hash'],owner=self.account_info(current['assignee_id']) if resolve_owner else None,enabled=enabled)
        return project_translation(value,self.store.database)
    def hydrate_owner(self,item):
        owner=item.get('handling',{}).get('assignee')
        if owner:
            current=self.account_info(owner['id'])
            if current:owner.update(current)
        return item
    def assignees(self,token):
        actor=self.accounts.me(token)
        if actor['role']!='admin':raise PipelineError('forbidden',403)
        users=self.accounts.members(token)
        return dict(workflow_version=1,current_actor={key:actor[key] for key in ('id','username','display_name')},items=[{key:user[key] for key in ('id','username','display_name','active')} for user in users if user['active']])
    def handling_mutate(self,token,ident,body):
        actor=self.accounts.me(token)
        if not actor.get('active') or actor['role'] not in ('admin','member'):raise PipelineError('forbidden',403)
        if self.handling_store is None:raise PipelineError('handling_not_initialized',503)
        if not isinstance(ident,str) or not re.fullmatch('[a-f0-9]{32}',ident):raise PipelineError('not_found',404)
        # BEGIN IMMEDIATE protects the source hash even when pipeline uses WAL.
        path=human.safe_path(self.store.database)
        pipeline=__import__('sqlite3').connect(path.as_uri()+'?mode=rw',uri=True,timeout=15,isolation_level=None);pipeline.row_factory=__import__('sqlite3').Row
        try:
            pipeline.execute('PRAGMA busy_timeout=15000');pipeline.execute('BEGIN IMMEDIATE')
            source=pipeline.execute('SELECT id,source_id,current_hash FROM pipeline_sources WHERE id=? AND feedback_date>=?',(ident,SCOPE_FROM)).fetchone()
            if source is None:raise PipelineError('not_found',404)
            with self.accounts._db() as auth:
                verified=self.accounts._session(auth,token)
                actor={key:verified[key] for key in ('id','username','display_name','role','active')};actor['active']=bool(actor['active'])
                if not actor['active'] or actor['role'] not in ('admin','member'):raise PipelineError('forbidden',403)
                with self.handling_store.db(write=True) as handling_db:
                    result=self.handling_store.apply(handling_db,source,actor,body,lambda user:self.account_info(user,auth))
                    handling=human.dto(result['current'],actor,source['current_hash'],owner=self.account_info(result['current']['assignee_id'],auth),enabled=True)
            pipeline.commit()
            return dict(workflow_version=1,receipt=result['receipt'],handling=handling,duplicate=result['duplicate'],current_actor={key:actor[key] for key in ('id','username','display_name')})
        except BaseException:pipeline.rollback();raise
        finally:pipeline.close()
    @staticmethod
    def page_parameters(params):
        params=dict(params or {})
        if set(params)-{'offset','limit'}:raise PipelineError('invalid_filter')
        try:
            offset=int(params.get('offset',0));limit=int(params.get('limit',50))
            if not 0<=offset<=100000 or not 1<=limit<=100:raise ValueError()
        except (ValueError,TypeError):raise PipelineError('invalid_pagination') from None
        return offset,limit
    def handling_events(self,ident,params=None,actor=None):
        offset,limit=self.page_parameters(params)
        with self.read_db() as db:
            source=db.execute('SELECT source_id FROM pipeline_sources WHERE id=? AND feedback_date>=?',(ident,SCOPE_FROM)).fetchone()
            if source is None:raise PipelineError('not_found',404)
            if not self.handling_available(db):return dict(workflow_version=1,id=ident,total=0,offset=offset,limit=limit,items=[])
            total=db.execute('SELECT COUNT(*) FROM handling.handling_events WHERE source_id=?',(source['source_id'],)).fetchone()[0]
            rows=db.execute('SELECT * FROM handling.handling_events WHERE source_id=? ORDER BY version DESC LIMIT ? OFFSET ?',(source['source_id'],limit,offset)).fetchall()
            items=[]
            for row in rows:
                old=json.loads(row['old_json']);new=json.loads(row['new_json']);changes={}
                for key in ('status','priority','priority_explicit','resolution','closed_reason'):
                    if old[key]!=new[key]:changes[key]={'from':old[key],'to':new[key]}
                if old['assignee_id']!=new['assignee_id']:
                    def owner(value):return None if not value['assignee_id'] else dict(id=value['assignee_id'],username=value['assignee_username'],display_name=value['assignee_display_name'])
                    changes['assignee']={'from':owner(old),'to':owner(new)}
                items.append(dict(id=row['id'],version=row['version'],action=row['action'],actor=dict(id=row['actor_id'],username=row['actor_username'],display_name=row['actor_display_name']),old_status=old['status'],new_status=new['status'],note=row['note'],reason=row['reason'],resolution=new['resolution'],closed_reason=new['closed_reason'],source_hash=row['source_hash'],meaningful=bool(row['meaningful']),created_at=row['created_at'],operation_id=row['operation_id'],changes=changes))
        return dict(workflow_version=1,id=ident,total=total,offset=offset,limit=limit,items=items)
    def operation_records(self, params=None, actor=None):
        from .operation_queries import query
        return query(self, params, actor)

    def handling_operation(self,ident,operation_id,actor):
        if not isinstance(operation_id,str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,100}',operation_id):raise PipelineError('invalid_operation_id')
        with self.read_db() as db:
            row=db.execute(human.current_sql(CURRENT_SQL,db)+'SELECT * FROM current WHERE id=? AND feedback_date>=?',(ident,SCOPE_FROM)).fetchone()
            if row is None or not self.handling_available(db):raise PipelineError('not_found',404)
            event=db.execute('SELECT receipt_json FROM handling.handling_events WHERE source_id=? AND actor_id=? AND operation_id=?',(row['source_id'],actor['id'],operation_id)).fetchone()
            if event is None:raise PipelineError('not_found',404)
            current=human.current_from_row(row)
            value=human.dto(current,actor,row['current_hash'],enabled=True)
        if value['assignee']:
            owner=self.account_info(value['assignee']['id'])
            if owner:value['assignee'].update(owner)
        return dict(workflow_version=1,receipt=json.loads(event['receipt_json']),handling=value,duplicate=True)
    def handling_metrics(self,db,where,values,actor):
        sql=human.current_sql(CURRENT_SQL,db)
        groups={row[0]:row[1] for row in db.execute(sql+'SELECT handling_status,COUNT(*) FROM current'+where+' GROUP BY handling_status',values)}
        total=sum(groups.values());counts=dict(total=total,**{key:groups.get(key,0) for key in human.STATUSES})
        if sum(counts[key] for key in human.STATUSES)!=total:raise PipelineError('invalid_handling_state',503)
        counts['unassigned']=db.execute(sql+'SELECT COUNT(*) FROM current'+where+' AND handling_assignee_id IS NULL',values).fetchone()[0]
        counts['followed']=db.execute(sql+'SELECT COUNT(*) FROM current'+where+' AND handling_first_followed_at IS NOT NULL',values).fetchone()[0]
        def ratio(value):return dict(value=value/total if total else None,numerator=value,denominator=total)
        now=int(self.store.clock());today=datetime.fromtimestamp(now,ZoneInfo('Asia/Shanghai')).date()
        opened=" AND handling_status IN ('new','in_progress','deferred')"
        def count(extra,params=()):return db.execute(sql+'SELECT COUNT(*) FROM current'+where+extra,(*values,*params)).fetchone()[0]
        backlog=dict(open=count(opened),unassigned_open=count(opened+' AND handling_assignee_id IS NULL'),older7=count(opened+' AND feedback_date<?',((today-timedelta(days=7)).isoformat(),)),older30=count(opened+' AND feedback_date<?',((today-timedelta(days=30)).isoformat(),)))
        recent=count(' AND feedback_date>=? AND feedback_date<=?',((today-timedelta(days=6)).isoformat(),today.isoformat()))
        rows=db.execute(sql+'SELECT * FROM current'+where+opened+" ORDER BY handling_priority,CASE handling_status WHEN 'new' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END,feedback_date,id LIMIT 5",values).fetchall()
        top=[self.make_item(row,actor=actor,enabled=self.handling_available(db),resolve_owner=False) for row in rows]
        days=[(today-timedelta(days=13-index)).isoformat() for index in range(14)]
        trend={day:dict(date=day,followed=0,resolved=0,closed=0) for day in days}
        if self.handling_available(db):
            query = sql + """
                SELECT date(e.created_at,'unixepoch','+8 hours') AS event_day,
                    COUNT(DISTINCT CASE WHEN e.meaningful=1 THEN current.source_id END),
                    COUNT(DISTINCT CASE WHEN json_extract(e.new_json,'$.status')='resolved'
                        AND json_extract(e.old_json,'$.status')<>'resolved' THEN current.source_id END),
                    COUNT(DISTINCT CASE WHEN json_extract(e.new_json,'$.status')='closed'
                        AND json_extract(e.old_json,'$.status')<>'closed' THEN current.source_id END)
                FROM current JOIN handling.handling_events e ON e.source_id=current.source_id
            """ + where + " AND date(e.created_at,'unixepoch','+8 hours') BETWEEN ? AND ? GROUP BY event_day"
            for row in db.execute(query,(*values,days[0],days[-1])):
                if row[0] in trend:trend[row[0]]=dict(date=row[0],followed=row[1],resolved=row[2],closed=row[3])
        return dict(counts=counts,ratios=dict(resolved=ratio(counts['resolved']),in_progress=ratio(counts['in_progress']),followed=ratio(counts['followed'])),recent7_new=recent,backlog=backlog,status_distribution=[dict(status=key,count=counts[key],share=counts[key]/total if total else None) for key in human.STATUSES],trend=list(trend.values()),top_pending=top)

    def status(self):
        now=int(self.store.clock())
        with self.store.db() as db:
            saved=self.store.meta(db,'sync',{})
            worker=self.store.meta(db,'worker',{})
            ai=self.store.meta(db,'ai',{})
            depth=db.execute("""SELECT COUNT(*) FROM pipeline_jobs j JOIN pipeline_sources s
                ON s.source_id=j.source_id AND s.current_hash=j.source_hash WHERE j.state='queued'
                AND NOT EXISTS (SELECT 1 FROM pipeline_reviews v WHERE v.source_id=j.source_id
                                AND v.source_hash=j.source_hash)""").fetchone()[0]
        sync_state=saved.get('state','not_started')
        if saved.get('last_attempt_at') and now-saved['last_attempt_at']>900:sync_state='stale'
        worker_state=worker.get('state','not_started')
        if worker.get('last_heartbeat_at') and now-worker['last_heartbeat_at']>180:worker_state='stale'
        return dict(sync=dict(state=sync_state,last_attempt_at=saved.get('last_attempt_at'),last_success_at=saved.get('last_success_at'),error_code=saved.get('error_code'),backfill_pending=saved.get('backfill_pending',True)),worker=dict(state=worker_state,last_heartbeat_at=worker.get('last_heartbeat_at'),queue_depth=depth,next_run_at=worker.get('next_run_at'),error_code=worker.get('error_code')),ai=dict(enabled=ai.get('enabled',False),state=('stale' if worker_state=='stale' and ai.get('state') in ('ready','processing') else ai.get('state','not_started')),profile=ai.get('profile'),error_code=ai.get('error_code'),next_retry_at=ai.get('next_retry_at'),diagnostics=public_diagnostics(ai.get('diagnostics'))))
    def overview(self,params=None,actor=None):
        where,values=filters(params,actor=actor,now=self.store.clock())
        with self.read_db() as db:
            total=db.execute(human.current_sql(CURRENT_SQL,db)+'SELECT COUNT(*) FROM current'+where,values).fetchone()[0]
            groups={row['state']:row['n'] for row in db.execute(human.current_sql(CURRENT_SQL,db)+'SELECT state,COUNT(*) AS n FROM current'+where+' GROUP BY state',values)}
            counts=dict(total=total,**{key:groups.get(key,0) for key in STATES})
            counts['missing_userid']=db.execute(human.current_sql(CURRENT_SQL,db)+"SELECT COUNT(*) FROM current"+where+" AND json_extract(raw_json,'$.userid') IS NULL",values).fetchone()[0]
            modules=[dict(module=row[0],count=row[1]) for row in db.execute(human.current_sql(CURRENT_SQL,db)+'SELECT analysis_module,COUNT(*) FROM current'+where+' GROUP BY analysis_module ORDER BY COUNT(*) DESC,analysis_module',values)]
            types=[dict(problem_type=row[0],count=row[1]) for row in db.execute(human.current_sql(CURRENT_SQL,db)+'SELECT analysis_type,COUNT(*) FROM current'+where+' GROUP BY analysis_type ORDER BY COUNT(*) DESC,analysis_type',values)]
            trend=[dict(date=row[0],count=row[1]) for row in db.execute(human.current_sql(CURRENT_SQL,db)+'SELECT feedback_date,COUNT(*) FROM current'+where+' GROUP BY feedback_date ORDER BY feedback_date',values)]
            if sum(counts[key] for key in STATES)!=total:raise PipelineError('invalid_state_coverage',503)
            handling=self.handling_metrics(db,where,values,actor)
            available=self.handling_available(db)
        for item in handling['top_pending']:self.hydrate_owner(item)
        return dict(schema_version=1,scope=dict(SCOPE),counts=counts,coverage=dict(classified=counts['ready'],total=total),module_counts=modules,problem_type_counts=types,trend=trend,trend_bucket='day',service=self.status(),handling=handling,**self.workflow_meta(actor,available))
    def items(self,params=None,actor=None):
        params=dict(params or {});where,values=filters(params,pagination=True,actor=actor,now=self.store.clock())
        try:
            offset=int(params.get('offset',0));limit=int(params.get('limit',50))
            if not 0<=offset<=100000 or not 1<=limit<=100:raise ValueError()
        except (ValueError,TypeError):raise PipelineError('invalid_pagination') from None
        with self.read_db() as db:
            total=db.execute(human.current_sql(CURRENT_SQL,db)+'SELECT COUNT(*) FROM current'+where,values).fetchone()[0]
            rows=db.execute(human.current_sql(CURRENT_SQL,db)+'SELECT * FROM current'+where+' ORDER BY feedback_date DESC,CAST(source_id AS INTEGER) DESC LIMIT ? OFFSET ?',(*values,limit,offset)).fetchall()
            items=[self.make_item(row,actor=actor,enabled=self.handling_available(db),resolve_owner=False) for row in rows]
            available=self.handling_available(db)
        mark_page_duplicates(items,rows)
        for item in items:self.hydrate_owner(item)
        return dict(schema_version=1,scope=dict(SCOPE),total=total,offset=offset,limit=limit,items=items,presentation=dict(version=1,duplicate_scope='current_page',language_method='text_script_rules'),**self.workflow_meta(actor,available))
    def row(self,ident):
        if not isinstance(ident,str) or not re.fullmatch('[a-f0-9]{32}',ident):raise PipelineError('not_found',404)
        with self.read_db() as db:row=db.execute(human.current_sql(CURRENT_SQL,db)+'SELECT * FROM current WHERE id=? AND feedback_date>=?',(ident,SCOPE_FROM)).fetchone()
        if row is None:raise PipelineError('not_found',404)
        return row
    def detail(self,ident,actor=None):
        can_manage=bool(actor and actor.get('active') and actor.get('role')=='admin')
        with self.read_db() as db:
            row=db.execute(human.current_sql(CURRENT_SQL,db)+'SELECT * FROM current WHERE id=? AND feedback_date>=?',(ident,SCOPE_FROM)).fetchone()
            if row is None:raise PipelineError('not_found',404)
            available=self.handling_available(db);item=self.make_item(row,full=True,actor=actor,enabled=available,resolve_owner=False)
            can_probe=bool(can_manage and row['state']=='queued' and row['attempts']==0
                           and self.store.validation_paused(self.store.meta(db,'validation_policy',{})))
        self.hydrate_owner(item)
        return dict(item,can_manage_classification=can_manage,can_probe_queued_classification=can_probe,**self.workflow_meta(actor,available))
    def raw(self,ident):
        row=self.row(ident);return dict(id=ident,source_revision=row['current_hash'],raw=json.loads(row['raw_json']))
    def attachments(self,ident):
        row=self.row(ident);raw=json.loads(row['raw_json']);items=[]
        for index,name in enumerate(attachment_names(raw)):
            from hashlib import sha256
            aid=sha256((row['current_hash']+'\n'+str(index)+'\n'+name).encode()).hexdigest()[:32]
            display=name.split('?',1)[0].replace('\\','/').rsplit('/',1)[-1][:120] or 'image'
            items.append(dict(id=aid,name=display,state='unavailable',reason='awaiting_configuration'))
        return dict(id=ident,items=items)

    def run_once(self):
        now=int(self.store.clock());lease=uuid.uuid4().hex
        with self.store.db(write=True) as db:
            worker=self.store.meta(db,'worker',{})
            if (worker.get('lease_until') or 0)>now:return dict(state='busy')
            self.store.recover(db)
            worker.update(state='running',lease_id=lease,lease_until=now+600,last_heartbeat_at=now,error_code=None);self.store.set_meta(db,'worker',worker)
        outcome='idle';error_code=None
        try:
            with self.store.db() as db:saved=self.store.meta(db,'sync',{})
            due=60 if saved.get('backfill_pending',True) else 300
            if not saved.get('last_attempt_at') or now-saved['last_attempt_at']>=due:
                if self.reader is None:raise PipelineError('source_not_configured',503)
                sync(self.store,self.reader,page_size=min(100,self.reader.settings.max_rows),pages_per_phase=3)
            with self.store.db() as db:
                ai=self.store.meta(db,'ai',{});policy=self.store.meta(db,'validation_policy',{})
            parser_version=getattr(self.classifier,'parser_version',None)
            repaired_legacy=bool(parser_version and policy.get('parser_version')!=parser_version and ai.get('error_code')=='invalid_ai_response')
            if not repaired_legacy and (ai.get('next_retry_at') or 0)>now:return dict(state='cooldown',next_retry_at=ai['next_retry_at'])
            try:
                if self.classifier is None:raise PipelineError('ai_not_configured',503)
                profile=self.classifier.ready();public=self.classifier.public_profile(profile)
            except PipelineError as error:
                with self.store.db(write=True) as db:self.store.set_meta(db,'ai',dict(enabled=False,state='not_enabled',profile=None,error_code=error.code,next_retry_at=now+300))
                return dict(state='not_enabled',error_code=error.code)
            fingerprint=digest({key:profile.get(key) for key in ('id','model','base_url','api_key')})
            if ai.get('halted_profile')==fingerprint:
                return dict(state='not_enabled',error_code='ai_auth_failed')
            policy_token=digest({'parser_version':parser_version,'profile':fingerprint}) if parser_version else None
            is_probe=False;probe_job_id=None
            if parser_version:
                with self.store.db(write=True) as db:
                    policy=self.store.meta(db,'validation_policy',{})
                    if policy.get('token')!=policy_token:policy=dict(token=policy_token,parser_version=parser_version,validated=False)
                    if policy.get('halted'):return dict(state='validation_halted',error_code=policy.get('error_code','ai_item_validation_failed'))
                    probe_job_id=policy.get('probe_job_id')
                    if probe_job_id and not policy.get('validated'):
                        prior=db.execute("""SELECT j.state,j.attempts,
                            (j.source_hash=s.current_hash AND NOT EXISTS (
                                SELECT 1 FROM pipeline_reviews v WHERE v.source_id=j.source_id
                                AND v.source_hash=j.source_hash)) AS is_current,
                            j.error_code FROM pipeline_jobs j JOIN pipeline_sources s ON j.source_id=s.source_id
                            WHERE j.id=?""",(probe_job_id,)).fetchone()
                        if prior and not prior['is_current']:
                            if policy.get('explicit_probe'):
                                reason = policy.get('error_code') or 'ai_item_validation_failed'
                                policy.update(halted=True, probe_job_id=None, error_code=reason)
                                self.store.set_meta(db,'validation_policy',policy)
                                prior_ai=self.store.meta(db,'ai',{})
                                prior_ai.update(state='failed',error_code=reason,next_retry_at=None)
                                self.store.set_meta(db,'ai',prior_ai)
                                return dict(state='validation_halted',error_code=reason)
                            policy['probe_job_id']=None;probe_job_id=None
                        elif prior and prior['state']=='ready':
                            policy.update(validated=True,probe_job_id=None);self.store.recover_legacy_parser_failures(db,parser_version)
                        elif prior and prior['state']=='processing':return dict(state='probe_pending')
                        elif prior and prior['state']=='queued':pass
                        elif prior and prior['attempts']==0 and not policy.get('explicit_probe'):policy['probe_job_id']=None;probe_job_id=None
                        else:
                            reason='provider_outcome_unknown' if prior and prior['state']=='needs_review' else (prior['error_code'] if prior else 'probe_state_missing')
                            policy.update(halted=True,error_code=reason)
                            self.store.set_meta(db,'validation_policy',policy)
                            prior_ai=self.store.meta(db,'ai',{});prior_ai.update(state='needs_review' if reason=='provider_outcome_unknown' else 'failed',error_code=reason,next_retry_at=None);self.store.set_meta(db,'ai',prior_ai)
                            return dict(state='validation_halted',error_code=reason)
                    is_probe=not policy.get('validated',False)
                    self.store.set_meta(db,'validation_policy',policy)
            token_budget=profile.get('max_tokens')
            token_budget=2200 if token_budget is None else token_budget
            if type(token_budget) is not int or token_budget<650:
                with self.store.db(write=True) as db:self.store.set_meta(db,'ai',dict(enabled=False,state='not_enabled',profile=public,error_code='ai_output_budget_too_small',next_retry_at=now+300))
                return dict(state='not_enabled',error_code='ai_output_budget_too_small')
            item_budget=max(650,policy.get('tokens_per_item',token_budget-150)) if parser_version else 650
            batch_size=1 if is_probe else min(5,max(1,(token_budget-150)//item_budget))
            jobs=self.store.claim(batch_size,only_job_id=probe_job_id if is_probe else None);chosen=[];size=0
            for job in jobs:
                content=json.loads(job['raw_json']).get('content') or '';length=len(content.encode())
                if not content.strip() or length>25000:
                    self.store.finish([job],[],public,'source_empty' if not content.strip() else 'analysis_input_too_large')
                elif size+length>28000:
                    with self.store.db(write=True) as db:db.execute("UPDATE pipeline_jobs SET state='queued',lease_id=NULL,lease_until=NULL,version=version+1 WHERE id=? AND lease_id=?",(job['id'],job['lease_id']))
                else:chosen.append(job);size+=length
            if not chosen:return dict(state='idle')
            if is_probe:
                with self.store.db(write=True) as db:
                    policy=self.store.meta(db,'validation_policy',{});policy.update(token=policy_token,parser_version=parser_version,probe_job_id=chosen[0]['id'],validated=False)
                    self.store.set_meta(db,'validation_policy',policy)
                    db.execute('INSERT INTO pipeline_audit(actor_id,action,target_id,details_json,created_at) VALUES (?,?,?,?,?)',('system:app-feedback-worker','validation_probe',chosen[0]['id'],canonical({'parser_version':parser_version}),int(self.store.clock())))
            chosen=self.store.mark_provider_started(chosen)
            if not chosen:
                return dict(state='idle')
            with self.store.db(write=True) as db:self.store.set_meta(db,'ai',dict(enabled=True,state='processing',profile=public,error_code=None,next_retry_at=None))
            try:
                results=self.classifier.classify(chosen,profile)
                if not results:raise PipelineError('ai_item_validation_failed',502)
                self.store.finish(chosen,results,public,'ai_item_validation_failed' if len(results)!=len(chosen) else None)
                outcome='completed'
                failed=len(results)!=len(chosen)
                diagnostics=public_diagnostics(getattr(self.classifier,'last_diagnostics',{}))
                with self.store.db(write=True) as db:
                    if parser_version:
                        policy=self.store.meta(db,'validation_policy',{});policy.update(token=policy_token,parser_version=parser_version,validated=True,probe_job_id=None,explicit_probe=False)
                        tokens=diagnostics.get('completion_tokens')
                        if type(tokens) is int and tokens>0:
                            estimate=max(650,int(tokens/max(1,len(results))*1.5)+100)
                            policy['tokens_per_item']=max(policy.get('tokens_per_item',0),estimate)
                        self.store.set_meta(db,'validation_policy',policy)
                        if is_probe:self.store.recover_legacy_parser_failures(db,parser_version)
                    self.store.set_meta(db,'ai',dict(enabled=True,state='degraded' if failed else 'ready',profile=public,error_code='ai_item_validation_failed' if failed else None,next_retry_at=int(self.store.clock())+(300 if failed else 60),diagnostics=diagnostics))
                return dict(state='completed',analyzed=len(results),failed=len(chosen)-len(results))
            except PipelineError as error:
                ambiguous=error.code in ('ai_timeout','ai_provider_failed','provider_transport_error')
                self.store.finish(chosen,[],public,error.code,ambiguous=ambiguous)
                with self.store.db(write=True) as db:
                    state=dict(enabled=error.code!='ai_auth_failed',state='not_enabled' if error.code=='ai_auth_failed' else 'needs_review' if ambiguous else 'failed',profile=public,error_code=error.code,next_retry_at=None if error.code=='ai_auth_failed' else int(self.store.clock())+300)
                    state['diagnostics']=public_diagnostics(getattr(self.classifier,'last_diagnostics',{}))
                    if error.code=='ai_auth_failed':state['halted_profile']=fingerprint
                    if parser_version and error.code in VALIDATION_ERRORS:
                        policy=self.store.meta(db,'validation_policy',{});policy.update(token=policy_token,parser_version=parser_version,halted=True,error_code=error.code)
                        self.store.set_meta(db,'validation_policy',policy);state['next_retry_at']=None
                    self.store.set_meta(db,'ai',state)
                outcome='degraded';error_code=error.code
                return dict(state=outcome,error_code=error.code)
        except Exception as error:
            error_code=error.code if isinstance(error,PipelineError) else 'worker_failed';outcome='failed'
            return dict(state=outcome,error_code=error_code)
        finally:
            with self.store.db(write=True) as db:
                worker=self.store.meta(db,'worker',{})
                if worker.get('lease_id')==lease:
                    worker.update(state=outcome,last_heartbeat_at=int(self.store.clock()),lease_id=None,lease_until=0,next_run_at=int(self.store.clock())+60,error_code=error_code);self.store.set_meta(db,'worker',worker)

"""Append-only human result/progress lifecycle overlay. No source or AI writes."""
from contextlib import contextmanager
from contextvars import ContextVar
import functools
import json
import re
import uuid
from data_gateway import direct_feedback_workflow as direct

VERSION=1
ACTIONS=('edit_result','correct_progress','retract_progress','return_to_queue','retract_effective')
PUBLIC=('id','version','action','actor','old_status','new_status','note','reason','resolution','closed_reason','operation_id','source_hash','meaningful','created_at','changes','legacy_baseline','lifecycle_version','is_progress','can_edit','can_retract','edited','retracted','target_event_id','edited_at','retracted_at','editor','retractor','original_note','can_view_source_details','can_view_raw','actor_name_basis','changes_truncated','change_lengths','effective_retraction_version','can_retract_effective','effective_retracted','effective_retracted_at','effective_retractor','effective_retraction_blocked_reason','counts_as_followup','original_meaningful')
APP_DB=ContextVar('feedback_lifecycle_app_read',default=None)

def text(value,limit,error,required=False):
    if not isinstance(value,str) or len(value)>limit or any(ord(c)<32 and c not in '\r\n\t' for c in value):raise error('invalid_handling_text')
    try:value.encode('utf-8')
    except UnicodeError:raise error('invalid_handling_text') from None
    value=value.strip()
    if required and not value:raise error('resolution_required' if required=='resolution' else 'reason_required' if required=='reason' else 'invalid_handling_text',409 if required in ('resolution','reason') else 400)
    return value

def manage(current,actor):return direct.active(actor) and (actor.get('role')=='admin' or current.get('assignee_id')==actor.get('id'))
def decorate(value,current,actor,enabled=True):
    result=dict(value);owner=bool(enabled and current.get('assignee_id') and manage(current,dict(actor or {})))
    result['permissions']=dict(result.get('permissions') or {},can_resolve=owner and current['status']!='resolved',can_edit_resolution=owner and current['status']=='resolved',can_add_progress=owner,can_return_to_queue=owner and current['status'] not in ('resolved','closed'))
    result['lifecycle_version']=VERSION
    result['effective_retraction_version']=1
    if not owner:result['allowed_direct_statuses']=[s for s in result.get('allowed_direct_statuses',[]) if s!='resolved']
    return result

def legacy_empty_activity(event):
    return event.get('action') in ('claim','start') and event.get('original_meaningful',event.get('meaningful')) is True and not any(str(event.get(k) or '').strip() for k in ('note','reason','resolution'))

def project(events,actor=None,current=None):
    actor=dict(actor or {});output=[dict(e) for e in events];byid={e['id']:e for e in output}
    for e in output:
        e.setdefault('original_meaningful',e.get('meaningful') is True);e['meaningful']=e['original_meaningful']
        progress=e.get('action')=='follow_up' and bool(e.get('original_note',e.get('note')))
        e.update(lifecycle_version=VERSION,is_progress=progress,edited=False,retracted=False,can_edit=False,can_retract=False,edited_at=None,retracted_at=None,editor=None,retractor=None,effective_retraction_version=1,can_retract_effective=False,effective_retracted=False,effective_retracted_at=None,effective_retractor=None)
        if progress:e.setdefault('original_note',e['note']);e['note']=e['original_note']
    for e in output:
        target=byid.get(e.get('target_event_id'))
        if not target:continue
        if e.get('action')=='retract_effective' and legacy_empty_activity(target):
            target.update(meaningful=False,effective_retracted=True,effective_retracted_at=e['created_at'],effective_retractor=e.get('actor'))
        elif e.get('action') in ('correct_progress','retract_progress') and target.get('is_progress'):
            if e['action']=='correct_progress':target.update(note=e.get('note',''),edited=True,edited_at=e['created_at'],editor=e.get('actor'))
            else:target.update(note='',retracted=True,retracted_at=e['created_at'],retractor=e.get('actor'),meaningful=False)
    for e in output:
        permitted=direct.active(actor) and (actor.get('role')=='admin' or e.get('actor',{}).get('id')==actor.get('id'))
        e['can_edit']=e['can_retract']=bool(e.get('is_progress') and not e['retracted'] and permitted)
        if not legacy_empty_activity(e):blocked='unsupported_event'
        elif e['effective_retracted']:blocked='already_retracted'
        elif not permitted:blocked='not_author'
        elif current is None:blocked='record_not_loaded'
        elif current['status'] in ('resolved','closed'):blocked='terminal_record'
        elif current['status']!='new' or current.get('assignee_id'):blocked='return_queue_first'
        else:blocked=None
        e.update(can_retract_effective=blocked is None,effective_retraction_blocked_reason=blocked,counts_as_followup=e.get('meaningful') is True)
    return output

def load_app(db,source_id,prefix=''):
    rows=db.execute('SELECT * FROM '+prefix+'handling_events WHERE source_id=? ORDER BY version',(source_id,)).fetchall();out=[]
    for row in rows:
        old=json.loads(row['old_json']);new=json.loads(row['new_json']);meta=new.get('_lifecycle',{})
        changes={key:{'from':old.get(key),'to':new.get(key)} for key in new if key not in ('_lifecycle','updated_at','version') and old.get(key)!=new.get(key)}
        out.append(dict(id=row['id'],version=row['version'],action=row['action'],actor=dict(id=row['actor_id'],username=row['actor_username'],display_name=row['actor_display_name']),old_status=old['status'],new_status=new['status'],note=row['note'],reason=row['reason'],resolution=new['resolution'],closed_reason=new['closed_reason'],source_hash=row['source_hash'],meaningful=bool(row['meaningful']),created_at=row['created_at'],operation_id=row['operation_id'],changes=dict(changes,**meta.get('changes',{})),**{k:v for k,v in meta.items() if k!='changes'}))
    return out

def summary(events):
    valid=[e for e in project(events) if e.get('meaningful') is True]
    return dict(first_followed_at=valid[0]['created_at'] if valid else None,last_followup_at=valid[-1]['created_at'] if valid else None,last_followup_preview=(valid[-1].get('note') or valid[-1].get('resolution') or valid[-1].get('reason') or '')[:240] if valid else '')

def handled(body,current):
    if not isinstance(body,dict):return False
    if body.get('action') in ACTIONS or body.get('action')=='follow_up':return True
    if body.get('action') in ('update','direct_status') and 'status' in body:
        return body.get('status') in ('resolved','deferred','closed') or current['status'] in ('resolved','closed') and body.get('status')!=current['status']
    return body.get('action')=='reopen'

def prepare(current,events,actor,body,error,now,limit):
    common={'action','expected_version','expected_source_hash','operation_id'};action=body.get('action')
    allowed={'retract_effective':{'target_event_id','reason'},'return_to_queue':{'reason'},'edit_result':{'resolution','note'},'correct_progress':{'target_event_id','note'},'retract_progress':{'target_event_id','reason'},'follow_up':{'note'},'update':{'status','resolution','note','reason','closed_reason','priority'},'direct_status':{'status','resolution','note','reason','closed_reason'},'reopen':{'reason','note'}}
    if not isinstance(action,str) or action not in allowed or not common<=set(body) or set(body)-common-allowed[action]:raise error('invalid_handling_request')
    if not direct.active(actor):raise error('forbidden',403)
    if 'closed_reason' in body and (not isinstance(body['closed_reason'],str) or body['closed_reason'] not in ('','duplicate','not_an_issue','cannot_reproduce','other')):raise error('invalid_closed_reason')
    note=text(body.get('note',''),limit,error);reason=text(body.get('reason',''),min(limit,2000),error);new=dict(current);meta={};event_action=action;meaningful=False
    if action=='retract_effective':
        target=next((e for e in project(events,actor,current) if e['id']==body.get('target_event_id')),None)
        if not target:raise error('effective_event_not_found',404)
        if not target['can_retract_effective']:
            blocked=target['effective_retraction_blocked_reason']
            raise error('forbidden' if blocked=='not_author' else 'effective_already_retracted' if blocked=='already_retracted' else blocked if blocked in ('return_queue_first','terminal_record') else 'effective_event_not_eligible',403 if blocked=='not_author' else 409)
        reason=text(body.get('reason',''),min(limit,2000),error,'reason')
        meta=dict(target_event_id=target['id'],effective_retraction_version=1,changes={'effective_followup':{'from':True,'to':False}})
    elif action=='return_to_queue':
        if not current.get('assignee_id') or current['status'] in ('resolved','closed'):raise error('return_queue_not_available',409)
        if not manage(current,actor):raise error('forbidden',403)
        reason=text(body.get('reason',''),min(limit,2000),error,'reason')
        new.update(status='new',assignee_id=None,assignee_username=None,assignee_display_name=None)
        if 'status_reason' in new:new['status_reason']=''
    elif action in ('correct_progress','retract_progress'):
        target=next((e for e in project(events,actor) if e['id']==body.get('target_event_id')),None)
        if not target or not target.get('is_progress'):raise error('progress_not_found',404)
        if not target['can_edit']:raise error('forbidden' if not target.get('retracted') else 'progress_retracted',403 if not target.get('retracted') else 409)
        if action=='correct_progress':note=text(body.get('note',''),limit,error,True)
        meta=dict(target_event_id=target['id'],changes={'note':{'from':target['note'],'to':note if action=='correct_progress' else ''}})
    elif action=='follow_up':
        if not current.get('assignee_id'):raise error('assignee_required',409)
        if not manage(current,actor):raise error('forbidden',403)
        note=text(body.get('note',''),limit,error,True);meaningful=True
    elif action=='edit_result':
        if current['status']!='resolved':raise error('result_not_resolved',409)
        if not current.get('assignee_id'):raise error('assignee_required',409)
        if not manage(current,actor):raise error('forbidden',403)
        new['resolution']=text(body.get('resolution',''),limit,error,'resolution');meaningful=True
    else:
        status='in_progress' if action=='reopen' else body.get('status')
        if status not in direct.STATES:raise error('invalid_handling_transition')
        if status=='resolved':
            if not current.get('assignee_id'):raise error('assignee_required',409)
            if not manage(current,actor):raise error('forbidden',403)
            if action=='direct_status' and 'resolution' not in body:raise error('resolution_required',409)
            resolution=text(body.get('resolution',''),limit,error,'resolution')
            if current['status']=='resolved':raise error('use_edit_result',409)
            event_action='resolve';meaningful=True
        else:resolution=''
        if current['status'] in ('resolved','closed') and status!=current['status']:
            if not manage(current,actor):raise error('forbidden',403)
            reason=text(body.get('reason',''),min(limit,2000),error,'reason');event_action='resolve' if status=='resolved' else 'close' if status=='closed' else 'reopen'
        elif status in ('deferred','closed'):
            reason=text(body.get('reason',''),min(limit,2000),error,'reason');event_action='defer' if status=='deferred' else 'close'
        if status!=current['status']:new.update(status=status,resolved_at=now if status=='resolved' else None,closed_at=now if status=='closed' else None,resolution=resolution,closed_reason=body.get('closed_reason','') if status=='closed' else '')
        if 'priority' in body:
            if not manage(current,actor) or body['priority'] not in ('P0','P1','P2','P3'):raise error('forbidden',403)
            new['priority']=body['priority'];new['priority_explicit']=1
        if 'status_reason' in new:new['status_reason']=reason
    if action in ('update','reopen') and event_action in ('defer','close','reopen','start'):meaningful=True
    return new,event_action,note,reason,meaningful,meta

def validate_common(body,error,minimum):
    if type(body.get('expected_version')) is not int or not minimum<=body['expected_version']<=2**53-1 or not isinstance(body.get('expected_source_hash'),str) or not re.fullmatch('[a-f0-9]{64}',body['expected_source_hash']):raise error('invalid_handling_version')
    if not isinstance(body.get('operation_id'),str) or not re.fullmatch('[A-Za-z0-9_-]{16,100}',body['operation_id']):raise error('invalid_operation_id')

def apply_app(store,db,source,actor,body):
    from data_gateway.app_feedback_pipeline import handling as h
    error=h.PipelineError;validate_common(body,error,0);
    if not direct.active(actor):raise error('forbidden',403)
    current=store.current(db,source['source_id']);request_hash=direct.digest({'id':source['id'],'body':body})
    prior=db.execute('SELECT request_hash,receipt_json FROM handling_events WHERE actor_id=? AND operation_id=?',(actor['id'],body['operation_id'])).fetchone()
    if prior:
        if prior['request_hash']!=request_hash:raise error('operation_conflict',409)
        return dict(receipt=json.loads(prior['receipt_json']),current=current,duplicate=True)
    if body['expected_source_hash']!=source['current_hash']:raise error('source_changed',409)
    if body['expected_version']!=current['version']:raise error('handling_version_conflict',409)
    history=load_app(db,source['source_id']);now=int(store.clock());new,action,note,reason,meaningful,meta=prepare(current,history,actor,body,error,now,4000)
    if new==current and not note and action not in ('correct_progress','retract_progress','retract_effective'):raise error('no_handling_change',409)
    new.update(version=current['version']+1,updated_at=now,last_source_hash=source['current_hash'])
    event_id=uuid.uuid4().hex;receipt=dict(operation_id=body['operation_id'],event_id=event_id,applied_version=new['version'])
    event=dict(id=event_id,version=new['version'],action=action,actor={k:actor[k] for k in ('id','username','display_name')},note=note,reason=reason,resolution=new['resolution'],meaningful=meaningful,created_at=now,**meta)
    new.update(summary([*history,event]));stored=dict(new,_lifecycle=meta)
    db.execute('INSERT INTO handling_current('+','.join(h.FIELDS)+') VALUES ('+','.join('?' for _ in h.FIELDS)+') ON CONFLICT(source_id) DO UPDATE SET '+','.join(k+'=excluded.'+k for k in h.FIELDS if k!='source_id'),[new[k] for k in h.FIELDS])
    db.execute('INSERT INTO handling_events VALUES ('+','.join('?' for _ in range(17))+')',(event_id,source['source_id'],new['version'],actor['id'],actor['username'],actor['display_name'],action,direct.canonical(current),direct.canonical(stored),note,reason,source['current_hash'],int(meaningful),now,body['operation_id'],request_hash,direct.canonical(receipt)))
    return dict(receipt=receipt,current=new,duplicate=False)

def manual_mutate(store,token,ident,body):
    from data_gateway import manual_feedback_workflow as m
    validate_common(body,m.failure,1);request_hash=direct.digest(dict(id=ident,body=body))
    with store._user(token,with_db=True) as (user,auth),store._db(write=True) as db:
        actor=dict(user)
        if not direct.active(actor):raise m.failure('forbidden',403)
        row=m.read_row(store,db,actor,ident);store._active(row);current=dict(row)
        for saved in db.execute('SELECT issue_id,new_json FROM feedback_detail_events WHERE actor_id=?',(actor['id'],)):
            try:prior=json.loads(saved['new_json']).get(m.KEY)
            except (ValueError,TypeError,AttributeError):continue
            if isinstance(prior,dict) and prior.get('operation_id')==body['operation_id']:
                if prior.get('request_hash')!=request_hash or saved['issue_id']!=ident:raise m.failure('operation_conflict',409)
                return dict(workflow_version=1,lifecycle_version=1,effective_retraction_version=1,receipt=prior['receipt'],handling=m.dto(store,db,row,actor),duplicate=True,current_actor=m.actor_dto(actor))
        if body['expected_source_hash']!=m.source_hash(row):raise m.failure('source_changed',409)
        if body['expected_version']!=row['version']:raise m.failure('handling_version_conflict',409)
        now=int(store.clock());new,action,note,reason,meaningful,meta=prepare(current,m.events(db,ident),actor,body,m.failure,now,2000)
        tracked=('status','priority','resolution','status_reason','resolved_at','closed_at','assignee_id','assignee_username','assignee_display_name');updates={k:new[k] for k in tracked if new[k]!=current[k]}
        if not updates and not note and action not in ('correct_progress','retract_progress','retract_effective'):raise m.failure('no_handling_change',409)
        changes={k:{'from':current[k],'to':v} for k,v in updates.items()};changes.update(meta.pop('changes',{}));updates['updated_at']=now
        db.execute('UPDATE feedback_issues SET '+','.join(k+'=?' for k in updates)+',version=version+1 WHERE id=?',(*updates.values(),ident));latest=db.execute('SELECT * FROM feedback_issues WHERE id=?',(ident,)).fetchone()
        event=dict(workflow_version=1,lifecycle_version=1,operation_id=body['operation_id'],request_hash=request_hash,version=latest['version'],action=action,actor=m.actor_dto(actor),old_status=row['status'],new_status=latest['status'],note=note,reason=reason,resolution=latest['resolution'],closed_reason=body.get('closed_reason',''),source_hash=m.source_hash(row),meaningful=meaningful,changes=changes,**meta)
        if row['resolution'] or row['status_reason']:event['legacy_baseline']={k:row[k] for k in ('status','resolution','status_reason','resolved_at','closed_at','notes')}
        inserted=db.execute('INSERT INTO feedback_detail_events(issue_id,actor_id,old_json,new_json,created_at) VALUES (?,?,?,?,?)',(ident,actor['id'],'{}',direct.canonical({m.KEY:event}),now));receipt=dict(operation_id=body['operation_id'],event_id=str(inserted.lastrowid),applied_version=latest['version']);event['receipt']=receipt
        db.execute('UPDATE feedback_detail_events SET new_json=? WHERE id=?',(direct.canonical({m.KEY:event}),inserted.lastrowid))
        return dict(workflow_version=1,lifecycle_version=1,effective_retraction_version=1,receipt=receipt,handling=m.dto(store,db,latest,actor),duplicate=False,current_actor=m.actor_dto(actor))

def page(events,offset,limit):
    items=[];used=1024
    for event in events[offset:offset+limit]:
        item={k:event.get(k) for k in PUBLIC};size=len(direct.canonical(item).encode())
        if items and used+size>96000:break
        if size>95000:raise ValueError('event_too_large')
        items.append(item);used+=size
    return items

def install_pipeline(service):
    install_pipeline_class(type(service))
    return service

def install_pipeline_class(cls=None):
    from data_gateway.app_feedback_pipeline import handling as h
    from data_gateway.app_feedback_pipeline.service import PipelineService,CURRENT_SQL,SCOPE_FROM
    cls=cls or PipelineService
    if getattr(cls,'_lifecycle_installed',False):return
    original_apply=h.HandlingStore.apply;original_dto=h.dto;original_meta=cls.workflow_meta;original_read=cls.read_db;original_metrics=cls.handling_metrics
    @functools.wraps(original_apply)
    def apply(self,db,source,actor,body,lookup_account):
        current=self.current(db,source['source_id'])
        if handled(body,current):return apply_app(self,db,source,actor,body)
        return original_apply(self,db,source,actor,body,lookup_account)
    @functools.wraps(original_dto)
    def dto(current,actor,current_hash,**kwargs):
        value=decorate(original_dto(current,actor,current_hash,**kwargs),current,actor,kwargs.get('enabled',True));db=APP_DB.get()
        if db is not None and any(v[1]=='handling' for v in db.execute('PRAGMA database_list')):
            latest=db.execute("SELECT created_at,actor_id,actor_username,actor_display_name FROM handling.handling_events WHERE source_id=? AND action IN ('resolve','edit_result') ORDER BY version DESC LIMIT 1",(current['source_id'],)).fetchone()
            if latest:value.update(result_updated_at=latest['created_at'],result_updated_by=dict(id=latest['actor_id'],username=latest['actor_username'],display_name=latest['actor_display_name']))
        return value
    @contextmanager
    def read(self):
        with original_read(self) as db:
            marker=APP_DB.set(db)
            try:yield db
            finally:APP_DB.reset(marker)
    def meta(actor,available):return dict(original_meta(actor,available),lifecycle_version=1,effective_retraction_version=1)
    def history(self,ident,params=None,actor=None):
        params=dict(params or {})
        if set(params)-{'offset','limit'}:raise h.PipelineError('invalid_pagination')
        try:offset=int(params.get('offset',0));limit=int(params.get('limit',20))
        except (TypeError,ValueError):raise h.PipelineError('invalid_pagination') from None
        if not 0<=offset<=100000 or not 1<=limit<=50:raise h.PipelineError('invalid_pagination')
        if not isinstance(ident,str) or not re.fullmatch('[a-f0-9]{32}',ident):raise h.PipelineError('not_found',404)
        with self.read_db() as db:
            row=db.execute('SELECT source_id FROM pipeline_sources WHERE id=? AND feedback_date>=?',(ident,SCOPE_FROM)).fetchone()
            if row is None:raise h.PipelineError('not_found',404)
            current_row=db.execute('SELECT * FROM handling.handling_current WHERE source_id=?',(row['source_id'],)).fetchone() if self.handling_available(db) else None
            current=dict(current_row) if current_row else h.empty_current(row['source_id'])
            rows=project(load_app(db,row['source_id'],'handling.'),actor,current)[::-1] if self.handling_available(db) else []
        return dict(workflow_version=1,lifecycle_version=1,effective_retraction_version=1,id=ident,total=len(rows),offset=offset,limit=limit,items=page(rows,offset,limit))
    def metrics(self,db,where,values,actor=None):
        result=original_metrics(self,db,where,values,actor)
        if self.handling_available(db):
            valid="e.meaningful=1 AND NOT (e.action='follow_up' AND EXISTS (SELECT 1 FROM handling.handling_events r WHERE r.source_id=e.source_id AND r.action='retract_progress' AND json_extract(r.new_json,'$._lifecycle.target_event_id')=e.id))"+" AND NOT EXISTS (SELECT 1 FROM handling.handling_events q WHERE q.source_id=e.source_id AND q.action='retract_effective' AND json_extract(q.new_json,'$._lifecycle.target_event_id')=e.id)"
            query=h.current_sql(CURRENT_SQL,db)+"SELECT date(e.created_at,'unixepoch','+8 hours'),COUNT(DISTINCT CASE WHEN "+valid+" THEN current.source_id END),COUNT(DISTINCT CASE WHEN (e.action='resolve' OR (json_extract(e.new_json,'$.status')='resolved' AND json_extract(e.old_json,'$.status')<>'resolved')) THEN current.source_id END),COUNT(DISTINCT CASE WHEN (e.action='close' OR (json_extract(e.new_json,'$.status')='closed' AND json_extract(e.old_json,'$.status')<>'closed')) THEN current.source_id END) FROM current JOIN handling.handling_events e ON e.source_id=current.source_id"+where+" GROUP BY 1"
            days={v['date']:v for v in result['trend']}
            for day,followed,resolved,closed in db.execute(query,values):
                if day in days:days[day].update(followed=followed,resolved=resolved,closed=closed)
        result['lifecycle_version']=1
        return result
    h.HandlingStore.apply=apply;h.dto=dto;cls.read_db=read;cls.workflow_meta=staticmethod(meta);cls.handling_events=history;cls.handling_metrics=metrics
    original_mutate=cls.handling_mutate;original_op=cls.handling_operation
    @functools.wraps(original_mutate)
    def mutate(self,*args,**kwargs):return dict(original_mutate(self,*args,**kwargs),lifecycle_version=1,effective_retraction_version=1)
    @functools.wraps(original_op)
    def operation(self,*args,**kwargs):return dict(original_op(self,*args,**kwargs),lifecycle_version=1,effective_retraction_version=1)
    cls.handling_mutate=mutate;cls.handling_operation=operation;cls._lifecycle_installed=True

SOURCE_FIELDS=('title','summary','product','category','feedback_date','firmware_version','issue_type','module','user_uid','customer_tier','structured_json','raw_text','source_name')
PRIVATE_SOURCE_FIELDS=frozenset(('user_uid','customer_tier','structured_json','raw_text','source_name'))

def source_edits(store,db,row,actor):
    """Project real non-workflow edit audits; never feed them to workflow ledgers."""
    from data_gateway.feedback import PUBLIC_COLUMNS
    public=db.execute('SELECT '+PUBLIC_COLUMNS+' FROM feedback_issues WHERE id=?',(row['id'],)).fetchone()
    raw_allowed=store._dto(public,actor).get('can_view_raw') is True
    out=[];accounts={}
    for saved in db.execute('SELECT id,actor_id,old_json,new_json,created_at FROM feedback_detail_events WHERE issue_id=? ORDER BY id',(row['id'],)):
        try:old=json.loads(saved['old_json']);new=json.loads(saved['new_json'])
        except (ValueError,TypeError):continue
        if not isinstance(old,dict) or not isinstance(new,dict) or not old or 'manual_workflow_v1' in new:continue
        keys=[key for key in SOURCE_FIELDS if key in new and old.get(key)!=new[key]]
        if not keys:continue
        changes={};lengths={};truncated=False
        def bounded(value,path):
            nonlocal truncated
            if isinstance(value,str):
                lengths[path]=len(value)
                if len(value)>2000:truncated=True;return value[:2000]
            if isinstance(value,dict):return {k:bounded(v,path+'.'+str(k)) for k,v in value.items()}
            if isinstance(value,list):return [bounded(v,path+'.'+str(i)) for i,v in enumerate(value)]
            return value
        for key in keys:
            label='structured' if key=='structured_json' else key
            if not raw_allowed:
                changes[label]={'redacted':True};continue
            before=old.get(key);after=new[key]
            if key=='structured_json':
                try:before=json.loads(before) if before else None;after=json.loads(after) if after else None
                except (ValueError,TypeError):pass
            changes[label]={'from':bounded(before,label+'.from'),'to':bounded(after,label+'.to')}
        ident=saved['actor_id'];basis='unknown';person=dict(id=ident,username='',display_name='Historical account (name not recorded)')
        if ident not in accounts:
            if ident==actor['id']:accounts[ident]={k:actor[k] for k in ('id','username','display_name')}
            elif hasattr(store.accounts,'_db'):
                with store.accounts._db() as auth:
                    found=auth.execute('SELECT id,username,display_name FROM account_users WHERE id=?',(ident,)).fetchone();accounts[ident]=dict(found) if found else None
            else:accounts[ident]=None
        if accounts.get(ident):person=accounts[ident];basis='current_account'
        out.append(dict(id=str(saved['id']),version=None,action='source_edit',actor=person,actor_name_basis=basis,old_status=None,new_status=None,note='',reason='',resolution='',closed_reason='',operation_id=None,source_hash=None,meaningful=False,created_at=saved['created_at'],changes=changes,lifecycle_version=1,is_progress=False,can_edit=False,can_retract=False,edited=False,retracted=False,target_event_id=None,edited_at=None,retracted_at=None,editor=None,retractor=None,original_note=None,effective_retraction_version=1,can_retract_effective=False,effective_retracted=False,effective_retracted_at=None,effective_retractor=None,effective_retraction_blocked_reason='unsupported_event',counts_as_followup=False,original_meaningful=False,can_view_source_details=raw_allowed,can_view_raw=raw_allowed,changes_truncated=truncated,change_lengths=lengths))
    return out

MANUAL_DB=ContextVar('feedback_lifecycle_manual_read',default=None)
def install_manual(cls):
    from data_gateway import manual_feedback_workflow as m
    if getattr(cls,'_lifecycle_installed',False):return
    original_events=m.events;original_dto=m.dto;original_mutate=cls.handling_mutate;original_db=cls._db;original_overview=cls.overview
    def events(db,ident):return project(original_events(db,ident))
    @functools.wraps(original_dto)
    def dto(store,db,row,actor):
        value=decorate(original_dto(store,db,row,actor),dict(row),dict(actor),not row['withdrawn'])
        latest=next((e for e in reversed(events(db,row['id'])) if e['action'] in ('resolve','edit_result')),None)
        if latest:value.update(result_updated_at=latest['created_at'],result_updated_by=latest['actor'])
        return value
    @functools.wraps(original_mutate)
    def mutate(self,token,ident,body):
        with self._user(token) as actor,self._db() as db:current=dict(m.read_row(self,db,actor,ident))
        if handled(body,current):return manual_mutate(self,token,ident,body)
        return original_mutate(self,token,ident,body)
    def history(self,token,ident,params=None):
        params=params or {}
        if set(params)-{'offset','limit'}:raise m.failure()
        try:offset=int(params.get('offset',0));limit=int(params.get('limit',10))
        except (ValueError,TypeError):raise m.failure() from None
        if not 0<=offset<=20000 or not 1<=limit<=10:raise m.failure()
        with self._user(token) as actor,self._db() as db:
            current=m.read_row(self,db,actor,ident)
            rows=project(original_events(db,ident),dict(actor),dict(current))+source_edits(self,db,current,dict(actor))
            rows.sort(key=lambda e:(e['created_at'],int(e['id'])),reverse=True)
        return dict(workflow_version=1,lifecycle_version=1,effective_retraction_version=1,id=ident,total=len(rows),offset=offset,limit=limit,items=page(rows,offset,limit),coverage_basis='workflow_v1_events_only',legacy_history_preserved=True)
    valid="json_extract(wf.new_json,'$.manual_workflow_v1.meaningful')=1 AND NOT (json_extract(wf.new_json,'$.manual_workflow_v1.action')='follow_up' AND EXISTS (SELECT 1 FROM feedback_detail_events r WHERE r.issue_id=wf.issue_id AND json_valid(r.new_json) AND json_extract(r.new_json,'$.manual_workflow_v1.action')='retract_progress' AND json_extract(r.new_json,'$.manual_workflow_v1.target_event_id')=CAST(wf.id AS TEXT)))"+" AND NOT EXISTS (SELECT 1 FROM feedback_detail_events q WHERE q.issue_id=wf.issue_id AND json_valid(q.new_json) AND json_extract(q.new_json,'$.manual_workflow_v1.action')='retract_effective' AND json_extract(q.new_json,'$.manual_workflow_v1.target_event_id')=CAST(wf.id AS TEXT))"
    m.FOLLOWED_SQL="EXISTS (SELECT 1 FROM feedback_detail_events wf WHERE wf.issue_id=feedback_issues.id AND json_valid(wf.new_json) AND json_extract(wf.new_json,'$.manual_workflow_v1.workflow_version')=1 AND "+valid+")"
    @contextmanager
    def read_db(self,*,write=False):
        current=MANUAL_DB.get()
        if not write and current is not None and current[0] is self:yield current[1];return
        with original_db(self,write=write) as db:yield db
    def overview(self,token,params=None):
        with self._db() as db:
            marker=MANUAL_DB.set((self,db))
            try:
                result=original_overview(self,token,params)
                if 'handling' not in result:return result
                with self._user(token) as actor:where,values=self._query(params or {},actor,overview=True)
                condition=valid.replace('wf.','e.')
                query="SELECT date(e.created_at,'unixepoch','+8 hours'),COUNT(DISTINCT CASE WHEN "+condition+" THEN e.issue_id END),COUNT(DISTINCT CASE WHEN (json_extract(e.new_json,'$.manual_workflow_v1.action')='resolve' OR (json_extract(e.new_json,'$.manual_workflow_v1.new_status')='resolved' AND json_extract(e.new_json,'$.manual_workflow_v1.old_status')<>'resolved')) THEN e.issue_id END),COUNT(DISTINCT CASE WHEN (json_extract(e.new_json,'$.manual_workflow_v1.action')='close' OR (json_extract(e.new_json,'$.manual_workflow_v1.new_status')='closed' AND json_extract(e.new_json,'$.manual_workflow_v1.old_status')<>'closed')) THEN e.issue_id END) FROM feedback_detail_events e WHERE json_valid(e.new_json) AND e.issue_id IN (SELECT id FROM feedback_issues"+where+") GROUP BY 1"
                days={v['date']:v for v in result['handling']['trend']}
                for day,followed,resolved,closed in db.execute(query,values):
                    if day in days:days[day].update(followed=followed,resolved=resolved,closed=closed)
                result.update(lifecycle_version=1,effective_retraction_version=1);result['handling']['lifecycle_version']=1
                return result
            finally:MANUAL_DB.reset(marker)
    m.events=events;m.dto=dto;cls._db=read_db;cls.handling_mutate=mutate;cls.handling_events=history;cls.overview=overview
    for name in ('issue','issues','handling','handling_operation'):
        original=getattr(cls,name)
        @functools.wraps(original)
        def wrapped(self,*args,_original=original,**kwargs):return dict(_original(self,*args,**kwargs),lifecycle_version=1,effective_retraction_version=1)
        setattr(cls,name,wrapped)
    cls._lifecycle_installed=True
    from data_gateway.manual_feedback_deletion import install as install_manual_deletion
    install_manual_deletion(cls)

def active_effective_retraction_count(db,kind):
    """Read-only downgrade guard. Revocations cannot be erased or silently ignored."""
    if kind=='app':
        rows=db.execute("SELECT new_json FROM handling_events WHERE action='retract_effective'")
        extract=lambda value:value.get('_lifecycle')
        pattern=r'[a-f0-9]{32}'
    elif kind=='manual':
        rows=db.execute("SELECT new_json FROM feedback_detail_events WHERE json_valid(new_json) AND json_extract(new_json,'$.manual_workflow_v1.action')='retract_effective'")
        extract=lambda value:value.get('manual_workflow_v1')
        pattern=r'[0-9]+'
    else:raise RuntimeError('effective_retraction_storage_incompatible:kind')
    total=0
    for row in rows:
        try:value=extract(json.loads(row[0]))
        except (ValueError,TypeError,AttributeError):raise RuntimeError('effective_retraction_storage_incompatible:ledger') from None
        if not isinstance(value,dict) or type(value.get('effective_retraction_version')) is not int or value['effective_retraction_version']!=1 or not isinstance(value.get('target_event_id'),str) or not re.fullmatch(pattern,value['target_event_id']):raise RuntimeError('effective_retraction_storage_incompatible:ledger')
        total+=1
    return total

def main():
    """Optional diagnostic wrapper; source/classification worker entry is unchanged."""
    install_pipeline_class()
    from data_gateway.app_feedback_pipeline.__main__ import main as original
    original()

if __name__=='__main__':main()

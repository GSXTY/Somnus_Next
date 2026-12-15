"""Additive direct-list actions; source evidence/AI modules remain untouched."""
import functools
import json
import re
import uuid

VERSION=1
STATES=('new','in_progress','deferred','resolved','closed')
ACTIONS=('direct_status','direct_assign')

def active(actor):
    actor=dict(actor or {})
    return bool(actor.get('active') and actor.get('role') in ('member','admin'))

def canonical(value):return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False)
def digest(value):
    from hashlib import sha256
    return sha256(canonical(value).encode()).hexdigest()

def augment(value,actor,enabled=True):
    value=dict(value);allowed=bool(enabled and active(actor))
    value['permissions']=dict(value.get('permissions') or {},can_direct_status=allowed,can_direct_assign=allowed)
    value.update(direct_workflow_version=VERSION,allowed_direct_statuses=list(STATES) if allowed else [])
    return value

def validate(body,error,minimum=0,note_limit=2000):
    common={'action','expected_version','expected_source_hash','operation_id'}
    if not isinstance(body,dict) or not common<=set(body):raise error('invalid_handling_request')
    action=body['action']
    if not isinstance(action,str) or action not in ACTIONS:raise error('invalid_handling_request')
    field='status' if action=='direct_status' else 'assignee_id'
    if field not in body or set(body)-common-{field,'note'}:raise error('invalid_handling_request')
    if type(body['expected_version']) is not int or not minimum<=body['expected_version']<=2**53-1 or not isinstance(body['expected_source_hash'],str) or not re.fullmatch('[a-f0-9]{64}',body['expected_source_hash']):raise error('invalid_handling_version')
    if not isinstance(body['operation_id'],str) or not re.fullmatch('[A-Za-z0-9_-]{16,100}',body['operation_id']):raise error('invalid_operation_id')
    note=body.get('note','')
    if not isinstance(note,str) or len(note)>note_limit or any(ord(c)<32 and c not in '\r\n\t' for c in note):raise error('invalid_handling_text')
    try:note.encode('utf-8')
    except UnicodeError:raise error('invalid_handling_text') from None
    if action=='direct_status' and (not isinstance(body['status'],str) or body['status'] not in STATES):raise error('invalid_handling_transition')
    if action=='direct_assign' and body['assignee_id'] is not None and (not isinstance(body['assignee_id'],str) or not re.fullmatch('[a-f0-9]{32}',body['assignee_id'])):raise error('invalid_assignee')
    return note.strip()

def target_fields(body,lookup,error):
    ident=body['assignee_id']
    user=None if ident is None else lookup(ident)
    if ident is not None and (not user or not user.get('active')):raise error('inactive_assignee',409)
    return dict(assignee_id=user['id'] if user else None,assignee_username=user['username'] if user else None,assignee_display_name=user['display_name'] if user else None)

def pipeline_apply(store,db,source,actor,body,lookup):
    from data_gateway.app_feedback_pipeline import handling as h
    error=h.PipelineError;note=validate(body,error,note_limit=4000)
    if not active(actor):raise error('forbidden',403)
    request_hash=digest({'id':source['id'],'body':body});current=store.current(db,source['source_id'])
    prior=db.execute('SELECT request_hash,receipt_json FROM handling_events WHERE actor_id=? AND operation_id=?',(actor['id'],body['operation_id'])).fetchone()
    if prior:
        if prior['request_hash']!=request_hash:raise error('operation_conflict',409)
        return dict(receipt=json.loads(prior['receipt_json']),current=current,duplicate=True)
    if body['expected_source_hash']!=source['current_hash']:raise error('source_changed',409)
    if body['expected_version']!=current['version']:raise error('handling_version_conflict',409)
    old=dict(current);new=dict(current);now=int(store.clock())
    if body['action']=='direct_assign':new.update(target_fields(body,lookup,error))
    else:
        status=body['status']
        if status!=old['status']:
            new.update(status=status,resolution='',closed_reason='',resolved_at=now if status=='resolved' else None,closed_at=now if status=='closed' else None)
    if not any(new[k]!=old[k] for k in h.FIELDS) and not note:raise error('no_handling_change',409)
    new.update(version=old['version']+1,updated_at=now,last_source_hash=source['current_hash'])
    fields=','.join(h.FIELDS);params=','.join('?' for _ in h.FIELDS);updates=','.join(k+'=excluded.'+k for k in h.FIELDS if k!='source_id')
    db.execute('INSERT INTO handling_current('+fields+') VALUES ('+params+') ON CONFLICT(source_id) DO UPDATE SET '+updates,[new[k] for k in h.FIELDS])
    event_id=uuid.uuid4().hex;receipt=dict(operation_id=body['operation_id'],event_id=event_id,applied_version=new['version'])
    db.execute('INSERT INTO handling_events VALUES ('+','.join('?' for _ in range(17))+')',(event_id,source['source_id'],new['version'],actor['id'],actor['username'],actor['display_name'],body['action'],canonical(old),canonical(new),note,'',source['current_hash'],0,now,body['operation_id'],request_hash,canonical(receipt)))
    return dict(receipt=receipt,current=new,duplicate=False)

def roster(accounts,token,error):
    with accounts._db() as db:
        actor=dict(accounts._session(db,token))
        if not active(actor):raise error('forbidden',403)
        users=[dict(row) for row in db.execute('SELECT id,username,display_name,active FROM account_users WHERE active=1 ORDER BY username LIMIT 100')]
    for user in users:user['active']=bool(user['active'])
    return dict(workflow_version=1,direct_workflow_version=VERSION,current_actor={k:actor[k] for k in ('id','username','display_name')},items=users)

def install_pipeline(service):
    from data_gateway.app_feedback_pipeline import handling as h
    cls=type(service)
    if getattr(cls,'_direct_workflow_installed',False):return service
    compatibility_check_pipeline(cls,h.HandlingStore)
    original_apply=h.HandlingStore.apply;original_dto=h.dto;original_meta=cls.workflow_meta
    @functools.wraps(original_apply)
    def apply(self,db,source,actor,body,lookup_account):
        if isinstance(body,dict) and body.get('action') in ACTIONS:return pipeline_apply(self,db,source,actor,body,lookup_account)
        return original_apply(self,db,source,actor,body,lookup_account)
    @functools.wraps(original_dto)
    def dto(current,actor,current_hash,**kwargs):return augment(original_dto(current,actor,current_hash,**kwargs),actor,kwargs.get('enabled',True))
    def meta(actor,available):return dict(original_meta(actor,available),direct_workflow_version=VERSION)
    def assignees(self,token):return roster(self.accounts,token,h.PipelineError)
    h.HandlingStore.apply=apply;h.dto=dto;cls.workflow_meta=staticmethod(meta);cls.assignees=assignees;cls._direct_workflow_installed=True
    from data_gateway.feedback_lifecycle import install_pipeline as install_lifecycle_pipeline
    install_lifecycle_pipeline(service)
    return service

def manual_mutate(store,token,ident,body):
    from data_gateway import manual_feedback_workflow as m
    note=validate(body,m.failure,minimum=1)
    request_hash=digest(dict(id=ident,body=body))
    with store._user(token,with_db=True) as (actor,auth),store._db(write=True) as db:
        actor=dict(actor)
        if not active(actor):raise m.failure('forbidden',403)
        row=m.read_row(store,db,actor,ident);store._active(row)
        for saved in db.execute('SELECT issue_id,new_json FROM feedback_detail_events WHERE actor_id=?',(actor['id'],)):
            try:prior=json.loads(saved['new_json']).get(m.KEY)
            except (ValueError,TypeError,AttributeError):continue
            if isinstance(prior,dict) and prior.get('operation_id')==body['operation_id']:
                if prior.get('request_hash')!=request_hash or saved['issue_id']!=ident:raise m.failure('operation_conflict',409)
                return dict(workflow_version=1,direct_workflow_version=VERSION,receipt=prior['receipt'],handling=m.dto(store,db,row,actor),duplicate=True,current_actor=m.actor_dto(actor))
        if body['expected_source_hash']!=m.source_hash(row):raise m.failure('source_changed',409)
        if body['expected_version']!=row['version']:raise m.failure('handling_version_conflict',409)
        now=int(store.clock());updates={}
        if body['action']=='direct_assign':
            def lookup(ident):
                if auth is not None:
                    found=auth.execute('SELECT id,username,display_name,active FROM account_users WHERE id=?',(ident,)).fetchone()
                    return dict(found) if found else None
                callback=getattr(store,'direct_account_lookup',None)
                if callback is None:raise m.failure('assignee_directory_unavailable',503)
                return callback(ident)
            updates.update(target_fields(body,lookup,m.failure))
        elif body['status']!=row['status']:
            updates.update(status=body['status'],resolution='',status_reason='',resolved_at=now if body['status']=='resolved' else None,closed_at=now if body['status']=='closed' else None)
        updates={k:v for k,v in updates.items() if row[k]!=v}
        if not updates and not note:raise m.failure('no_handling_change',409)
        changes={k:{'from':row[k],'to':v} for k,v in updates.items()};updates['updated_at']=now
        db.execute('UPDATE feedback_issues SET '+','.join(k+'=?' for k in updates)+',version=version+1 WHERE id=?',(*updates.values(),ident))
        current=db.execute('SELECT * FROM feedback_issues WHERE id=?',(ident,)).fetchone()
        event=dict(workflow_version=1,direct_workflow_version=VERSION,operation_id=body['operation_id'],request_hash=request_hash,version=current['version'],action=body['action'],actor=m.actor_dto(actor),old_status=row['status'],new_status=current['status'],note=note,reason='',resolution='',closed_reason='',source_hash=m.source_hash(row),meaningful=False,changes=changes)
        if row['resolution'] or row['status_reason']:event['legacy_baseline']={k:row[k] for k in ('status','resolution','status_reason','resolved_at','closed_at','notes')}
        inserted=db.execute('INSERT INTO feedback_detail_events(issue_id,actor_id,old_json,new_json,created_at) VALUES (?,?,?,?,?)',(ident,actor['id'],'{}',canonical({m.KEY:event}),now))
        receipt=dict(operation_id=body['operation_id'],event_id=str(inserted.lastrowid),applied_version=current['version']);event['receipt']=receipt
        db.execute('UPDATE feedback_detail_events SET new_json=? WHERE id=?',(canonical({m.KEY:event}),inserted.lastrowid))
        return dict(workflow_version=1,direct_workflow_version=VERSION,receipt=receipt,handling=m.dto(store,db,current,actor),duplicate=False,current_actor=m.actor_dto(actor))

def install_manual(cls):
    from data_gateway import manual_feedback_workflow as m
    if getattr(cls,'_direct_workflow_installed',False):return
    m.compatibility_check(cls)
    original_dto=m.dto;original_mutate=cls.handling_mutate
    @functools.wraps(original_dto)
    def dto(store,db,row,user):return augment(original_dto(store,db,row,user),user,not row['withdrawn'])
    @functools.wraps(original_mutate)
    def mutate(self,token,ident,body):
        if isinstance(body,dict) and body.get('action') in ACTIONS:return manual_mutate(self,token,ident,body)
        return original_mutate(self,token,ident,body)
    m.dto=dto;cls.handling_mutate=mutate
    for name in ('overview','issues','issue','handling','handling_events','handling_operation','assignees'):
        original=getattr(cls,name)
        @functools.wraps(original)
        def wrapped(self,*args,_original=original,**kwargs):return dict(_original(self,*args,**kwargs),direct_workflow_version=VERSION)
        setattr(cls,name,wrapped)
    cls._direct_workflow_installed=True
    from data_gateway.feedback_lifecycle import install_manual as install_lifecycle_manual
    install_lifecycle_manual(cls)

def compatibility_check_pipeline(service_cls,store_cls):
    import inspect
    expected={service_cls:('workflow_meta','assignees','handling_mutate','account_info'),store_cls:('apply','current','db')}
    for cls,names in expected.items():
        for name in names:
            if not callable(getattr(cls,name,None)):raise RuntimeError('direct_workflow_source_incompatible:'+name)
    if not {'db','source','actor','body','lookup_account'}<=set(inspect.signature(store_cls.apply).parameters):raise RuntimeError('direct_workflow_source_incompatible:apply')
    return dict(direct_workflow_version=VERSION,supported=True)

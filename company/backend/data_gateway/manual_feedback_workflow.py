"""Manual feedback workflow; current legacy rows and atomic namespaced audit."""
import hashlib
import json
import re
import uuid
from datetime import datetime,timedelta

KEY='manual_workflow_v1'
STATUSES=('new','in_progress','deferred','resolved','closed')
OPEN=('new','in_progress','deferred')
PRIORITIES=('P0','P1','P2','P3')
MEANINGFUL=('claim','start','follow_up','defer','resolve','close','reopen')
CLOSED=('duplicate','not_an_issue','cannot_reproduce','other')

def canonical(value):return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False)
def digest(value):return hashlib.sha256(canonical(value).encode()).hexdigest()
def failure(code='invalid_handling_request',status=400):
    from data_gateway.feedback import fail
    return fail(code,code,status)
def text(value,limit=2000,required=False):
    if not isinstance(value,str) or len(value)>limit or any(ord(c)<32 and c not in '\r\n\t' for c in value):raise failure('invalid_handling_text')
    value=value.strip()
    if required and not value:raise failure('invalid_handling_text')
    return value

def source_hash(row):
    return digest({k:row[k] for k in ('title','summary','raw_text','structured_json','source_name','source_record_json')})

def actor_dto(user):return {k:user[k] for k in ('id','username','display_name')}

def metric_date_expression(params=None):
    """Use the selected date basis without manufacturing unknown feedback dates."""
    basis=(params or {}).get('date_basis','created')
    return 'feedback_date' if basis=='feedback' else "date(created_at,'unixepoch','+8 hours')"

def events(db,ident):
    result=[]
    for row in db.execute('SELECT id,actor_id,new_json,created_at FROM feedback_detail_events WHERE issue_id=? ORDER BY id',(ident,)):
        try:item=json.loads(row['new_json']).get(KEY)
        except (ValueError,TypeError,AttributeError):continue
        if isinstance(item,dict) and item.get('workflow_version')==1 and item.get('operation_id') and isinstance(item.get('actor'),dict) and item['actor'].get('id')==row['actor_id']:
            result.append(dict(item,id=str(row['id']),created_at=row['created_at']))
    return result

def permissions(row,user):
    user=dict(user)
    active=user.get('active',True) and not row['withdrawn'];admin=active and user.get('role')=='admin';own=active and row['assignee_id']==user['id'];manage=bool(admin or own);terminal=row['status'] in ('resolved','closed')
    return dict(can_claim=bool(active and not row['assignee_id'] and row['status'] in OPEN),can_note=manage,can_transition=bool(manage and not terminal),can_assign=bool(admin),can_priority=manage,can_reopen=bool(manage and terminal))

def dto(store,db,row,user):
    user=dict(user)
    history=events(db,row['id']);last=history[-1] if history else None;meaningful=[e for e in history if e.get('meaningful') is True]
    assignee=None
    if row['assignee_id']:
        assignee=dict(id=row['assignee_id'],username=row['assignee_username'] or '',display_name=row['assignee_display_name'] or '',active=False)
        if row['assignee_id']==user['id']:assignee.update(active=bool(user.get('active',True)))
        elif hasattr(store.accounts,'_db'):
            with store.accounts._db() as account_db:
                found=account_db.execute('SELECT id,username,display_name,active FROM account_users WHERE id=?',(row['assignee_id'],)).fetchone()
                if found:assignee.update(dict(found));assignee['active']=bool(assignee['active'])
    rights=permissions(row,user)
    return dict(status=row['status'],version=row['version'],recorded=bool(history),priority=row['priority'],priority_explicit=any('priority' in e.get('changes',{}) for e in history) or row['priority']!='P2',assignee=assignee,updated_at=row['updated_at'],first_followed_at=meaningful[0]['created_at'] if meaningful else None,last_followup_at=meaningful[-1]['created_at'] if meaningful else None,last_followup_preview=(meaningful[-1].get('note') or meaningful[-1].get('resolution') or meaningful[-1].get('reason') or '')[:240] if meaningful else '',resolved_at=row['resolved_at'],closed_at=row['closed_at'],resolution=row['resolution'],closed_reason=next((e.get('closed_reason','') for e in reversed(history) if e.get('action')=='close'),'') if row['status']=='closed' else '',source_updated=bool(last and last.get('source_hash')!=source_hash(row)),permissions=rights,allowed_statuses=[s for s in STATUSES if s!=row['status']] if rights['can_transition'] else [],coverage_basis='workflow_v1_events_only',legacy_status_reason=row['status_reason'])

def read_row(store,db,user,ident):
    row=db.execute('SELECT * FROM feedback_issues WHERE id=?',(store._ident(ident),)).fetchone()
    if row is None:raise failure('not_found',404)
    store._visible(row,user)
    if row['source']=='mobile_app':raise failure('source_scope_not_supported',409)
    return row

def handling(self,token,ident):
    with self._user(token) as user,self._db() as db:
        row=read_row(self,db,user,ident)
        return dict(workflow_version=1,handling_supported=True,current_actor=actor_dto(user),source=dict(source_hash=source_hash(row)),handling=dto(self,db,row,user))

def operation(self,token,ident,operation_id):
    if not isinstance(operation_id,str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,100}',operation_id):raise failure('invalid_operation_id')
    with self._user(token) as user,self._db() as db:
        row=read_row(self,db,user,ident)
        for event in events(db,ident):
            if event['actor']['id']==user['id'] and event['operation_id']==operation_id:return dict(workflow_version=1,receipt=event['receipt'],handling=dto(self,db,row,user),duplicate=True,current_actor=actor_dto(user))
        raise failure('not_found',404)

def history(self,token,ident,params=None):
    params=params or {}
    if set(params)-{'offset','limit'}:raise failure()
    try:
        offset=int(params.get('offset',0));limit=int(params.get('limit',10))
        if not 0<=offset<=20000 or not 1<=limit<=10:raise ValueError
    except (ValueError,TypeError):raise failure() from None
    with self._user(token) as user,self._db() as db:
        read_row(self,db,user,ident);rows=events(db,ident)[::-1];items=[]
        public=('id','version','action','actor','old_status','new_status','note','reason','resolution','closed_reason','operation_id','source_hash','meaningful','created_at','changes','legacy_baseline')
        used=1024
        for event in rows[offset:offset+limit]:
            item={k:event.get(k) for k in public};size=len(canonical(item).encode('utf-8'))
            if items and used+size>96000:break
            if size>95000:raise failure('workflow_event_too_large',413)
            items.append(item);used+=size

        return dict(workflow_version=1,id=ident,total=len(rows),offset=offset,limit=limit,items=items,coverage_basis='workflow_v1_events_only',legacy_history_preserved=True)

def mutate(self,token,ident,body):
    common={'action','expected_version','expected_source_hash','operation_id'}
    extra={'claim':{'note'},'assign':{'assignee_id','note'},'update':{'status','priority','note','reason','resolution','closed_reason'},'follow_up':{'note'},'reopen':{'reason','note'}}
    if not isinstance(body,dict) or not common<=set(body):raise failure()
    action=body['action']
    if not isinstance(action,str) or action not in extra or set(body)-common-extra[action]:raise failure()
    op=body['operation_id']
    if not isinstance(op,str) or not re.fullmatch('[A-Za-z0-9_-]{16,100}',op):raise failure('invalid_operation_id')
    if type(body['expected_version']) is not int or not 1<=body['expected_version']<=2**53-1 or not isinstance(body['expected_source_hash'],str) or not re.fullmatch('[a-f0-9]{64}',body['expected_source_hash']):raise failure('invalid_handling_version')
    request_hash=digest(dict(id=ident,body=body))
    with self._user(token,with_db=True) as (user,account_db),self._db(write=True) as db:
        row=read_row(self,db,user,ident);self._active(row)
        # Actor-global idempotency lives in the same transaction as all current fields.
        for saved in db.execute('SELECT issue_id,new_json FROM feedback_detail_events WHERE actor_id=?',(user['id'],)):
            try:prior=json.loads(saved['new_json']).get(KEY)
            except (ValueError,TypeError,AttributeError):continue
            if isinstance(prior,dict) and prior.get('operation_id')==op:
                if prior.get('request_hash')!=request_hash or saved['issue_id']!=ident:raise failure('operation_conflict',409)
                return dict(workflow_version=1,receipt=prior['receipt'],handling=dto(self,db,row,user),duplicate=True,current_actor=actor_dto(user))
        if body['expected_source_hash']!=source_hash(row):raise failure('source_changed',409)
        if body['expected_version']!=row['version']:raise failure('handling_version_conflict',409)
        rights=permissions(row,user);updates={};event_action=action
        note=text(body.get('note',''),2000);reason=text(body.get('reason',''),1000);resolution='';closed_reason=''
        if action=='claim':
            if not rights['can_claim']:raise failure('claim_not_available',409)
            updates.update(status='in_progress',assignee_id=user['id'],assignee_username=user['username'],assignee_display_name=user['display_name'])
        elif action=='assign':
            if not rights['can_assign']:raise failure('forbidden',403)
            if 'assignee_id' not in body:raise failure('invalid_assignee')
            assigned=self._assignee(body['assignee_id'],account_db)
            updates.update(assignee_id=assigned['id'] if assigned else None,assignee_username=assigned['username'] if assigned else None,assignee_display_name=assigned['display_name'] if assigned else None)
        elif action=='follow_up':
            if not rights['can_note']:raise failure('forbidden',403)
            note=text(body.get('note',''),2000,True)
        elif action=='reopen':
            if not rights['can_reopen']:raise failure('invalid_handling_transition',409)
            reason=text(body.get('reason',''),1000,True)
            updates.update(status='in_progress',resolution='',status_reason='',resolved_at=None,closed_at=None)
        else:
            if not rights['can_note']:raise failure('forbidden',403)
            if 'priority' in body:
                if not isinstance(body['priority'],str) or body['priority'] not in PRIORITIES:raise failure('invalid_priority')
                updates['priority']=body['priority']
            if 'status' in body and body['status']!=row['status']:
                status=body['status']
                if not isinstance(status,str) or status not in STATUSES or not rights['can_transition']:raise failure('invalid_handling_transition',409)
                if status in ('new','deferred','closed'):reason=text(body.get('reason',''),1000,True)
                updates.update(status=status,status_reason=reason,resolved_at=None,closed_at=None,resolution='')
                event_action={'new':'return_to_new','in_progress':'start','deferred':'defer','resolved':'resolve','closed':'close'}[status]
                if status=='resolved':resolution=text(body.get('resolution',''),2000,True);updates['resolution']=resolution
                if status=='closed':
                    closed_reason=body.get('closed_reason')
                    if not isinstance(closed_reason,str) or closed_reason not in CLOSED:raise failure('invalid_closed_reason')
            else:event_action='priority' if 'priority' in body else 'follow_up' if note else 'priority'
        now=int(self.clock());meaningful=event_action in MEANINGFUL
        updates={k:v for k,v in updates.items() if row[k]!=v}
        if not updates and not note:raise failure('no_handling_change',409)
        if updates.get('status')=='resolved':updates['resolved_at']=now
        if updates.get('status')=='closed':updates['closed_at']=now
        before={k:row[k] for k in updates};updates['updated_at']=now
        legacy_baseline=None
        if not events(db,ident) and row['status'] in ('resolved','closed','deferred'):
            legacy_baseline={k:row[k] for k in ('status','resolution','status_reason','resolved_at','closed_at','notes')}

        db.execute('UPDATE feedback_issues SET '+','.join(k+'=?' for k in updates)+',version=version+1 WHERE id=?',(*updates.values(),ident))
        # Revision trigger takes OLD.version+1 for tracked changes; explicit increment
        # also advances pure comments, exactly once in either case.
        current=db.execute('SELECT * FROM feedback_issues WHERE id=?',(ident,)).fetchone()
        event=dict(workflow_version=1,operation_id=op,request_hash=request_hash,version=current['version'],action=event_action,actor=actor_dto(user),old_status=row['status'],new_status=current['status'],note=note,reason=reason,resolution=resolution,closed_reason=closed_reason,source_hash=source_hash(row),meaningful=meaningful,changes={k:dict(from_=before.get(k),to=v) for k,v in updates.items() if k!='updated_at'})
        if legacy_baseline is not None:event['legacy_baseline']=legacy_baseline
        # Never repeat customer text/full records in a workflow event.
        event['changes']={k:{'from':v['from_'],'to':v['to']} for k,v in event['changes'].items()}
        inserted=db.execute('INSERT INTO feedback_detail_events(issue_id,actor_id,old_json,new_json,created_at) VALUES (?,?,?,?,?)',(ident,user['id'],'{}',canonical({KEY:event}),now))
        receipt=dict(operation_id=op,event_id=str(inserted.lastrowid),applied_version=current['version']);event['receipt']=receipt
        db.execute('UPDATE feedback_detail_events SET new_json=? WHERE id=?',(canonical({KEY:event}),inserted.lastrowid))
        return dict(workflow_version=1,receipt=receipt,handling=dto(self,db,current,user),duplicate=False,current_actor=actor_dto(user))

FOLLOWED_SQL="EXISTS (SELECT 1 FROM feedback_detail_events wf WHERE wf.issue_id=feedback_issues.id AND json_valid(wf.new_json) AND json_extract(wf.new_json,'$.manual_workflow_v1.workflow_version')=1 AND json_extract(wf.new_json,'$.manual_workflow_v1.meaningful')=1)"

REQUIRED_METHODS={
    '_db':('write',),'_user':('token','with_db'),
    '_query':('params','user','overview','include_time'),'_dto':('row','user','brief'),
    '_ident':('value',),'_active':('row',),'_visible':('row','user'),
    '_counts':('db','where','values'),'_assignee':('ident','db'),
    'create':('token','body'),'issue':('token','ident','raw'),'issues':('token','params'),
    'overview':('token','params'),'manage':('token','ident','body','require_version'),
    'bulk':('token','body','require_version'),'edit':('token','ident','body','require_version'),
    'set_status':('token','ident','status'),'assignees':('token',),
}
REQUIRED_TABLES=frozenset(('feedback_issues','feedback_events','feedback_reports','feedback_attachments','feedback_detail_events','feedback_source_revisions','feedback_app_sync','feedback_options','feedback_bulk_requests'))
REQUIRED_COLUMNS={
    'feedback_issues':('id','owner_id','owner_username','owner_display_name','source','withdrawn','archived','title','summary','raw_text','source_name','source_record_json','structured_json','version','status','priority','assignee_id','assignee_username','assignee_display_name','updated_at','created_at','feedback_date','resolved_at','closed_at','resolution','status_reason','notes','module','product'),
    'feedback_detail_events':('id','issue_id','actor_id','old_json','new_json','created_at'),
}

REVISION_FIELDS=('title','summary','product','category','status','priority','assignee_id','assignee_username','assignee_display_name','archived','withdrawn','status_reason','resolved_at','closed_at','notes','resolution','feedback_date','firmware_version','issue_type','module','user_uid','customer_tier','structured_json','raw_text','source_record_json')

def compatibility_check(cls):
    """Pure required manual capabilities; App-only organize is not a dependency."""
    import inspect
    missing=[]
    for name,params in REQUIRED_METHODS.items():
        method=getattr(cls,name,None)
        if not callable(method) or any(p not in inspect.signature(method).parameters for p in params):missing.append(name)
    if missing:raise RuntimeError('manual_workflow_source_incompatible:'+','.join(sorted(missing)))
    return {'supported':True,'schema_version':8,'workflow_version':1}

def storage_compatibility(db):
    """Read-only schema/columns/revision-guard check, no implicit migration."""
    if db.execute('PRAGMA user_version').fetchone()[0]!=8:raise RuntimeError('manual_workflow_schema_incompatible')
    tables={r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
    if tables!=REQUIRED_TABLES:raise RuntimeError('manual_workflow_tables_incompatible')
    for table,columns in REQUIRED_COLUMNS.items():
        actual={r[1] for r in db.execute('PRAGMA table_info('+table+')')}
        needed=set(columns)|(set(REVISION_FIELDS) if table=='feedback_issues' else set())
        if not needed<=actual:raise RuntimeError('manual_workflow_columns_incompatible:'+table+':'+','.join(sorted(needed-actual)))
    trigger=db.execute("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='feedback_issue_revision' AND tbl_name='feedback_issues'").fetchone()
    sql=re.sub(r'\s+','',trigger[0].lower()) if trigger and trigger[0] else ''
    match=re.search(r'afterupdateof(.*?)onfeedback_issues',sql)
    declared=set(match[1].split(',')) if match else set()
    missing=set(REVISION_FIELDS)-declared
    if missing:raise RuntimeError('manual_workflow_revision_guard_incompatible:feedback_issue_revision:'+','.join(sorted(missing)))
    if 'version=old.version+1' not in sql or 'whereid=new.id' not in sql or any('new.'+field+'isnotold.'+field not in sql for field in REVISION_FIELDS):raise RuntimeError('manual_workflow_revision_guard_incompatible:feedback_issue_revision')
    return {'supported':True,'schema_version':8,'workflow_version':1}

def install(cls):
    """Additive compatibility hook; no migration or data rewrite at import."""
    if getattr(cls,'_manual_workflow_installed',False):return
    compatibility_check(cls)
    originals={name:getattr(cls,name) for name in REQUIRED_METHODS}
    cls._manual_workflow_installed=True
    cls.handling=handling;cls.handling_mutate=mutate;cls.handling_events=history;cls.handling_operation=operation
    old_query=cls._query
    def query(self,params,user=None,**kwargs):
        clean=dict(params);manual_scope=clean.pop('source_group',None);status=clean.pop('handling_status',None);followed=clean.pop('followed',None);backlog=clean.pop('backlog',None);assigned=clean.pop('assignee_id',None);priority=clean.pop('priority',None);oldstatus=clean.pop('status',None);search=clean.pop('q',None);group=clean.pop('status_group',None)
        if manual_scope not in (None,'manual','mobile_app'):raise failure()
        if manual_scope=='mobile_app':clean['source_group']=manual_scope
        where,values=old_query(self,clean,user,**kwargs)
        if manual_scope=='manual':where+=" AND source<>'mobile_app'"

        if group is not None:
            if oldstatus is not None or group not in ('active','finished','open'):raise failure()
            where+=" AND "+("status IN ('new','in_progress')" if group=='active' else "status IN ('resolved','closed')" if group=='finished' else "status IN ('new','in_progress','deferred')")
        if oldstatus is not None:
            if not isinstance(oldstatus,str) or oldstatus not in STATUSES:raise failure()
            where+=' AND status=?';values.append(oldstatus)
        if search is not None:
            term=text(search,64,True).replace('\\','\\\\').replace('%','\\%').replace('_','\\_')
            where+=" AND (title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR product LIKE ? ESCAPE '\\' OR json_extract(structured_json,'$.description') LIKE ? ESCAPE '\\')";values.extend(['%'+term+'%']*4)
        if assigned is not None:
            if assigned=='unassigned':where+=' AND assignee_id IS NULL'
            else:
                if assigned=='me':
                    if not user:raise failure()
                    assigned=user['id']
                self._ident(assigned);where+=' AND assignee_id=?';values.append(assigned)
        if priority is not None:
            if priority=='high':where+=" AND priority IN ('P0','P1') AND status NOT IN ('resolved','closed')"
            elif isinstance(priority,str) and priority in PRIORITIES:where+=' AND priority=?';values.append(priority)
            else:raise failure()
        if status is not None:
            if status=='open':where+=" AND status IN ('new','in_progress','deferred')"
            elif isinstance(status,str) and status in STATUSES:where+=' AND status=?';values.append(status)
            else:raise failure()
        if followed is not None:
            if followed not in ('yes','no'):raise failure()
            where+=' AND '+('' if followed=='yes' else 'NOT ')+FOLLOWED_SQL
        if backlog is not None:
            if backlog not in ('older7','older30'):raise failure()
            from data_gateway.feedback import SHANGHAI
            before=(datetime.fromtimestamp(self.clock(),SHANGHAI).date()-timedelta(days=7 if backlog=='older7' else 30)).isoformat()
            where+=" AND status IN ('new','in_progress','deferred') AND "+metric_date_expression(params)+'<?';values.append(before)
        return where,values
    cls._query=query
    def enrich(self,token,result):
        with self._user(token) as user,self._db() as db:
            candidates=([result['issue']] if 'issue' in result else result.get('items',[]))
            for item in candidates:
                if not isinstance(item,dict) or item.get('source')=='mobile_app' or 'id' not in item:continue
                row=read_row(self,db,user,item['id']);item.update(handling=dto(self,db,row,user),source_hash=source_hash(row),workflow_version=1,handling_supported=True);item['can_update_status']=item['handling']['permissions']['can_transition'];item['can_update_processing']=item['handling']['permissions']['can_note']
            result.update(workflow_version=1,handling_supported=True,current_actor=actor_dto(user))
        return result
    for method in ('issue','issues'):
        original=getattr(cls,method)
        def wrapped(self,token,*args,_original=original,_method=method,**kwargs):
            result=_original(self,token,*args,**kwargs)
            request_params=(args[0] if args else kwargs.get('params')) if _method=='issues' else None
            if isinstance(request_params,dict) and request_params.get('source_group')=='manual':result.update(source_group='manual',source_scoping_supported=True)
            return result if kwargs.get('raw') else enrich(self,token,result)
        setattr(cls,method,wrapped)
    original_overview=cls.overview
    def overview(self,token,params=None):
        result=original_overview(self,token,params)
        if (params or {}).get('source_group')=='mobile_app':return result
        if (params or {}).get('source_group')=='manual':result.update(source_group='manual',source_scoping_supported=True)
        with self._user(token) as user,self._db() as db:
            where,values=self._query(params or {},user,overview=True);total=result['counts']['total']
            counts=self._counts(db,where,values);total=counts['total']
            counts['unassigned']=db.execute('SELECT COUNT(*) FROM feedback_issues'+where+' AND assignee_id IS NULL',values).fetchone()[0]
            counts['followed']=db.execute('SELECT COUNT(*) FROM feedback_issues'+where+' AND '+FOLLOWED_SQL,values).fetchone()[0]
            ratios={k:dict(value=counts[k]/total if total else None,numerator=counts[k],denominator=total) for k in ('resolved','in_progress','followed')}
            from data_gateway.feedback import SHANGHAI
            today=datetime.fromtimestamp(self.clock(),SHANGHAI).date();date_expr=metric_date_expression(params)
            def count(extra,more=()):return db.execute('SELECT COUNT(*) FROM feedback_issues'+where+' AND '+extra,[*values,*more]).fetchone()[0]
            backlog=dict(open=counts['new']+counts['in_progress']+counts['deferred'],unassigned_open=count("assignee_id IS NULL AND status IN ('new','in_progress','deferred')"),older7=count("status IN ('new','in_progress','deferred') AND "+date_expr+'<?',[(today-timedelta(days=7)).isoformat()]),older30=count("status IN ('new','in_progress','deferred') AND "+date_expr+'<?',[(today-timedelta(days=30)).isoformat()]))
            start=db.execute("SELECT MIN(created_at) FROM feedback_detail_events WHERE json_valid(new_json) AND json_extract(new_json,'$.manual_workflow_v1.workflow_version')=1").fetchone()[0]
            from data_gateway.feedback import PUBLIC_COLUMNS
            pending=[]
            for item in db.execute('SELECT '+PUBLIC_COLUMNS+' FROM feedback_issues'+where+" AND source<>'mobile_app' AND status IN ('new','in_progress','deferred') ORDER BY priority,"+date_expr+' IS NULL,'+date_expr+',id LIMIT 5',values):
                # Preserve the established native reader's structural contract,
                # while projecting only public navigation metadata.  Never copy
                # customer/original/processing text from the list/detail DTO.
                value=self._dto(item,user)
                preview={key:value[key] for key in ('id','version','title','summary','category','product','source',
                         'status','classification','created_at','updated_at','author','priority','assignee',
                         'archived','has_raw','attachment_count','resolved_at')}
                preview.update(can_view_raw=False,can_update_status=False,can_manage=False)
                full=read_row(self,db,user,item['id']);handling_preview=dto(self,db,full,user)
                for key in ('resolution','closed_reason','last_followup_preview','legacy_status_reason'):
                    handling_preview[key]=''
                handling_preview['permissions']={key:False for key in handling_preview['permissions']}
                handling_preview['allowed_statuses']=[]
                preview.update(handling=handling_preview,workflow_version=1,handling_supported=True)
                legacy=value.get('legacy_source')
                if isinstance(legacy,dict) and isinstance(legacy.get('source_id'),str):
                    preview['legacy_source']=dict(source_id=legacy['source_id'],reporter_label='',assignee_label='',
                                                  completion_provenance='legacy_recorded_unverified',recorded_resolved_at='')
                pending.append(preview)
            daily={}
            for day,followed,resolved,closed in db.execute("SELECT date(e.created_at,'unixepoch','+8 hours'),COUNT(DISTINCT e.issue_id),COUNT(DISTINCT CASE WHEN json_extract(e.new_json,'$.manual_workflow_v1.action')='resolve' THEN e.issue_id END),COUNT(DISTINCT CASE WHEN json_extract(e.new_json,'$.manual_workflow_v1.action')='close' THEN e.issue_id END) FROM feedback_detail_events e WHERE json_valid(e.new_json) AND json_extract(e.new_json,'$.manual_workflow_v1.meaningful')=1 AND e.issue_id IN (SELECT id FROM feedback_issues"+where+") AND e.created_at>=? GROUP BY 1",[*values,int(datetime.combine(today-timedelta(days=13),datetime.min.time(),SHANGHAI).timestamp())]):
                daily[day]=dict(followed=followed,resolved=resolved,closed=closed)
            trend=[dict(date=(today-timedelta(days=i)).isoformat(),**daily.get((today-timedelta(days=i)).isoformat(),dict(followed=0,resolved=0,closed=0))) for i in range(13,-1,-1)]
            result.update(workflow_version=1,handling_supported=True,current_actor=actor_dto(user),handling=dict(counts=counts,ratios=ratios,status_distribution=[dict(status=s,count=counts[s],share=counts[s]/total if total else None) for s in STATUSES],backlog=backlog,recent7_new=count(date_expr+'>=? AND '+date_expr+'<=?',[(today-timedelta(days=6)).isoformat(),today.isoformat()]),coverage_basis='workflow_v1_events_only',coverage_since=start,trend=trend,top_pending=pending))
        return result
    from contextvars import ContextVar
    from contextlib import contextmanager
    snapshot=ContextVar('manual_workflow_overview_snapshot',default=None)
    original_db=cls._db
    @contextmanager
    def read_db(self,*,write=False):
        current=snapshot.get()
        if not write and current is not None and current[0] is self:
            yield current[1];return
        with original_db(self,write=write) as db:yield db
    cls._db=read_db
    def overview_snapshot(self,token,params=None):
        with self._db() as db:
            binding=snapshot.set((self,db))
            try:return overview(self,token,params)
            finally:snapshot.reset(binding)
    cls.overview=overview_snapshot
    original_create=cls.create
    def create(self,token,body):
        if isinstance(body,dict) and (body.get('status','new')!='new' or any(body.get(k) for k in ('resolution','reason','resolved_at','closed_at','notes','assignee_id'))):raise failure('workflow_upgrade_required',409)
        return original_create(self,token,body)
    cls.create=create
    # Old processing channels stay read-compatible, but cannot bypass the new
    # actor/receipt/reason protocol. Source edits and archive remain independent.
    def blocked_status(self,*args,**kwargs):raise failure('workflow_upgrade_required',409)
    cls.set_status=blocked_status
    original_manage=cls.manage
    def manage(self,token,ident,body,**kwargs):
        if isinstance(body,dict) and set(body)&{'assignee_id','priority'}:raise failure('workflow_upgrade_required',409)
        return original_manage(self,token,ident,body,**kwargs)
    cls.manage=manage
    original_bulk=cls.bulk
    def bulk(self,token,body,**kwargs):
        if isinstance(body,dict) and body.get('action') in ('status','assign','priority'):raise failure('workflow_upgrade_required',409)
        return original_bulk(self,token,body,**kwargs)
    cls.bulk=bulk
    original_edit=cls.edit
    def edit(self,token,ident,body,**kwargs):
        if isinstance(body,dict) and set(body)&{'notes','resolution'}:raise failure('workflow_upgrade_required',409)
        return original_edit(self,token,ident,body,**kwargs)
    cls.edit=edit
    def assignees(self,token):
        with self.accounts._db() as account_db:
            self.accounts._session(account_db,token)
            result=[dict(row) for row in account_db.execute('SELECT id,username,display_name,active FROM account_users WHERE active=1 ORDER BY username LIMIT 100')]
            for item in result:item['active']=bool(item['active'])
            return {'items':result}
    cls.assignees=assignees
    # Preserve public method signatures for repeat preflight after additive hooks.
    for name,original in originals.items():
        replacement=getattr(cls,name)
        if replacement is not original:replacement.__wrapped__=original

def manual_method(path,method):
    root=r'/api/feedback/issues/[a-f0-9]{32}/handling'
    if re.fullmatch(root,path):return method in ('GET','POST')
    return method=='GET' and bool(re.fullmatch(root+r'/(?:events|operations/[A-Za-z0-9_-]{16,100})',path))

def register_routes(router,feedback):
    from fastapi import Request
    from starlette.concurrency import run_in_threadpool
    from data_gateway.account_routes import bearer
    from data_gateway.accounts import AccountError
    from data_gateway.feedback_routes import packet
    async def run(request,ident,operation,operation_id=None):
        try:
            token=bearer(request);await run_in_threadpool(feedback.accounts.me,token)
            pairs=list(request.query_params.multi_items());query=dict(pairs)
            if len(query)!=len(pairs):raise failure()
            if request.method=='POST':
                if query or request.headers.get('content-type','').partition(';')[0].strip().lower()!='application/json':raise failure()
                raw=bytearray()
                async for chunk in request.stream():
                    if len(raw)+len(chunk)>32768:raise failure('request_too_large',413)
                    raw.extend(chunk)
                try:body=json.loads(raw)
                except (ValueError,UnicodeError,RecursionError):raise failure() from None
                result=await run_in_threadpool(feedback.handling_mutate,token,ident,body)
            elif operation=='events':result=await run_in_threadpool(feedback.handling_events,token,ident,query)
            elif operation=='operation':
                if query:raise failure()
                result=await run_in_threadpool(feedback.handling_operation,token,ident,operation_id)
            else:
                if query:raise failure()
                result=await run_in_threadpool(feedback.handling,token,ident)
            return packet(result)
        except AccountError as error:return packet({'error':{'code':error.code,'message':error.message}},error.status)
    @router.get('/issues/{ident}/handling')
    async def get_handling(ident:str,request:Request):return await run(request,ident,'read')
    @router.post('/issues/{ident}/handling')
    async def post_handling(ident:str,request:Request):return await run(request,ident,'write')
    @router.get('/issues/{ident}/handling/events')
    async def get_events(ident:str,request:Request):return await run(request,ident,'events')
    @router.get('/issues/{ident}/handling/operations/{operation_id}')
    async def get_operation(ident:str,operation_id:str,request:Request):return await run(request,ident,'operation',operation_id)

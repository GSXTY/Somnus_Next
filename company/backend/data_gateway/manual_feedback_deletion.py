"""Independent manual soft deletion; no schema or source/result mutation."""
from contextlib import contextmanager
from contextvars import ContextVar
import functools
import json
import re
from data_gateway import direct_feedback_workflow as util

KEY='manual_deletion_v1'
VERSION=1
CONTEXT=ContextVar('manual_deletion_transaction',default=None)
DELETED_SQL="COALESCE((SELECT json_extract(d.new_json,'$.manual_deletion_v1.deleted') FROM feedback_detail_events d WHERE d.issue_id=feedback_issues.id AND json_valid(d.new_json) AND json_extract(d.new_json,'$.manual_deletion_v1.version')=1 ORDER BY d.id DESC LIMIT 1),0)=1"
DIRECT_READ=re.compile(r'\bFROM feedback_issues WHERE withdrawn=0\b')

def fail(code='invalid_deletion_request',status=400):
    from data_gateway.feedback import fail as original
    return original(code,code,status)

def state(db,ident):
    row=db.execute("SELECT id,new_json,created_at FROM feedback_detail_events WHERE issue_id=? AND json_valid(new_json) AND json_type(new_json,'$.manual_deletion_v1') IS NOT NULL ORDER BY id DESC LIMIT 1",(ident,)).fetchone()
    if row is None:return dict(deleted=False,deleted_at=None,deleted_by=None)
    value=json.loads(row['new_json'])[KEY]
    if not isinstance(value,dict) or value.get('version')!=1 or type(value.get('deleted')) is not bool:raise fail('deletion_storage_incompatible',503)
    return dict(deleted=value['deleted'],deleted_at=row['created_at'] if value['deleted'] else None,deleted_by=value['actor'] if value['deleted'] else None)

def active_deleted_count(db):
    """Pure read guard shared with upgrade/rollback tools; never restores old DB."""
    validate_ledger(db)
    return db.execute("SELECT COUNT(*) FROM feedback_issues WHERE source<>'mobile_app' AND ("+DELETED_SQL+")").fetchone()[0]

def validate_ledger(db):
    for saved in db.execute("SELECT new_json FROM feedback_detail_events WHERE json_valid(new_json) AND json_type(new_json,'$.manual_deletion_v1') IS NOT NULL"):
        value=json.loads(saved[0])[KEY]
        if not isinstance(value,dict) or value.get('version')!=1 or type(value.get('deleted')) is not bool:raise fail('deletion_storage_incompatible',503)
    return True

def info(row,user,db):
    user=dict(user);current=state(db,row['id']) if row['source']!='mobile_app' else dict(deleted=False,deleted_at=None,deleted_by=None)
    active=util.active(user);allowed=row['source']!='mobile_app';admin=active and user.get('role')=='admin'
    return dict(current,deletion_version=1,can_delete=bool(allowed and active and not current['deleted'] and (admin or row['owner_id']==user['id'])),can_restore=bool(allowed and admin and current['deleted']))

def visible(row,user,db):
    if row['source']!='mobile_app' and state(db,row['id'])['deleted'] and user['role']!='admin' and row['owner_id']!=user['id']:raise fail('not_found',404)

def live(row,db):
    if row['source']!='mobile_app' and state(db,row['id'])['deleted']:raise fail('issue_deleted',409)

class ReadVisibility:
    """Only exact legacy SELECT active-row clauses, not arbitrary SQL rewriting."""
    def __init__(self,db):self.raw=db
    def execute(self,sql,params=()):
        if isinstance(sql,str) and sql.lstrip().upper().startswith('SELECT') and DELETED_SQL not in sql and DIRECT_READ.search(sql):
            validate_ledger(self.raw)
            sql=DIRECT_READ.sub(lambda m:m.group(0)+' AND NOT ('+DELETED_SQL+')',sql)
        return self.raw.execute(sql,params)
    def __getattr__(self,name):return getattr(self.raw,name)

def record(store,db,user,ident):
    row=db.execute('SELECT * FROM feedback_issues WHERE id=?',(store._ident(ident),)).fetchone()
    if row is None:raise fail('not_found',404)
    store._visible(row,user);visible(row,user,db)
    return row

def decorate_handling(value,meta):
    value=dict(value,deletion_version=1,deleted=meta['deleted'])
    if meta['deleted']:
        value['permissions']={k:False for k in value.get('permissions',{})}
        value['allowed_statuses']=[];value['allowed_direct_statuses']=[]
    return value

def enrich(store,db,user,value,ident=None):
    if not isinstance(value,dict):return value
    result=dict(value,deletion_version=1,deletion_supported=True,can_view_deleted=user['role']=='admin')
    items=([result['issue']] if isinstance(result.get('issue'),dict) else result.get('items',[]))
    if isinstance(items,list):
        for index,item in enumerate(items):
            if not isinstance(item,dict) or 'source' not in item or 'title' not in item:continue
            row=db.execute('SELECT * FROM feedback_issues WHERE id=?',(item['id'],)).fetchone()
            if row is None or row['source']=='mobile_app':continue
            meta=info(row,user,db);item.update(meta)
            if isinstance(item.get('handling'),dict):item['handling']=decorate_handling(item['handling'],meta)
            if meta['deleted']:
                for key in ('can_withdraw','can_update_status','can_update_processing','can_edit_details','can_manage','can_organize'):item[key]=False
    if ident:
        row=record(store,db,user,ident)
        if row['source']!='mobile_app':
            meta=info(row,user,db);result.update(meta)
            if isinstance(result.get('handling'),dict):result['handling']=decorate_handling(result['handling'],meta)
    return result

def mutation(store,token,ident,body):
    from data_gateway import manual_feedback_workflow as m
    from data_gateway.feedback_lifecycle import validate_common
    common={'action','expected_version','expected_source_hash','operation_id'}
    if not isinstance(body,dict) or not common<=set(body) or set(body)-common-{'reason'} or body['action'] not in ('soft_delete','restore_feedback'):raise fail()
    validate_common(body,fail,1);reason=body.get('reason','')
    if not isinstance(reason,str) or len(reason)>1000 or any(ord(c)<32 and c not in '\r\n\t' for c in reason):raise fail()
    try:reason.encode('utf-8')
    except UnicodeError:raise fail() from None
    digest=util.digest(dict(id=ident,body=body))
    with store._user(token,with_db=True) as (actor,auth),store._db(write=True) as db:
        actor=dict(actor)
        if not util.active(actor):raise fail('forbidden',403)
        row=record(store,db,actor,ident)
        if row['source']=='mobile_app':raise fail('source_scope_not_supported',409)
        if body['action']=='restore_feedback' and actor['role']!='admin':raise fail('forbidden',403)
        if body['action']=='soft_delete' and actor['role']!='admin' and row['owner_id']!=actor['id']:raise fail('forbidden',403)
        for saved in db.execute('SELECT issue_id,new_json FROM feedback_detail_events WHERE actor_id=?',(actor['id'],)):
            try:old=json.loads(saved['new_json']).get(KEY)
            except (ValueError,TypeError,AttributeError):continue
            if isinstance(old,dict) and old.get('operation_id')==body['operation_id']:
                if saved['issue_id']!=ident or old.get('request_hash')!=digest:raise fail('operation_conflict',409)
                return enrich(store,db,actor,dict(workflow_version=1,receipt=old['receipt'],handling=m.dto(store,db,row,actor),duplicate=True,current_actor=m.actor_dto(actor)),ident)
        meta=info(row,actor,db);deleted=body['action']=='soft_delete'
        if body['action']=='restore_feedback' and actor['role']!='admin':raise fail('forbidden',403)
        if deleted and actor['role']!='admin' and row['owner_id']!=actor['id']:raise fail('forbidden',403)
        if body['expected_source_hash']!=m.source_hash(row):raise fail('source_changed',409)
        if body['expected_version']!=row['version']:raise fail('handling_version_conflict',409)
        if meta['deleted']==deleted:raise fail('already_deleted' if deleted else 'not_deleted',409)
        now=int(store.clock());db.execute('UPDATE feedback_issues SET version=version+1,updated_at=? WHERE id=?',(now,ident));newrow=db.execute('SELECT * FROM feedback_issues WHERE id=?',(ident,)).fetchone()
        event=dict(version=1,deleted=deleted,action=body['action'],actor=m.actor_dto(actor),reason=reason.strip(),operation_id=body['operation_id'],request_hash=digest,source_hash=m.source_hash(row),applied_version=newrow['version'],business_status=row['status'],changes={'deleted':{'from':meta['deleted'],'to':deleted}})
        inserted=db.execute('INSERT INTO feedback_detail_events(issue_id,actor_id,old_json,new_json,created_at) VALUES (?,?,?,?,?)',(ident,actor['id'],util.canonical({KEY:meta}),util.canonical({KEY:event}),now));receipt=dict(operation_id=body['operation_id'],event_id=str(inserted.lastrowid),applied_version=newrow['version']);event['receipt']=receipt;db.execute('UPDATE feedback_detail_events SET new_json=? WHERE id=?',(util.canonical({KEY:event}),inserted.lastrowid))
        return enrich(store,db,actor,dict(workflow_version=1,receipt=receipt,handling=m.dto(store,db,newrow,actor),duplicate=False,current_actor=m.actor_dto(actor)),ident)

def install(cls):
    from data_gateway import manual_feedback_workflow as m
    if getattr(cls,'_manual_deletion_installed',False):return
    original_db=cls._db;original_query=cls._query;original_dto=m.dto;original_mutate=cls.handling_mutate;original_operation=cls.handling_operation
    @contextmanager
    def db(self,*,write=False):
        current=CONTEXT.get()
        if current is not None and current[0] is self:
            yield current[1];return
        with original_db(self,write=write) as opened:
            proxy=ReadVisibility(opened);marker=CONTEXT.set((self,proxy))
            try:yield proxy
            finally:CONTEXT.reset(marker)
    cls._db=db
    @functools.wraps(original_query)
    def query(self,params,user=None,**kwargs):
        with self._db() as checked:validate_ledger(checked)
        clean=dict(params);deleted=clean.get('view')=='deleted'
        if deleted:
            if user is None or user['role']!='admin':raise fail('forbidden',403)
            if clean.get('source_group')=='mobile_app' or clean.get('source')=='mobile_app':raise fail('source_scope_not_supported',409)
            clean.pop('view')
        where,values=original_query(self,clean,user,**kwargs)
        if deleted:
            prefix=' WHERE withdrawn=? AND archived=?'
            if not where.startswith(prefix) or values[:2]!=[0,0]:raise fail('deletion_query_incompatible',503)
            where=' WHERE 1=1'+where[len(prefix):];values=values[2:];where+=" AND source<>'mobile_app' AND ("+DELETED_SQL+")"
        else:where+=' AND NOT ('+DELETED_SQL+')'
        return where,values
    cls._query=query
    @functools.wraps(original_dto)
    def dto(store,db,row,user):return decorate_handling(original_dto(store,db,row,user),info(row,user,db))
    m.dto=dto
    @functools.wraps(original_mutate)
    def handling_mutate(self,token,ident,body):
        if isinstance(body,dict) and body.get('action') in ('soft_delete','restore_feedback'):return mutation(self,token,ident,body)
        with self._user(token) as actor,self._db(write=True) as opened:
            row=record(self,opened,actor,ident);live(row,opened)
            return enrich(self,opened,actor,original_mutate(self,token,ident,body),ident)
    cls.handling_mutate=handling_mutate
    def manual_operation(self,token,ident,operation_id):
        with self._user(token) as actor,self._db() as opened:
            row=record(self,opened,actor,ident)
            for saved in opened.execute('SELECT new_json FROM feedback_detail_events WHERE issue_id=? AND actor_id=?',(ident,actor['id'])):
                try:event=json.loads(saved['new_json']).get(KEY)
                except (ValueError,TypeError,AttributeError):continue
                if isinstance(event,dict) and event.get('operation_id')==operation_id:
                    return enrich(self,opened,actor,dict(workflow_version=1,receipt=event['receipt'],handling=m.dto(self,opened,row,actor),duplicate=True,current_actor=m.actor_dto(actor)),ident)
            return enrich(self,opened,actor,original_operation(self,token,ident,operation_id),ident)
    cls.handling_operation=manual_operation
    def history(self,token,ident,params=None):
        from data_gateway import feedback_lifecycle as life
        params=params or {}
        if set(params)-{'offset','limit'}:raise fail()
        try:offset=int(params.get('offset',0));limit=int(params.get('limit',10))
        except (TypeError,ValueError):raise fail() from None
        if not 0<=offset<=20000 or not 1<=limit<=10:raise fail()
        with self._user(token) as user,self._db() as opened:
            row=record(self,opened,user,ident);meta=info(row,user,opened)
            rows=life.project(m.events(opened,ident),dict(user),dict(row))+life.source_edits(self,opened,row,dict(user))
            for saved in opened.execute('SELECT id,new_json,created_at FROM feedback_detail_events WHERE issue_id=? ORDER BY id',(ident,)):
                try:event=json.loads(saved['new_json']).get(KEY)
                except (ValueError,TypeError,AttributeError):continue
                if not isinstance(event,dict) or event.get('version')!=1:continue
                rows.append(dict(id=str(saved['id']),version=event['applied_version'],action=event['action'],actor=event['actor'],old_status=event['business_status'],new_status=event['business_status'],note='',reason=event['reason'],resolution='',closed_reason='',operation_id=event['operation_id'],source_hash=event['source_hash'],meaningful=False,created_at=saved['created_at'],changes=event['changes'],lifecycle_version=1,deletion_version=1,is_progress=False,can_edit=False,can_retract=False,edited=False,retracted=False,target_event_id=None,edited_at=None,retracted_at=None,editor=None,retractor=None,original_note=None))
            rows.sort(key=lambda e:int(e['id']),reverse=True)
            for event in rows:
                event.setdefault('effective_retraction_version',1);event.setdefault('can_retract_effective',False);event.setdefault('effective_retracted',False);event.setdefault('effective_retracted_at',None);event.setdefault('effective_retractor',None);event.setdefault('effective_retraction_blocked_reason','unsupported_event');event.setdefault('counts_as_followup',event.get('meaningful') is True);event.setdefault('original_meaningful',event.get('meaningful') is True)
            if meta['deleted']:
                for event in rows:event['can_edit']=False;event['can_retract']=False;event['can_retract_effective']=False;event['effective_retraction_blocked_reason']='issue_deleted'
            items=[];used=1024;fields=(*life.PUBLIC,'deletion_version')
            for event in rows[offset:offset+limit]:
                value={key:event.get(key) for key in fields};size=len(util.canonical(value).encode())
                if items and used+size>96000:break
                if size>95000:raise fail('workflow_event_too_large',413)
                items.append(value);used+=size
            return enrich(self,opened,user,dict(workflow_version=1,lifecycle_version=1,deletion_version=1,id=ident,total=len(rows),offset=offset,limit=limit,items=items,current_actor=m.actor_dto(user),legacy_history_preserved=True),ident)
    cls.handling_events=history
    for name in ('issue','issues','overview','handling','attachments','attachment'):
        original=getattr(cls,name)
        @functools.wraps(original)
        def read(self,token,*args,_original=original,_name=name,**kwargs):
            with self._user(token) as actor,self._db() as opened:
                ident=args[0] if _name in ('issue','handling','attachments','attachment') and args else kwargs.get('ident')
                if ident:record(self,opened,actor,ident)
                value=_original(self,token,*args,**kwargs)
                value=enrich(self,opened,actor,value,ident if _name=='handling' else None)
                requested=(args[0] if args else kwargs.get('params')) if _name=='overview' else None
                if _name=='overview' and 'handling' in value and isinstance(requested,dict) and requested.get('view')=='deleted':
                    value['handling']['top_pending']=[];value['handling']['backlog']={k:0 for k in value['handling']['backlog']}
                return value
        setattr(cls,name,read)
    for name in ('edit','manage','withdraw','set_status','organize','authorize_attachment_upload','upload_attachment'):
        if not hasattr(cls,name):continue
        original=getattr(cls,name)
        @functools.wraps(original)
        def write(self,token,ident,*args,_original=original,**kwargs):
            with self._user(token) as actor,self._db(write=True) as opened:
                row=record(self,opened,actor,ident);live(row,opened)
                return enrich(self,opened,actor,_original(self,token,ident,*args,**kwargs),ident)
        setattr(cls,name,write)
    original_create=cls.create
    @functools.wraps(original_create)
    def create(self,token,body):
        with self._user(token) as actor,self._db(write=True) as opened:
            if isinstance(body,dict) and isinstance(body.get('client_id'),str):
                old=opened.execute('SELECT * FROM feedback_issues WHERE owner_id=? AND client_id=?',(actor['id'],body['client_id'])).fetchone()
                if old:live(old,opened)
            return enrich(self,opened,actor,original_create(self,token,body))
    cls.create=create
    original_bulk=cls.bulk
    @functools.wraps(original_bulk)
    def bulk(self,token,body,**kwargs):
        with self._user(token) as actor,self._db(write=True) as opened:
            if isinstance(body,dict) and isinstance(body.get('ids'),list):
                for ident in body['ids']:live(record(self,opened,actor,ident),opened)
            return original_bulk(self,token,body,**kwargs)
    cls.bulk=bulk
    cls._manual_deletion_installed=True

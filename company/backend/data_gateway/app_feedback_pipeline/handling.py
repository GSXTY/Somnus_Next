"""Human handling, separate from source evidence and the AI pipeline database."""
from contextlib import contextmanager
import json
from pathlib import Path
import re
import sqlite3
import time
import uuid
from .store import PipelineError,canonical,digest,safe_path

STATUSES=('new','in_progress','deferred','resolved','closed')
PRIORITIES=('P0','P1','P2','P3')
OPEN=('new','in_progress','deferred')
CLOSED_REASONS=('duplicate','not_an_issue','cannot_reproduce','other')
MEANINGFUL=frozenset(('claim','start','follow_up','defer','resolve','close','reopen'))
FIELDS=('source_id','version','status','priority','priority_explicit','assignee_id','assignee_username','assignee_display_name','updated_at','first_followed_at','last_followup_at','last_followup_preview','resolved_at','closed_at','resolution','closed_reason','last_source_hash')

def handling_database_path(pipeline_database):
    """One deterministic path used by runtime, deployment and rollback."""
    path=Path(pipeline_database).expanduser().absolute()
    return path.with_name(path.stem+'-handling.sqlite3')

def text(value,limit=2000,*,required=False):
    if not isinstance(value,str):raise PipelineError('invalid_handling_text')
    value=value.strip()
    if len(value)>limit or required and not value or any(ord(c)<32 and c not in '\n\r\t' for c in value):raise PipelineError('invalid_handling_text')
    return value

def empty_current(source_id):
    return dict(source_id=source_id,version=0,status='new',priority='P2',priority_explicit=0,assignee_id=None,assignee_username=None,assignee_display_name=None,updated_at=None,first_followed_at=None,last_followup_at=None,last_followup_preview='',resolved_at=None,closed_at=None,resolution='',closed_reason='',last_source_hash=None)

def permissions(current,actor,*,enabled=True):
    actor=actor or {};active=bool(actor.get('active',False));admin=active and actor.get('role')=='admin';own=active and current['assignee_id']==actor.get('id');manage=enabled and (admin or own)
    terminal=current['status'] in ('resolved','closed')
    allowed=[]
    if manage and not terminal:allowed=[state for state in STATUSES if state!=current['status']]
    return dict(can_claim=bool(enabled and active and not current['assignee_id'] and current['status'] in OPEN),can_note=bool(manage),can_transition=bool(manage and not terminal),can_assign=bool(enabled and admin),can_priority=bool(manage),can_reopen=bool(manage and terminal)),allowed

def dto(current,actor,current_hash,*,owner=None,enabled=True):
    rights,allowed=permissions(current,actor,enabled=enabled)
    assignee=None
    if current['assignee_id']:
        assignee=dict(id=current['assignee_id'],username=current['assignee_username'] or '',display_name=current['assignee_display_name'] or current['assignee_username'] or '',active=False)
        if owner:assignee.update({key:owner[key] for key in ('id','username','display_name','active')})
    return dict(status=current['status'],version=current['version'],recorded=bool(current['version']),priority=current['priority'],priority_explicit=bool(current['priority_explicit']),assignee=assignee,updated_at=current['updated_at'],first_followed_at=current['first_followed_at'],last_followup_at=current['last_followup_at'],last_followup_preview=current['last_followup_preview'],resolved_at=current['resolved_at'],closed_at=current['closed_at'],resolution=current['resolution'],closed_reason=current['closed_reason'],source_updated=bool(current['last_source_hash'] and current['last_source_hash']!=current_hash),permissions=rights,allowed_statuses=allowed)

class HandlingStore:
    def __init__(self,database,*,clock=time.time):
        self.database=safe_path(database);self.clock=clock;self._bootstrap=True;self.database.parent.mkdir(parents=True,exist_ok=True)
        with self.db(write=True) as db:
            version=db.execute('PRAGMA user_version').fetchone()[0]
            tables={row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
            if version not in (0,1) or version==0 and tables or version==1 and tables!={'handling_current','handling_events'}:raise PipelineError('invalid_handling_database',503)
            statements=[
                '''CREATE TABLE IF NOT EXISTS handling_current(source_id TEXT PRIMARY KEY,version INTEGER NOT NULL,status TEXT NOT NULL,priority TEXT NOT NULL,priority_explicit INTEGER NOT NULL,assignee_id TEXT,assignee_username TEXT,assignee_display_name TEXT,updated_at INTEGER,first_followed_at INTEGER,last_followup_at INTEGER,last_followup_preview TEXT NOT NULL,resolved_at INTEGER,closed_at INTEGER,resolution TEXT NOT NULL,closed_reason TEXT NOT NULL,last_source_hash TEXT)''',
                '''CREATE TABLE IF NOT EXISTS handling_events(id TEXT PRIMARY KEY,source_id TEXT NOT NULL,version INTEGER NOT NULL,actor_id TEXT NOT NULL,actor_username TEXT NOT NULL,actor_display_name TEXT NOT NULL,action TEXT NOT NULL,old_json TEXT NOT NULL,new_json TEXT NOT NULL,note TEXT NOT NULL,reason TEXT NOT NULL,source_hash TEXT NOT NULL,meaningful INTEGER NOT NULL,created_at INTEGER NOT NULL,operation_id TEXT NOT NULL,request_hash TEXT NOT NULL,receipt_json TEXT NOT NULL,UNIQUE(source_id,version),UNIQUE(actor_id,operation_id))''',
                'CREATE INDEX IF NOT EXISTS handling_events_source ON handling_events(source_id,version DESC)',
                'CREATE INDEX IF NOT EXISTS handling_current_owner ON handling_current(assignee_id,status)',
                'PRAGMA user_version=1']
            for statement in statements:db.execute(statement)
        self._bootstrap=False
        if __import__('os').name!='nt':self.database.chmod(0o600)
    @contextmanager
    def db(self,*,write=False):
        mode='rwc' if self._bootstrap else 'rw' if write else 'ro'
        db=sqlite3.connect(self.database.as_uri()+'?mode='+mode,uri=True,timeout=15,isolation_level=None);db.row_factory=sqlite3.Row
        try:
            db.execute('PRAGMA busy_timeout=15000');db.execute('BEGIN IMMEDIATE' if write else 'BEGIN');yield db;db.commit()
        except BaseException:db.rollback();raise
        finally:db.close()
    @staticmethod
    def current(db,source_id):
        row=db.execute('SELECT * FROM handling_current WHERE source_id=?',(source_id,)).fetchone()
        return dict(row) if row else empty_current(source_id)
    def apply(self,db,source,actor,body,lookup_account):
        common={'action','expected_version','expected_source_hash','operation_id'}
        if not isinstance(body,dict) or not common<=set(body):raise PipelineError('invalid_handling_request')
        action=body['action'];extra={'claim':{'note'},'assign':{'assignee_id','note'},'update':{'status','priority','note','reason','resolution','closed_reason'},'follow_up':{'note'},'reopen':{'reason','note'}}
        if not isinstance(action,str) or action not in extra or set(body)-common-extra[action]:raise PipelineError('invalid_handling_request')
        op=body['operation_id']
        if not isinstance(op,str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,100}',op):raise PipelineError('invalid_operation_id')
        if type(body['expected_version']) is not int or not 0<=body['expected_version']<=2**53-1 or not isinstance(body['expected_source_hash'],str) or not re.fullmatch('[a-f0-9]{64}',body['expected_source_hash']):raise PipelineError('invalid_handling_version')
        request_hash=digest({'id':source['id'],'body':body})
        prior=db.execute('SELECT request_hash,receipt_json FROM handling_events WHERE actor_id=? AND operation_id=?',(actor['id'],op)).fetchone()
        current=self.current(db,source['source_id'])
        if prior:
            if prior['request_hash']!=request_hash:raise PipelineError('operation_conflict',409)
            return dict(receipt=json.loads(prior['receipt_json']),current=current,duplicate=True)
        if body['expected_source_hash']!=source['current_hash']:raise PipelineError('source_changed',409)
        if body['expected_version']!=current['version']:raise PipelineError('handling_version_conflict',409)
        rights,_=permissions(current,actor);old=dict(current);new=dict(current)
        note=text(body.get('note',''),4000);reason=text(body.get('reason',''),2000);event_action=action
        if action=='claim':
            if not rights['can_claim']:raise PipelineError('claim_not_available',409)
            new.update(assignee_id=actor['id'],assignee_username=actor['username'],assignee_display_name=actor['display_name'],status='in_progress')
        elif action=='assign':
            if not rights['can_assign']:raise PipelineError('forbidden',403)
            if 'assignee_id' not in body:raise PipelineError('invalid_assignee')
            ident=body['assignee_id']
            if ident is None:new.update(assignee_id=None,assignee_username=None,assignee_display_name=None)
            else:
                if not isinstance(ident,str) or not re.fullmatch('[a-f0-9]{32}',ident):raise PipelineError('invalid_assignee')
                user=lookup_account(ident)
                if not user or not user['active']:raise PipelineError('inactive_assignee',409)
                new.update(assignee_id=user['id'],assignee_username=user['username'],assignee_display_name=user['display_name'])
        elif action=='follow_up':
            if not rights['can_note']:raise PipelineError('forbidden',403)
            note=text(body.get('note',''),4000,required=True)
        elif action=='reopen':
            if not rights['can_reopen']:raise PipelineError('invalid_handling_transition',409)
            reason=text(body.get('reason',''),2000,required=True)
            new.update(status='in_progress',resolved_at=None,closed_at=None,resolution='',closed_reason='')
        else:
            if not rights['can_note']:raise PipelineError('forbidden',403)
            if 'priority' in body:
                if not rights['can_priority'] or body['priority'] not in PRIORITIES:raise PipelineError('invalid_priority')
                new.update(priority=body['priority'],priority_explicit=1)
            if 'status' in body and body['status']!=current['status']:
                status=body['status']
                if status not in STATUSES or not rights['can_transition']:raise PipelineError('invalid_handling_transition',409)
                if status in ('new','deferred','closed'):reason=text(body.get('reason',''),2000,required=True)
                new.update(status=status,resolved_at=None,closed_at=None,resolution='',closed_reason='')
                event_action={'new':'return_to_new','in_progress':'start','deferred':'defer','resolved':'resolve','closed':'close'}[status]
                if status=='resolved':new['resolution']=text(body.get('resolution',''),4000,required=True)
                if status=='closed':
                    if body.get('closed_reason') not in CLOSED_REASONS:raise PipelineError('invalid_closed_reason')
                    new['closed_reason']=body['closed_reason']
            else:event_action='priority' if 'priority' in body else 'follow_up' if note else 'priority'
        changed=any(new[key]!=old[key] for key in FIELDS if key not in ('version','updated_at','last_source_hash'))
        if not changed and not note and action!='reopen':raise PipelineError('no_handling_change',409)
        now=int(self.clock());meaningful=event_action in MEANINGFUL
        new.update(version=old['version']+1,updated_at=now,last_source_hash=source['current_hash'])
        if new['status']=='resolved' and old['status']!='resolved':new['resolved_at']=now
        if new['status']=='closed' and old['status']!='closed':new['closed_at']=now
        if meaningful:
            if new['first_followed_at'] is None:new['first_followed_at']=now
            new.update(last_followup_at=now,last_followup_preview=(note or new['resolution'] or reason)[:240])
        fields=','.join(FIELDS);params=','.join('?' for _ in FIELDS);updates=','.join(key+'=excluded.'+key for key in FIELDS if key!='source_id')
        db.execute('INSERT INTO handling_current('+fields+') VALUES ('+params+') ON CONFLICT(source_id) DO UPDATE SET '+updates,[new[key] for key in FIELDS])
        event_id=uuid.uuid4().hex;receipt=dict(operation_id=op,event_id=event_id,applied_version=new['version'])
        db.execute('INSERT INTO handling_events VALUES ('+','.join('?' for _ in range(17))+')',(event_id,source['source_id'],new['version'],actor['id'],actor['username'],actor['display_name'],event_action,canonical(old),canonical(new),note,reason,source['current_hash'],int(meaningful),now,op,request_hash,canonical(receipt)))
        return dict(receipt=receipt,current=new,duplicate=False)

def attach_readonly(db,pipeline_database):
    path=safe_path(handling_database_path(pipeline_database))
    if not path.exists():return False
    if not path.is_file():raise PipelineError('invalid_handling_database',503)
    db.execute('ATTACH DATABASE ? AS handling',(path.as_uri()+'?mode=ro',))
    version=db.execute('PRAGMA handling.user_version').fetchone()[0]
    tables={row[0] for row in db.execute("SELECT name FROM handling.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
    if version!=1 or tables!={'handling_current','handling_events'}:raise PipelineError('invalid_handling_database',503)
    return True

def current_sql(base_sql,db):
    attached=any(row[1]=='handling' for row in db.execute('PRAGMA database_list'))
    relation='handling.handling_current' if attached else '(SELECT '+','.join('NULL AS '+key for key in FIELDS)+' WHERE 0)'
    defaults={'version':'0','status':"'new'",'priority':"'P2'",'priority_explicit':'0','last_followup_preview':"''",'resolution':"''",'closed_reason':"''"}
    fields=[]
    for key in FIELDS:
        expr='COALESCE(h.'+key+','+defaults[key]+')' if key in defaults else 'h.'+key
        fields.append(expr+' AS handling_'+key)
    return base_sql.replace('SELECT s.id,s.source_id,','SELECT '+','.join(fields)+',s.id,s.source_id,',1).replace('\n) ', '\nLEFT JOIN '+relation+' h ON h.source_id=s.source_id\n) ',1)

def current_from_row(row):
    current=empty_current(row['source_id'])
    for key in FIELDS:
        if key!='source_id':current[key]=row['handling_'+key]
    return current

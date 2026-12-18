"""Native, account-scoped chat proposals. Preparing never creates team feedback.

Only the native create route freezes a reviewed payload. Its durable client ID is
reused after ambiguous transport failures; an edited retry cannot create a second
record accidentally. No model authentication material is stored in this file.
"""
from contextlib import contextmanager
from datetime import date
import hashlib
import json
import re
import secrets
import sqlite3
import time

from server.feedback_drafts import DraftError
from server.feedback_storage_security import private_directory, safe_path
from data_gateway.feedback_details import field_text

REF = re.compile(r'fd_[a-f0-9]{64}\Z')
SCOPE = re.compile(r'[a-f0-9]{64}\Z')
TTL = 7 * 86400
MAX_DRAFTS = 40
MAX_BYTES = 12 * 1024 * 1024
BODY_BYTES = 512 * 1024
FIELDS = dict(description=100000, raw_text=100000, product=80,
              firmware_version=80, issue_type=80, module=80, user_uid=80,
              customer_name=120, customer_tier=80, feedback_date=10)
DICTIONARY = dict(product='product_models', firmware_version='firmware_versions',
                  issue_type='issue_types', module='modules', customer_tier='customer_tiers')


def actor_scope(value):
    return hashlib.sha256((value['url']+'\n'+value['account_session']['user']['id']).encode()).hexdigest()


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def checked_draft(value, options):
    if not isinstance(value, dict) or set(value)-set(FIELDS) or not {'description','raw_text'} <= set(value):
        raise DraftError('invalid_draft',400)
    draft, warnings = {}, []
    try:
        for key, item in value.items():
            clean=field_text(item,FIELDS[key],required=key in ('description','raw_text')).strip()
            if len(clean.encode('utf-8'))>262144:raise ValueError()
            if key=='feedback_date' and clean:
                parsed=date.fromisoformat(clean)
                if parsed.isoformat()!=clean or not 2020<=parsed.year<=2100:raise ValueError()
            if key in DICTIONARY and clean and clean not in options[DICTIONARY[key]]:
                warnings.append(key+'：不在现有选项中，请在审核时选择。')
                continue
            draft[key]=clean
    except (ValueError,TypeError,UnicodeError,KeyError):
        raise DraftError('invalid_draft',400) from None
    if len(canonical(draft).encode())>BODY_BYTES:raise DraftError('draft_too_large',413)
    return draft,warnings


class ChatFeedbackDrafts:
    def __init__(self,directory,scope,authorize,*,clock=None):
        if not isinstance(scope,str) or not SCOPE.fullmatch(scope):raise DraftError('draft_scope_changed',409)
        self.scope,self.authorize,self.clock=scope,authorize,clock or time.time
        authorize()
        self.root=private_directory(private_directory(directory)/scope)
        self.path=safe_path(self.root/'chat-drafts.sqlite3')
        with self.db(write=True) as db:
            db.execute('CREATE TABLE IF NOT EXISTS proposals (ref TEXT PRIMARY KEY,client_id TEXT UNIQUE NOT NULL,draft TEXT NOT NULL,warnings TEXT NOT NULL,created INTEGER NOT NULL,state TEXT NOT NULL,payload TEXT,issue_id TEXT)')

    @contextmanager
    def db(self,*,write=False):
        self.authorize();safe_path(self.path)
        db=None
        try:
            db=sqlite3.connect(self.path,timeout=10);db.row_factory=sqlite3.Row
            if write:db.execute('BEGIN IMMEDIATE')
            yield db
            self.authorize()
            if write:db.commit()
        except sqlite3.Error:
            if db:db.rollback()
            raise DraftError('draft_storage_failed',503) from None
        except BaseException:
            if db:db.rollback()
            raise
        finally:
            if db:db.close()

    def row(self,db,ref,*,allow_expired=False):
        if not isinstance(ref,str) or not REF.fullmatch(ref):raise DraftError('draft_not_found',404)
        row=db.execute('SELECT * FROM proposals WHERE ref=?',(ref,)).fetchone()
        if row is None:raise DraftError('draft_not_found',404)
        # Ambiguous/committed intents are retained: expiry must never manufacture a new client ID.
        return row

    def packet(self,row):
        try:
            result=dict(draft_ref=row['ref'],draft_scope=self.scope,client_id=row['client_id'],
                        status=row['state'],draft=json.loads(row['draft']),warnings=json.loads(row['warnings']))
            if row['payload']:result['frozen_payload']=json.loads(row['payload'])
            if row['issue_id']:result['issue_id']=row['issue_id']
            return result
        except (ValueError,TypeError):raise DraftError('draft_corrupt',503) from None

    def prepare(self,value,options):
        draft,warnings=checked_draft(value,options)
        raw=canonical(draft);notice=canonical(warnings);now=int(self.clock())
        ref='fd_'+secrets.token_hex(32);client='chat_'+secrets.token_hex(16)
        with self.db(write=True) as db:
            count,size=db.execute("SELECT SUM(CASE WHEN state!='committed' THEN 1 ELSE 0 END),COALESCE(SUM(length(CAST(draft AS BLOB))+COALESCE(length(CAST(payload AS BLOB)),0)),0) FROM proposals").fetchone()
            rows=db.execute('SELECT COUNT(*) FROM proposals').fetchone()[0]
            if (count or 0)>=MAX_DRAFTS or rows>=2000 or size+len(raw.encode())>MAX_BYTES:raise DraftError('draft_capacity_reached',413)
            db.execute('INSERT INTO proposals VALUES(?,?,?,?,?,?,NULL,NULL)',(ref,client,raw,notice,now,'prepared'))
        return dict(draft_ref=ref,status='prepared',requires_confirmation=True)

    def summaries(self):
        with self.db() as db:
            rows=db.execute('SELECT ref,state,created,issue_id FROM proposals ORDER BY created DESC,ref ASC').fetchall()
            result=[]
            for row in rows:
                state='unknown' if row['state']=='submitting' else row['state']
                counts={key:int(key==state) for key in ('prepared','submitting','unknown','committed','rejected')}
                item=dict(kind='chat',id=row['ref'],status=state,source={},total=1,counts=counts,created_at=row['created'],updated_at=None)
                if row['issue_id']:item['issue_id']=row['issue_id']
                result.append(item)
            return result

    def read(self,ref):
        with self.db() as db:return self.packet(self.row(db,ref))

    def discard(self,ref,scope):
        if scope!=self.scope:raise DraftError('draft_scope_changed',409)
        with self.db(write=True) as db:
            row=self.row(db,ref,allow_expired=True)
            if row['state']!='prepared':raise DraftError('draft_submission_locked',409)
            db.execute('DELETE FROM proposals WHERE ref=?',(ref,))
        return dict(discarded=True,draft_ref=ref)

    def freeze(self,ref,scope,body):
        if scope!=self.scope:raise DraftError('draft_scope_changed',409)
        with self.db(write=True) as db:
            row=self.row(db,ref)
            if body.get('client_id')!=row['client_id']:raise DraftError('draft_scope_changed',409)
            if row['state']=='committed':return self.packet(row)
            payload=canonical(body)
            if len(payload.encode())>BODY_BYTES:raise DraftError('draft_too_large',413)
            if row['payload'] is not None and row['payload']!=payload:raise DraftError('draft_submission_locked',409)
            if row['payload'] is None:
                size=db.execute('SELECT COALESCE(SUM(length(CAST(draft AS BLOB))+COALESCE(length(CAST(payload AS BLOB)),0)),0) FROM proposals').fetchone()[0]
                if size+len(payload.encode())>MAX_BYTES:raise DraftError('draft_capacity_reached',413)
                db.execute("UPDATE proposals SET state='submitting',payload=? WHERE ref=?",(payload,ref))
            return self.packet(self.row(db,ref))

    def committed(self,ref,issue):
        if not isinstance(issue,str) or not re.fullmatch('[a-f0-9]{32}',issue):raise DraftError('draft_corrupt',503)
        with self.db(write=True) as db:
            row=self.row(db,ref)
            if row['state'] not in ('submitting','committed') or row['issue_id'] not in (None,issue):raise DraftError('draft_submission_locked',409)
            db.execute("UPDATE proposals SET state='committed',issue_id=?,draft='{}',warnings='[]',payload=NULL WHERE ref=?",(issue,ref))

    def rejected(self,ref,body):
        """Only proven validation rejection can unlock edits; client ID never changes."""
        with self.db(write=True) as db:
            row=self.row(db,ref)
            if row['state']=='submitting' and row['payload']==canonical(body):
                db.execute("UPDATE proposals SET state='prepared',payload=NULL WHERE ref=?",(ref,))


def native_context(app_state):
    """Capture exact request/lease identity; persisted scope intentionally survives relogin."""
    from server.team_feedback import FeedbackClient,FeedbackError
    gate=getattr(app_state,'desktop_login_gate',None)
    connection=getattr(app_state,'business_connection',None)
    if gate is None or connection is None or not getattr(app_state,'business_connection_enabled',False):
        raise FeedbackError('desktop_login_required',401)
    with gate.lock:generation=gate.generation
    if not gate.status()['authenticated']:raise FeedbackError('desktop_login_required',401)
    client=FeedbackClient(connection);value,_,identity=client._session();scope=actor_scope(value)
    def authorize():
        if not gate.status()['authenticated']:raise FeedbackError('desktop_login_required',401)
        with gate.lock:
            if gate.generation!=generation:raise FeedbackError('desktop_login_required',401)
        if client._session()[2]!=identity:raise FeedbackError('draft_scope_changed',409)
    authorize()
    def store():return ChatFeedbackDrafts(connection.folder.parent/'feedback-chat-drafts',scope,authorize)
    return client,identity,authorize,store


def submit_reviewed_chat_draft(client,store,ref,scope,body,identity,authorize):
    """Called only by the native human-facing create route, never an MCP tool."""
    from server.team_feedback import FeedbackError,prepare
    authorize()
    if scope!=store.scope:raise DraftError('draft_scope_changed',409)
    proposal=store.read(ref)
    if proposal['status']=='committed':
        result=client.call('issue',ident=proposal['issue_id'],expected_identity=identity,authorize=authorize)
        return dict(issue=result['issue'],created=False)
    payload=dict(body)
    payload['client_id']=proposal['client_id']
    payload['source']='chat_import'
    payload['source_name']='conversation-feedback.txt'
    try:_,_,clean,_=prepare('create',body=payload)
    except (ValueError,TypeError,UnicodeError):raise FeedbackError('invalid_request',400) from None
    # Persist BEFORE transport, including the final human edits. If a response is
    # lost (or the success marker cannot be written), retry the same client/payload.
    store.freeze(ref,scope,clean)
    authorize()
    try:
        result=client.call('create',body=clean,expected_identity=identity,authorize=authorize)
    except FeedbackError as exc:
        # These gateway 400s are emitted before INSERT and the transaction rolls
        # back. Do NOT unlock on conflict/auth/timeout/5xx or malformed responses.
        if exc.status==400 and exc.code in ('invalid_request','invalid_feedback_option'):
            authorize();store.rejected(ref,clean)
        raise
    authorize()
    store.committed(ref,result['issue']['id'])
    return result

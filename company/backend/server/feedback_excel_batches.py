"""Durable account-bound Excel proposals. Model tools never submit feedback."""
from contextlib import contextmanager
import hashlib
import json
import re
import secrets
import sqlite3
import time

from server.feedback_chat_drafts import actor_scope, canonical, native_context, FIELDS
from server.feedback_drafts import DraftError
from server.feedback_storage_security import private_directory, safe_path

REF = re.compile(r'fbx_[a-f0-9]{64}\Z')
ITEM = re.compile(r'fi_[a-f0-9]{32}\Z')
MAX_ITEMS = 100
DRAFT_FIELDS = {**FIELDS, 'title':120, 'summary':1200, 'category':40}


def clean_draft(value):
    if not isinstance(value,dict) or set(value)-set(DRAFT_FIELDS):raise DraftError('invalid_draft',400)
    result={}
    for key,text in value.items():
        if not isinstance(text,str) or len(text)>DRAFT_FIELDS[key] or any(ord(c)<32 and c not in '\n\r\t' for c in text):
            raise DraftError('invalid_draft',400)
        result[key]=text
    if len(canonical(result).encode())>262144:raise DraftError('draft_too_large',413)
    return result


class ExcelFeedbackBatches:
    def __init__(self,directory,scope,authorize,*,clock=None):
        if not isinstance(scope,str) or not re.fullmatch('[a-f0-9]{64}',scope):raise DraftError('draft_scope_changed',409)
        self.scope,self.authorize,self.clock=scope,authorize,clock or time.time
        authorize()
        self.root=private_directory(private_directory(directory)/scope)
        self.path=safe_path(self.root/'excel-batches.sqlite3')
        with self.db(True) as db:
            db.execute('CREATE TABLE IF NOT EXISTS batches(ref TEXT PRIMARY KEY, packet TEXT NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS intents(client_id TEXT PRIMARY KEY, packet TEXT NOT NULL)')

    @contextmanager
    def db(self,write=False):
        self.authorize();safe_path(self.path)
        db=sqlite3.connect(self.path,timeout=10)
        try:
            if write:db.execute('BEGIN IMMEDIATE')
            yield db
            self.authorize()
            if write:db.commit()
        except sqlite3.Error:
            db.rollback();raise DraftError('draft_storage_failed',503) from None
        except BaseException:
            db.rollback();raise
        finally:db.close()

    def _read(self,db,ref):
        if not isinstance(ref,str) or not REF.fullmatch(ref):raise DraftError('draft_not_found',404)
        row=db.execute('SELECT packet FROM batches WHERE ref=?',(ref,)).fetchone()
        if row is None:raise DraftError('draft_not_found',404)
        try:
            value=json.loads(row[0])
            for index,item in enumerate(value['items']):
                intent=db.execute('SELECT packet FROM intents WHERE client_id=?',(item['client_id'],)).fetchone()
                if intent is not None:value['items'][index]=json.loads(intent[0])
            return value
        except (ValueError,TypeError,KeyError):raise DraftError('draft_corrupt',503) from None

    def _save(self,db,value):
        value['version']+=1
        value['updated_at']=int(self.clock())
        raw=canonical(value)
        if len(raw.encode())>8*1024*1024:raise DraftError('draft_too_large',413)
        for item in value['items']:
            if item.get('frozen_payload') is not None or item['status']=='committed':
                db.execute('INSERT OR REPLACE INTO intents VALUES(?,?)',(item['client_id'],canonical(item)))
            elif item['status']=='rejected':db.execute('DELETE FROM intents WHERE client_id=?',(item['client_id'],))
        db.execute('UPDATE batches SET packet=? WHERE ref=?',(raw,value['batch_ref']))

    def _check(self,value,scope,version):
        if scope!=self.scope:raise DraftError('draft_scope_changed',409)
        if type(version) is not int or version!=value['version']:raise DraftError('issue_version_conflict',409)

    def _public(self,value):
        result={k:v for k,v in value.items() if k not in ('session_id',)}
        result['items']=[{k:v for k,v in item.items() if k not in ('frozen_payload','lease_until','attempt','original')} for item in value['items']]
        for public,original in zip(result['items'],value['items']):
            public['original_cells']=original['original'].get('raw_cells',{})
            if original['status']=='submitting' and original.get('lease_until',0)<=self.clock():public['status']='unknown'
        states={item['status'] for item in result['items']}
        result['status']='committed' if states=={'committed'} else 'partial' if 'committed' in states else 'prepared'
        return result

    def prepare(self,preview,filename,session_id):
        rows=preview['rows']
        if not rows:raise DraftError('invalid_draft',400)
        if len(rows)>MAX_ITEMS:raise DraftError('excel_row_limit',413)
        if not isinstance(session_id,str) or not re.fullmatch(r'[A-Za-z0-9_.:-]{1,200}',session_id):raise DraftError('invalid_draft',400)
        # A batch without any mapped field carries no feedback content; return the
        # sheet headers so the caller can map them instead of storing 100 empty drafts.
        if not any(row['values'] for row in rows):
            return dict(requires_mapping=True,headers=preview.get('headers',[]),
                        sheets=preview.get('sheets',[]),selected_sheet=preview.get('selected_sheet'),
                        source=dict(filename=filename,sha256=preview['sha256'],resource_id=preview['source_id']))
        # Repeating the same admitted source and mapping in this session reuses its proposal.
        source=dict(filename=filename,sha256=preview['sha256'],resource_id=preview['source_id'])
        identity=hashlib.sha256(canonical(dict(source=source,session=session_id,rows=rows)).encode()).hexdigest()
        with self.db(True) as db:
            for (raw,) in db.execute('SELECT packet FROM batches'):
                old=json.loads(raw)
                if old.get('source_identity')==identity:return self._public(self._read(db,old['batch_ref']))
            if db.execute('SELECT COUNT(*) FROM batches').fetchone()[0]>=200:raise DraftError('draft_capacity_reached',413)
            items=[]
            for row in rows:
                draft=clean_draft({k:v for k,v in row['values'].items() if k in DRAFT_FIELDS})
                source_key=hashlib.sha256(canonical(dict(scope=self.scope,sha256=preview['sha256'],sheet=row['source']['sheet'],row=row['source']['row'])).encode()).hexdigest()
                item=dict(item_id='fi_'+source_key[:32],client_id='excel_'+source_key,status='prepared',draft=draft,
                          source=row['source'],issues=row.get('issues',[]),original=row)
                previous=db.execute('SELECT packet FROM intents WHERE client_id=?',(item['client_id'],)).fetchone()
                items.append(json.loads(previous[0]) if previous is not None else item)
            value=dict(batch_ref='fbx_'+secrets.token_hex(32),batch_scope=self.scope,version=1,status='prepared',requires_confirmation=True,
                       source=source,source_identity=identity,session_id=session_id,items=items,created_at=int(self.clock()),updated_at=int(self.clock()))
            if len(canonical(value).encode())>8*1024*1024:raise DraftError('draft_too_large',413)
            db.execute('INSERT INTO batches VALUES(?,?)',(value['batch_ref'],canonical(value)))
        return self._public(value)

    def list_batches(self,offset=0,limit=20,status='pending'):
        if type(offset) is not int or offset<0 or type(limit) is not int or not 1<=limit<=100 or status not in ('pending','committed','all'):
            raise DraftError('invalid_request',400)
        summaries=[]
        with self.db() as db:
            for (ref,) in db.execute('SELECT ref FROM batches ORDER BY rowid DESC').fetchall():
                value=self._read(db,ref)
                counts={key:0 for key in ('prepared','submitting','unknown','committed','rejected')}
                for item in value['items']:
                    state=item['status']
                    if state=='submitting' and item.get('lease_until',0)<=self.clock():state='unknown'
                    counts[state]=counts.get(state,0)+1
                complete=counts['committed']==len(value['items'])
                if status=='pending' and complete or status=='committed' and not complete:continue
                summaries.append(dict(batch_ref=value['batch_ref'],version=value['version'],status='committed' if complete else 'partial' if counts['committed'] else 'prepared',title=(value['items'][0].get('draft',{}).get('title') or '')[:80],
                    source=dict(filename=value['source'].get('filename','')),total=len(value['items']),counts=counts,
                    created_at=value.get('created_at'),updated_at=value.get('updated_at')))
        return dict(batch_scope=self.scope,items=summaries[offset:offset+limit],total=len(summaries),offset=offset,limit=limit,status=status)

    def read(self,ref,session_id=None):
        with self.db() as db:
            value=self._read(db,ref)
            if session_id is not None and session_id!=value['session_id']:raise DraftError('draft_scope_changed',409)
            return self._public(value)

    def discard(self,ref,scope):
        """Drop pending drafts. Committed items stay as provenance; never drop an in-flight or unknown one."""
        if scope!=self.scope:raise DraftError('draft_scope_changed',409)
        with self.db(True) as db:
            value=self._read(db,ref)
            pending=[item for item in value['items'] if item['status']!='committed']
            if any(item['status'] not in ('prepared','rejected') or item.get('frozen_payload') is not None or item.get('issue_id') for item in pending):
                raise DraftError('draft_submission_locked',409)
            if not pending:raise DraftError('draft_not_found',404)
            if len(pending)==len(value['items']):
                db.execute('DELETE FROM batches WHERE ref=?',(ref,))
                for item in pending:
                    db.execute('DELETE FROM intents WHERE client_id=?',(item['client_id'],))
                return dict(discarded=True,batch_ref=ref,remaining=0)
            value['items']=[item for item in value['items'] if item['status']=='committed']
            for item in pending:
                db.execute('DELETE FROM intents WHERE client_id=?',(item['client_id'],))
            self._save(db,value)
        return dict(discarded=True,batch_ref=ref,remaining=len(value['items']))

    def review(self,ref,scope,version,items,*,session_id=None):
        if not isinstance(items,list) or not items or len(items)>MAX_ITEMS:raise DraftError('invalid_draft',400)
        ids=[x.get('item_id') for x in items if isinstance(x,dict)]
        if len(ids)!=len(items) or len(set(ids))!=len(ids):raise DraftError('invalid_draft',400)
        with self.db(True) as db:
            value=self._read(db,ref);self._check(value,scope,version)
            if session_id is not None and session_id!=value['session_id']:raise DraftError('draft_scope_changed',409)
            current={x['item_id']:x for x in value['items']}
            for change in items:
                allowed={'item_id','draft'} | ({'confirmed_fields'} if session_id is None else set())
                if not {'item_id','draft'}<=set(change) or set(change)-allowed or change['item_id'] not in current:raise DraftError('invalid_draft',400)
                item=current[change['item_id']]
                if item['status'] not in ('prepared','rejected') or item.get('frozen_payload') is not None:raise DraftError('draft_submission_locked',409)
                updated=clean_draft(change['draft'])
                if session_id is not None and updated.get('user_uid','')!=item['original']['values'].get('user_uid',''):
                    if not any(issue.get('field')=='user_uid' for issue in item['issues']):item['issues'].append(dict(field='user_uid',code='model_uid_requires_confirmation',cell=item['source'].get('cells',{}).get('user_uid')))
                if session_id is None:
                    confirmations=change.get('confirmed_fields',[])
                    if not isinstance(confirmations,list) or any(not isinstance(field,str) or field not in DRAFT_FIELDS for field in confirmations) or len(set(confirmations))!=len(confirmations):raise DraftError('invalid_draft',400)
                    resolved=[]
                    for issue in item['issues']:
                        field=issue.get('field')
                        if field not in confirmations:continue
                        literal=updated.get(field,'')
                        if issue.get('code','').startswith('formula') and (not literal.strip() or literal.lstrip().startswith('=') or literal==item['original']['values'].get(field)):continue
                        resolved.append(issue)
                    item['issues']=[issue for issue in item['issues'] if issue not in resolved]
                    if resolved:item.setdefault('human_confirmations',[]).extend(dict(field=issue['field'],cell=issue.get('cell'),code=issue.get('code'),confirmed_at=int(self.clock())) for issue in resolved)
                item['draft']=updated;item['status']='prepared';item.pop('error',None)
            self._save(db,value)
            return self._public(value)

    def _payload(self,value,item):
        from server.team_feedback import prepare
        draft=item['draft']
        body={key:draft[key] for key in ('title','summary','category','product') if key in draft}
        body.setdefault('category','auto')
        body.update(client_id=item['client_id'],source='chat_import',source_name='excel-row.json',
                    raw_text=canonical(dict(file=value['source'],row=item['original'])))
        structured={key:draft[key] for key in FIELDS if key not in ('product','raw_text') and key in draft}
        if structured:body['structured']=structured
        try:return prepare('create',body=body)[2]
        except (ValueError,TypeError,UnicodeError):raise DraftError('invalid_draft',400) from None

    def submit(self,ref,scope,version,item_ids,client,identity,*,confirmed):
        from server.team_feedback import FeedbackError
        if confirmed is not True or not isinstance(item_ids,list) or not 1<=len(item_ids)<=20 or any(not isinstance(i,str) for i in item_ids) or len(set(item_ids))!=len(item_ids):
            raise DraftError('invalid_draft',400)
        # Freeze all selected human-reviewed payloads atomically before the first transport.
        with self.db(True) as db:
            value=self._read(db,ref);self._check(value,scope,version)
            current={item['item_id']:item for item in value['items']}
            if any(not isinstance(i,str) or i not in current for i in item_ids):raise DraftError('invalid_draft',400)
            for ident in item_ids:
                item=current[ident]
                if item['status']=='committed':continue
                if item['issues']:raise DraftError('invalid_draft',400)
                if item.get('frozen_payload') is None:
                    item['frozen_payload']=self._payload(value,item)
                    item.update(status='submitting',lease_until=0)
            self._save(db,value)
        for ident in item_ids:
            attempt=secrets.token_hex(16)
            with self.db(True) as db:
                value=self._read(db,ref);item=next(i for i in value['items'] if i['item_id']==ident)
                if item['status']=='committed':continue
                if item['status']=='submitting' and item.get('lease_until',0)>self.clock():continue
                item.update(status='submitting',attempt=attempt,lease_until=self.clock()+60)
                payload=item['frozen_payload'];self._save(db,value)
            fatal=None
            try:
                self.authorize()
                result=client.call('create',body=payload,expected_identity=identity,authorize=self.authorize)
                issue=result['issue']['id']
                if not isinstance(issue,str) or not re.fullmatch('[a-f0-9]{32}',issue):raise ValueError()
                state,error='committed',None
            except FeedbackError as exc:
                state='rejected' if exc.status==400 and exc.code in ('invalid_request','invalid_feedback_option') else 'unknown'
                if exc.status in (401,403) or exc.code in ('session_expired','secure_storage_unavailable','tls_error'):fatal=exc
                error=exc.code if re.fullmatch('[a-z_]{1,64}',str(exc.code)) else 'submission_unknown'
                issue=None
            except Exception:
                state,error,issue='unknown','submission_unknown',None
            with self.db(True) as db:
                value=self._read(db,ref);item=next(i for i in value['items'] if i['item_id']==ident)
                if item.get('attempt')!=attempt:continue
                item['status']=state;item.pop('lease_until',None);item.pop('attempt',None)
                if issue:item['issue_id']=issue;item.pop('error',None)
                if error:item['error']=error
                if state=='rejected':item.pop('frozen_payload',None)
                self._save(db,value)
            if fatal is not None:raise fatal
        return self.read(ref)


def create_excel_router(allowed):
    """Private native routes. Only human-facing /submit has execution authority."""
    import anyio
    from fastapi import APIRouter, Request
    from urllib.parse import unquote
    from server.team_feedback import FeedbackError, packet, failure
    from ai_assistant.feedback_excel_import import preview_workbook, ExcelImportError, MAX_BYTES
    router=APIRouter(prefix='/ai/excel-batches')

    def context(state):
        client,identity,authorize,_=native_context(state)
        current=client._session()[0]
        store=ExcelFeedbackBatches(client.connection.folder.parent/'feedback-excel-batches',actor_scope(current),authorize)
        return client,identity,authorize,store

    def admit(request,list_request=False):
        if not allowed(request,native=True):raise FeedbackError('desktop_required',403)
        origins=request.headers.getlist('origin')
        if origins and (len(origins)!=1 or origins[0] not in (str(request.base_url).rstrip('/'),'dsh-app://app')):
            raise FeedbackError('desktop_required',403)
        if request.query_params and (not list_request or set(request.query_params)-{'offset','limit','status'} or any(len(request.query_params.getlist(key))!=1 for key in request.query_params)):raise FeedbackError('invalid_request',400)

    async def body(request,maximum=8*1024*1024):
        raw=bytearray()
        async for chunk in request.stream():
            if len(raw)+len(chunk)>maximum:raise FeedbackError('request_too_large',413)
            raw.extend(chunk)
        return bytes(raw)

    async def dispatch(request,ref=None,operation='read'):
        try:
            admit(request,operation=='list')
            client,identity,authorize,store=await anyio.to_thread.run_sync(context,request.app.state)
            if operation in ('prepare','propose') or request.headers.get('x-somnus-import-session-id'):
                expected=request.headers.get('x-somnus-import-account-key','')
                base_authorize=authorize
                def fenced_authorize():
                    base_authorize()
                    gate=request.app.state.desktop_login_gate.status()
                    key=str(gate.get('instance_id'))+':'+str(gate.get('generation'))+':'+str(gate.get('account_scope')) if gate.get('authenticated') else ''
                    if not expected or key!=expected:raise FeedbackError('draft_scope_changed',409)
                authorize=fenced_authorize
                store.authorize=authorize
                await anyio.to_thread.run_sync(authorize)
            if operation=='list':
                try:offset=int(request.query_params.get('offset','0'));limit=int(request.query_params.get('limit','20'))
                except ValueError:raise FeedbackError('invalid_request',400) from None
                result=await anyio.to_thread.run_sync(store.list_batches,offset,limit,request.query_params.get('status','pending'))
            elif operation=='prepare':
                headers=request.headers.getlist('x-somnus-import')
                if len(headers)!=1 or len(headers[0])>12000:raise FeedbackError('invalid_request',400)
                try:meta=json.loads(unquote(headers[0]))
                except (ValueError,UnicodeError):raise FeedbackError('invalid_request',400) from None
                if not isinstance(meta,dict) or set(meta)-{'resource_id','filename','session_id','mapping','sheet','header_row','row_start','row_end'}:
                    raise FeedbackError('invalid_request',400)
                resource=meta.get('resource_id','');filename=meta.get('filename','')
                if not isinstance(resource,str) or not re.fullmatch('sha256:[a-f0-9]{64}',resource):raise FeedbackError('invalid_request',400)
                if not isinstance(filename,str) or len(filename)>128 or re.search(r'[/\\\x00-\x1f]',filename) or not filename.lower().endswith('.xlsx'):
                    raise FeedbackError('invalid_request',400)
                raw=await body(request,MAX_BYTES)
                if 'sha256:'+hashlib.sha256(raw).hexdigest()!=resource:raise FeedbackError('invalid_request',400)
                def parse():
                    authorize()
                    preview=preview_workbook(raw,filename,source_id=resource,sheet=meta.get('sheet'),header_row=meta.get('header_row',1),mapping=meta.get('mapping'))
                    if meta.get('sheet') is None and len(preview['sheets'])>1:
                        return dict(requires_sheet_selection=True,sheets=preview['sheets'],source=dict(filename=filename,sha256=preview['sha256'],resource_id=resource))
                    if 'row_start' in meta or 'row_end' in meta:
                        start,end=meta.get('row_start'),meta.get('row_end')
                        if type(start) is not int or type(end) is not int or start<=meta.get('header_row',1) or end<start or end-start>=100:
                            raise FeedbackError('excel_row_limit',400)
                        preview['rows']=[row for row in preview['rows'] if start<=row['source']['row']<=end]
                    return store.prepare(preview,filename,meta.get('session_id'))
                result=await anyio.to_thread.run_sync(parse)
            elif operation=='read':result=await anyio.to_thread.run_sync(store.read,ref,request.headers.get('x-somnus-import-session-id'))
            elif operation=='discard':
                if request.headers.get('content-type','').partition(';')[0]!='application/json':raise FeedbackError('invalid_request',400)
                try:data=json.loads(await body(request,4096))
                except (ValueError,UnicodeError):raise FeedbackError('invalid_request',400) from None
                if not isinstance(data,dict) or set(data)!={'expected_batch_scope'}:raise FeedbackError('invalid_request',400)
                result=await anyio.to_thread.run_sync(store.discard,ref,data['expected_batch_scope'])
            else:
                if request.headers.get('content-type','').partition(';')[0]!='application/json':raise FeedbackError('invalid_request',400)
                try:data=json.loads(await body(request))
                except (ValueError,UnicodeError):raise FeedbackError('invalid_request',400) from None
                if not isinstance(data,dict):raise FeedbackError('invalid_request',400)
                keys={'expected_batch_scope','expected_version','items'} if operation in ('review','propose') else {'expected_batch_scope','expected_version','item_ids','confirmed'}
                if operation=='propose':keys.add('session_id')
                if set(data)!=keys:raise FeedbackError('invalid_request',400)
                if operation in ('review','propose'):
                    result=await anyio.to_thread.run_sync(lambda:store.review(ref,data['expected_batch_scope'],data['expected_version'],data['items'],
                        session_id=data['session_id'] if operation=='propose' else None))
                else:
                    result=await anyio.to_thread.run_sync(lambda:store.submit(ref,data['expected_batch_scope'],data['expected_version'],data['item_ids'],client,identity,confirmed=data['confirmed']))
            await anyio.to_thread.run_sync(authorize)
            return packet(result)
        except (FeedbackError,DraftError) as exc:return failure(FeedbackError(exc.code,exc.status))
        except ExcelImportError as exc:return failure(FeedbackError(exc.code,400))
        except Exception:return failure(FeedbackError('draft_unavailable',503))

    @router.post('/prepare')
    async def prepare_batch(request:Request):return await dispatch(request,operation='prepare')
    @router.get('')
    async def list_batches(request:Request):return await dispatch(request,operation='list')
    @router.get('/{ref}')
    async def read_batch(request:Request,ref:str):return await dispatch(request,ref)
    @router.post('/{ref}/review')
    async def review_batch(request:Request,ref:str):return await dispatch(request,ref,'review')
    @router.post('/{ref}/propose')
    async def propose_batch(request:Request,ref:str):return await dispatch(request,ref,'propose')
    @router.post('/{ref}/submit')
    async def submit_batch(request:Request,ref:str):return await dispatch(request,ref,'submit')
    @router.delete('/{ref}')
    async def discard_batch(request:Request,ref:str):return await dispatch(request,ref,'discard')
    return router


def create_feedback_draft_list_router(allowed):
    """Native unified index: merge before paginating; model permissions are unchanged."""
    import anyio
    from fastapi import APIRouter,Request
    from server.team_feedback import FeedbackError,failure,packet
    from server.feedback_chat_drafts import ChatFeedbackDrafts
    router=APIRouter()
    @router.get('/ai/feedback-drafts')
    async def list_feedback_drafts(request:Request):
        try:
            if not allowed(request,native=True):raise FeedbackError('desktop_required',403)
            origins=request.headers.getlist('origin')
            if origins and (len(origins)!=1 or origins[0] not in (str(request.base_url).rstrip('/'),'dsh-app://app')):raise FeedbackError('desktop_required',403)
            query=request.query_params
            if set(query)-{'offset','limit','status'} or any(len(query.getlist(key))!=1 for key in query):raise FeedbackError('invalid_request',400)
            try:offset=int(query.get('offset','0'));limit=int(query.get('limit','20'))
            except ValueError:raise FeedbackError('invalid_request',400) from None
            status=query.get('status','pending')
            if offset<0 or not 1<=limit<=100 or status not in ('pending','committed','all'):raise FeedbackError('invalid_request',400)
            def collect():
                client,identity,authorize,_=native_context(request.app.state)
                current=client._session()[0];scope=actor_scope(current);directory=client.connection.folder.parent
                chat=ChatFeedbackDrafts(directory/'feedback-chat-drafts',scope,authorize)
                excel=ExcelFeedbackBatches(directory/'feedback-excel-batches',scope,authorize)
                items=chat.summaries();page=0
                while True:
                    result=excel.list_batches(page,100,'all')
                    items.extend(dict(kind='excel',id=row['batch_ref'],**{k:v for k,v in row.items() if k!='batch_ref'}) for row in result['items'])
                    page+=len(result['items'])
                    if page>=result['total']:break
                items=[item for item in items if status=='all' or (item['status']=='committed')==(status=='committed')]
                items.sort(key=lambda item:(-(item.get('created_at') or 0),item['kind'],item['id']))
                authorize()
                return dict(draft_scope=scope,items=items[offset:offset+limit],total=len(items),offset=offset,limit=limit,status=status)
            result=await anyio.to_thread.run_sync(collect)
            return packet(result)
        except (FeedbackError,DraftError) as error:return failure(FeedbackError(error.code,error.status))
    return router

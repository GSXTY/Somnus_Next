"""Explicit bounded App AI jobs; durable claims precede all provider calls."""
import json
import uuid
from data_gateway.accounts import AccountError

def latest(db,ident):
    row=db.execute("SELECT new_json FROM feedback_detail_events WHERE issue_id=? AND json_extract(new_json,'$.app_ai') IS NOT NULL ORDER BY id DESC LIMIT 1",(ident,)).fetchone()
    return json.loads(row[0])['app_ai'] if row else None

def event(db,ident,actor,value,now,**extra):
    db.execute('INSERT INTO feedback_detail_events(issue_id,actor_id,old_json,new_json,created_at) VALUES (?,?,?,?,?)',
        (ident,actor,'{}',json.dumps(dict(app_ai=value,**extra),ensure_ascii=False),now))

def run(store,token,body,*,automatic=False):
    from data_gateway.feedback import fail,PUBLIC_COLUMNS
    if not isinstance(body,dict) or set(body)-{'items','retry_failed'} or not isinstance(body.get('items'),list) or not 1<=len(body['items'])<=5 or type(body.get('retry_failed',False)) is not bool:raise fail()
    requests=body['items'];seen=set()
    for item in requests:
        if not isinstance(item,dict) or set(item)!={'id','expected_version'}:raise fail()
        store._ident(item['id'])
        if item['id'] in seen:raise fail()
        seen.add(item['id'])
    with store._user(token) as user:
        capability=getattr(store,'_automatic_app_analysis_user',None)
        local_auto=automatic and callable(capability) and capability()==user['id']
        if user['role']!='admin' and not local_auto:raise fail('forbidden','Administrator access is required',403)
        if store.weekly_ai is None:raise fail('ai_unavailable','App feedback AI is not configured',503)
        store.weekly_ai.weekly_profile() # Validate readiness without a paid request.
        deferred=[]
        claims=[];batch=uuid.uuid4().hex;now=int(store.clock())
        with store._db(write=True) as db:
            for item in requests:
                row=db.execute('SELECT '+PUBLIC_COLUMNS+',raw_text FROM feedback_issues WHERE id=?',(item['id'],)).fetchone()
                if row is None or row['source']!='mobile_app':raise fail('not_found','App feedback not found',404)
                store._active(row);store._check_version(row,item['expected_version'],True)
                human=db.execute("SELECT new_json FROM feedback_detail_events WHERE issue_id=? AND json_extract(new_json,'$.app_review_hash') IS NOT NULL ORDER BY id DESC LIMIT 1",(item['id'],)).fetchone()
                if human and 'app_ai' not in json.loads(human[0]):raise fail('app_ai_manual_protected','Human-reviewed feedback will not be replaced by AI',409)
                previous=latest(db,item['id'])
                if previous:
                    same=previous.get('source_hash')==row['payload_hash']
                    if previous['state']=='pending':raise fail('app_ai_pending','An App AI request may still be running; refresh its status',409)
                    if same and previous['state']=='ready':continue
                    if same and previous.get('attempts',1)>=2:raise fail('app_ai_budget_reached','The explicit App AI attempt limit has been reached',409)
                    if same and previous['state']!='not_attempted' and not body.get('retry_failed',False):raise fail('app_ai_retry_required','A retry may incur another model request; retry explicitly',409)
                content=row['raw_text']
                if not content.strip():raise fail('app_ai_empty','App source text is empty',409)
                if len(content.encode())>30000:raise fail('request_too_large','Narrow this source before AI analysis',413)
                claim=dict(state='pending',source_hash=row['payload_hash'],version=row['version'],batch_id=batch,
                    attempts=(previous.get('attempts',1) if previous and previous.get('source_hash')==row['payload_hash'] else 0)+1,provider_attempted=True,
                    error_code=None,priority_suggestion=None,theme=None,generated_at=now)
                claims.append(dict(id=row['id'],content=content,claim=claim))
            if len(json.dumps([dict(id=item['id'],content=item['content']) for item in claims],ensure_ascii=False).encode())>30000:raise fail('request_too_large','The App AI batch exceeds 30KB',413)
            if getattr(store.weekly_ai,'single_item_claims',False) is True and len(claims)>1:
                deferred_ids={item['id'] for item in claims[1:]}
                deferred=[item for item in requests if item['id'] in deferred_ids]
                claims=claims[:1]
            for item in claims:event(db,item['id'],user['id'],item['claim'],now)
        if claims:
            try:
                response=store.weekly_ai.app_analysis(dict(items=[dict(id=item['id'],content=item['content']) for item in claims]),user['id'])
                outputs={item['id']:item for item in response['items']}
                per_errors={item['id']:item['error_code'] for item in response.get('errors',[])}
                skipped=set(response.get('skipped',[]));error=None
            except AccountError as failure:
                outputs={};per_errors={};skipped=set();error=failure.code
            except Exception:
                outputs={};per_errors={};skipped=set();error='ai_provider_failed'
            with store._db(write=True) as db:
                # Auth may expire while the model runs. Preserve the paid claim,
                # but do not publish if account authorization no longer holds.
                try:
                    current_user=store.accounts.me(token)
                    authorized=current_user['role']=='admin' or local_auto and current_user['id']==user['id'] and current_user.get('active',True)
                except AccountError:authorized=False
                for item in claims:
                    ident=item['id'];claim=item['claim'];current=latest(db,ident)
                    row=db.execute('SELECT '+PUBLIC_COLUMNS+' FROM feedback_issues WHERE id=?',(ident,)).fetchone()
                    if current is None or current.get('batch_id')!=batch:continue
                    value=dict(claim,generated_at=int(store.clock()))
                    if not authorized or row is None or row['withdrawn'] or row['payload_hash']!=claim['source_hash'] or row['version']!=claim['version']:
                        value.update(state='stale',error_code='app_ai_source_changed')
                    elif ident in skipped:
                        value.update(state='not_attempted',provider_attempted=False,attempts=max(0,claim['attempts']-1),error_code=None)
                    elif error or ident in per_errors:
                        value.update(state='failed',error_code=error or per_errors[ident])
                    else:
                        result=outputs.get(ident)
                        if not result:
                            value.update(state='failed',error_code='invalid_ai_response')
                        else:
                            value.update(state='ready',priority_suggestion=result['priority_suggestion'],theme=result['theme'])
                            detail=db.execute('SELECT structured_json FROM feedback_issues WHERE id=?',(ident,)).fetchone()[0]
                            detail=json.loads(detail or '{}');detail['issue_type']=result['issue_type']
                            # Product, priority and handling status remain human-controlled.
                            db.execute("UPDATE feedback_issues SET title=?,summary=?,category=?,issue_type=?,structured_json=?,classification='rules',updated_at=? WHERE id=?",
                                (result['title'],result['summary'],result['category'],result['issue_type'],json.dumps(detail,ensure_ascii=False),int(store.clock()),ident))
                            event(db,ident,user['id'],value,int(store.clock()),app_review_hash=claim['source_hash'])
                            continue
                    event(db,ident,user['id'],value,int(store.clock()))
        if deferred:
            with store._db() as db:completed=latest(db,claims[0]['id'])
            if completed and completed['state']=='ready':
                run(store,token,dict(items=deferred,**({'retry_failed':True} if body.get('retry_failed') else {})),automatic=automatic)
        with store._db() as db:
            return dict(items=[store._dto(db.execute('SELECT '+PUBLIC_COLUMNS+' FROM feedback_issues WHERE id=?',(item['id'],)).fetchone(),user) for item in requests])

"""Closed native bridge additions for manual workflow; never changes source routing."""

import hashlib

import re
from contextvars import ContextVar
TRANSPORT_SOURCE=ContextVar('manual_feedback_transport_source',default=None)

def note_transport_source(kind,scope_suffix=''):
    TRANSPORT_SOURCE.set(dict(kind=kind,scope_suffix=scope_suffix))



OPERATIONS={'handling','handling_mutate','handling_events','handling_operation'}

FILTERS={'handling_status','followed','backlog'}



def install(namespace):

    old_prepare=namespace['prepare'];old_issue=namespace['_issue'];old_overview=namespace['_overview'];client=namespace['FeedbackClient'];old_call=client.call

    Error=namespace['FeedbackError'];invalid=namespace['_invalid_response']

    def actor(value):

        if not isinstance(value,dict) or not all(isinstance(value.get(k),str) and len(value[k])<=120 for k in ('id','username','display_name')) or not re.fullmatch('[a-f0-9]{32}',value['id']):invalid()

        return {k:value[k] for k in ('id','username','display_name')}

    def handling(value):

        if not isinstance(value,dict) or value.get('status') not in namespace['STATUSES'] or type(value.get('version')) is not int or value['version']<1:invalid()

        if value.get('priority') not in namespace['PRIORITIES']:invalid()

        rights=value.get('permissions')

        if not isinstance(rights,dict) or any(type(rights.get(k)) is not bool for k in ('can_claim','can_note','can_transition','can_assign','can_priority','can_reopen')):invalid()

        if any(type(value.get(k)) is not bool for k in ('recorded','priority_explicit','source_updated')):invalid()

        for k in ('resolution','closed_reason','last_followup_preview'):

            if not isinstance(value.get(k),str) or len(value[k])>4000:invalid()

        if value.get('assignee') is not None:

            actor(value['assignee'])

            if type(value['assignee'].get('active')) is not bool:invalid()

        for k in ('updated_at','first_followed_at','last_followup_at','resolved_at','closed_at'):

            if value.get(k) is not None and (type(value[k]) is not int or value[k]<0):invalid()

        return value

    def deletion_meta(value):
        if type(value.get('deletion_version')) is not int or value.get('deletion_version')!=1:return {}
        result={'deletion_version':1}
        for name in ('deletion_supported','can_view_deleted','deleted','can_delete','can_restore'):
            if name in value:
                if type(value[name]) is not bool:invalid()
                result[name]=value[name]
        if 'deleted_at' in value:
            if value['deleted_at'] is not None and (type(value['deleted_at']) is not int or value['deleted_at']<0):invalid()
            result['deleted_at']=value['deleted_at']
        if 'deleted_by' in value:result['deleted_by']=None if value['deleted_by'] is None else actor(value['deleted_by'])
        return result
    old_page=namespace['_page']
    def page(value,*args,**kwargs):return dict(old_page(value,*args,**kwargs),**deletion_meta(value))
    namespace['_page']=page
    def decorate(original,value,*args,**kwargs):

        result=original(value,*args,**kwargs)
        result.update(deletion_meta(value))

        if value.get('workflow_version')==1:

            result.update(workflow_version=1,handling_supported=value.get('handling_supported') is True)

            if value.get('direct_workflow_version')==1:result['direct_workflow_version']=1

            if value.get('lifecycle_version')==1:result['lifecycle_version']=1
            if value.get('effective_retraction_version')==1:result['effective_retraction_version']=1

            if 'handling' in value:result['handling']=handling(value['handling'])

            if 'source_hash' in value:

                if not isinstance(value['source_hash'],str) or not re.fullmatch('[a-f0-9]{64}',value['source_hash']):invalid()

                result['source_hash']=value['source_hash']

        return result

    def issue(value,*args,**kwargs):return decorate(old_issue,value,*args,**kwargs)

    def overview(value):

        result=old_overview(value)
        result.update(deletion_meta(value))

        if value.get('workflow_version')==1:

            h=value.get('handling')

            if not isinstance(h,dict):invalid()

            counts=h.get('counts',{});total=counts.get('total')

            if type(total) is not int or total<0 or sum(counts.get(s,-1) for s in namespace['STATUSES'])!=total:invalid()

            for name in ('resolved','in_progress','followed'):

                r=h.get('ratios',{}).get(name,{})

                if r.get('denominator')!=total or r.get('numerator')!=counts.get(name) or r.get('value')!=(counts[name]/total if total else None):invalid()

            pending=h.get('top_pending',[])

            if not isinstance(pending,list) or len(pending)>5:invalid()

            h=dict(h,top_pending=[issue(item) for item in pending])

            result.update(workflow_version=1,handling_supported=value.get('handling_supported') is True,handling=h,current_actor=actor(value.get('current_actor')))

            if value.get('direct_workflow_version')==1:result['direct_workflow_version']=1

            if value.get('lifecycle_version')==1:result['lifecycle_version']=1
            if value.get('effective_retraction_version')==1:result['effective_retraction_version']=1

        return result

    namespace['_issue']=issue;namespace['_overview']=overview

    def prepare(operation,**kwargs):

        if operation in OPERATIONS:

            ident=kwargs.get('ident');body=kwargs.get('body');query=kwargs.get('query') or {};opid=kwargs.get('attachment_ident')

            if not isinstance(ident,str) or not re.fullmatch('[a-f0-9]{32}',ident):raise ValueError()

            if any(kwargs.get(k) is not None for k in ('content_type','attachment_id')):raise ValueError()

            suffix='issues/'+ident+'/handling'

            if operation=='handling_operation':

                if not isinstance(opid,str) or not re.fullmatch('[A-Za-z0-9_-]{16,100}',opid) or query:raise ValueError()

                suffix+='/operations/'+opid

            elif opid is not None:raise ValueError()

            if operation=='handling_events':

                if set(query)-{'offset','limit'}:raise ValueError()

                clean={}

                for k,v in query.items():

                    if not isinstance(v,str) or not re.fullmatch('[0-9]{1,6}',v):raise ValueError()

                    n=int(v)

                    if not (1<=n<=10 if k=='limit' else 0<=n<=20000):raise ValueError()

                    clean[k]=n

                suffix+='/events'

            else:

                if query:raise ValueError()

                clean={}

            if operation=='handling_mutate':

                if not isinstance(body,dict):raise ValueError()

                common={'action','expected_version','expected_source_hash','operation_id'}

                if not common<=set(body) or set(body)-common-{'note','reason','resolution','closed_reason','priority','status','assignee_id','target_event_id'}:raise ValueError()

                return suffix,'POST',body,clean

            if body is not None:raise ValueError()

            return suffix,'GET',None,clean

        query=dict(kwargs.get('query') or {});deleted_view=query.get('view')=='deleted'
        if deleted_view:
            if operation not in ('overview','issues','export_csv'):raise ValueError()
            query.pop('view')
        extras={k:query.pop(k) for k in list(query) if k in FILTERS or k in ('assignee_id','priority') and operation=='overview' or k in ('status','status_group','q') and operation=='overview'}

        if query.get('assignee_id')=='me':extras['assignee_id']=query.pop('assignee_id')

        for k,v in extras.items():

            choices={'handling_status':(*namespace['STATUSES'],'open'),'followed':('yes','no'),'backlog':('older7','older30'),'priority':(*namespace['PRIORITIES'],'high'),'status':namespace['STATUSES'],'status_group':('active','finished','open')}

            if k in choices and v not in choices[k]:raise ValueError()

            if k=='assignee_id' and v not in ('me','unassigned') and not (isinstance(v,str) and re.fullmatch('[a-f0-9]{32}',v)):raise ValueError()

            if k=='q' and (not isinstance(v,str) or not 1<=len(v)<=64):raise ValueError()

        kwargs['query']=query

        suffix,method,body,clean=old_prepare(operation,**kwargs);clean.update(extras)
        if deleted_view:clean['view']='deleted'

        return suffix,method,body,clean

    namespace['prepare']=prepare

    def call(self,operation,**kwargs):
        TRANSPORT_SOURCE.set(None)

        if operation not in OPERATIONS:

            if operation=='assignees':

                try:suffix,method,body,query=prepare(operation,ident=kwargs.get('ident'),body=kwargs.get('body'),query=kwargs.get('query'))

                except (ValueError,TypeError):raise Error('invalid_request',400) from None

                raw=self._transport(suffix,method=method,body=body,query=query,expected_identity=kwargs.get('expected_identity'),authorize=kwargs.get('authorize'))

                if not isinstance(raw.get('items'),list) or len(raw['items'])>100:invalid()

                result={'items':[]}

                if raw.get('direct_workflow_version')==1:result['direct_workflow_version']=1

                for item in raw['items']:

                    clean=actor(item)

                    if 'active' in item and type(item['active']) is not bool:invalid()

                    if 'active' in item:clean['active']=item['active']

                    result['items'].append(clean)

            elif operation=='issue':
                # The legacy cleaner intentionally returns only {issue}; preserve
                # validated packet capabilities before that projection loses them.
                try:suffix,method,body,query=prepare(operation,ident=kwargs.get('ident'),body=kwargs.get('body'),query=kwargs.get('query'),attachment_ident=kwargs.get('attachment_ident'),content_type=kwargs.get('content_type'),attachment_id=kwargs.get('attachment_id'))
                except (ValueError,TypeError):raise Error('invalid_request',400) from None
                before,_,identity=self._session()
                if kwargs.get('expected_identity') is not None and kwargs['expected_identity']!=identity:raise Error('settings_changed',409)
                raw=self._transport(suffix,method=method,body=body,query=query,expected_identity=identity,authorize=kwargs.get('authorize'))
                if self._session()[2]!=identity:raise Error('settings_changed',409)
                if not isinstance(raw,dict):invalid()
                cleaned=namespace['_issue'](raw.get('issue'),admin=before.get('account_session',{}).get('user',{}).get('role')=='admin')
                if cleaned['id']!=kwargs.get('ident'):invalid()
                result=dict(issue=cleaned,**deletion_meta(raw))
                if type(raw.get('workflow_version')) is int and raw['workflow_version']==1 and raw.get('handling_supported') is True:
                    record=handling(cleaned.get('handling'))
                    result.update(workflow_version=1,handling_supported=True)
                    cleaned.update(workflow_version=1,handling_supported=True)
                    for name in ('direct_workflow_version','lifecycle_version','effective_retraction_version'):
                        if type(raw.get(name)) is int and raw[name]==1 and type(record.get(name)) is int and record[name]==1:result[name]=cleaned[name]=1
                    if raw.get('current_actor') is not None:
                        current=actor(raw['current_actor'])
                        if current['id']!=before.get('account_session',{}).get('user',{}).get('id'):raise Error('settings_changed',409)
                        result['current_actor']=cleaned['current_actor']=current
            else:result=old_call(self,operation,**kwargs)

            # Current account and actual server origin isolate drafts. Local source

            # identity is also included, without exposing a token or source content.

            if isinstance(result,dict):

                value,_,_=self._session();scope=value['url']+'\n'+value['account_session']['user']['id']+'\nmanual'



                provenance=TRANSPORT_SOURCE.get()
                if provenance and provenance['kind']=='local_legacy_test':scope+=provenance['scope_suffix']
                if provenance:result['data_source']=dict(kind=provenance['kind'],label='服务器共享人工反馈' if provenance['kind']=='server_shared' else '本机旧工具测试数据',production_writes=provenance['kind']=='server_shared')

                result['viewer_scope']=hashlib.sha256(scope.encode()).hexdigest()
                if operation=='issue':result['issue']['viewer_scope']=result['viewer_scope']

            return result

        try:suffix,method,body,query=prepare(operation,ident=kwargs.get('ident'),body=kwargs.get('body'),query=kwargs.get('query'),attachment_ident=kwargs.get('attachment_ident'))

        except (ValueError,TypeError):raise Error('invalid_request',400) from None

        value=self._transport(suffix,method=method,body=body,query=query,expected_identity=kwargs.get('expected_identity'),authorize=kwargs.get('authorize'))

        if value.get('workflow_version')!=1:raise Error('feature_upgrade_required',409)

        if operation=='handling_events':

            if not isinstance(value.get('items'),list) or len(value['items'])>10 or type(value.get('total')) is not int:invalid()

            public=('id','version','action','actor','old_status','new_status','note','reason','resolution','closed_reason','operation_id','source_hash','meaningful','created_at','changes','legacy_baseline','direct_workflow_version','lifecycle_version','is_progress','can_edit','can_retract','edited','retracted','target_event_id','edited_at','retracted_at','editor','retractor','original_note','can_view_source_details','can_view_raw','actor_name_basis','changes_truncated','change_lengths','deletion_version','effective_retraction_version','can_retract_effective','effective_retracted','effective_retracted_at','effective_retractor','effective_retraction_blocked_reason','counts_as_followup','original_meaningful')

            for event in value['items']:

                if not isinstance(event.get('id'),str) or not event['id'].isdigit():invalid()

                actor(event.get('actor'))
                if event.get('effective_retraction_version')==1:
                    for key in ('can_retract_effective','effective_retracted','counts_as_followup','original_meaningful'):
                        if type(event.get(key)) is not bool:invalid()
                    if event.get('effective_retractor') is not None:actor(event['effective_retractor'])
                    if event.get('effective_retracted_at') is not None and (type(event['effective_retracted_at']) is not int or event['effective_retracted_at']<0):invalid()
                    if event.get('effective_retraction_blocked_reason') not in (None,'unsupported_event','already_retracted','not_author','record_not_loaded','terminal_record','return_queue_first','issue_deleted'):invalid()

                if event.get('lifecycle_version')==1:

                    if event.get('action')=='source_edit':
                        if event.get('is_progress') is not False or event.get('can_edit') is not False or event.get('can_retract') is not False:invalid()
                        if type(event.get('can_view_source_details')) is not bool or type(event.get('changes_truncated')) is not bool or event.get('actor_name_basis') not in ('current_account','unknown'):invalid()
                        if event.get('version') is not None or event.get('source_hash') is not None:invalid()
                    for name in ('is_progress','can_edit','can_retract','edited','retracted'):

                        if type(event.get(name)) is not bool:invalid()

                    for name in ('editor','retractor'):

                        if event.get(name) is not None:actor(event[name])

                    for name in ('edited_at','retracted_at'):

                        if event.get(name) is not None and (type(event[name]) is not int or event[name]<0):invalid()

                    if event.get('target_event_id') is not None and (not isinstance(event['target_event_id'],str) or not event['target_event_id'].isdigit()):invalid()

                    if event.get('original_note') is not None and (not isinstance(event['original_note'],str) or len(event['original_note'])>4000):invalid()

            result={k:value.get(k) for k in ('workflow_version','id','total','offset','limit','coverage_basis','legacy_history_preserved','direct_workflow_version')};result['items']=[{k:e.get(k) for k in public} for e in value['items']]

        else:

            result=dict(workflow_version=1,handling_supported=True,current_actor=actor(value.get('current_actor')),handling=handling(value.get('handling')))

            if operation=='handling':

                source=value.get('source',{})

                if not isinstance(source.get('source_hash'),str) or not re.fullmatch('[a-f0-9]{64}',source['source_hash']):invalid()

                result['source']={'source_hash':source['source_hash']}

            else:

                receipt=value.get('receipt',{})

                if not isinstance(receipt.get('event_id'),str) or not receipt['event_id'].isdigit() or not isinstance(receipt.get('operation_id'),str) or type(receipt.get('applied_version')) is not int:invalid()

                result.update(receipt=receipt,duplicate=value.get('duplicate') is True)

        result.update(deletion_meta(value))
        if value.get('direct_workflow_version')==1:result['direct_workflow_version']=1

        if value.get('lifecycle_version')==1:result['lifecycle_version']=1
        if value.get('effective_retraction_version')==1:result['effective_retraction_version']=1

        current,_,_=self._session();scope=current['url']+'\n'+current['account_session']['user']['id']+'\nmanual'



        provenance=TRANSPORT_SOURCE.get()
        if provenance and provenance['kind']=='local_legacy_test':scope+=provenance['scope_suffix']
        if provenance:result['data_source']=dict(kind=provenance['kind'],label='服务器共享人工反馈' if provenance['kind']=='server_shared' else '本机旧工具测试数据',production_writes=provenance['kind']=='server_shared')

        result['viewer_scope']=hashlib.sha256(scope.encode()).hexdigest()

        return result

    client.call=call

"""Structured manual feedback validation; source/customer originals stay private."""
from datetime import date

ISSUE_TYPES = ('产品Bug','呼吸舒适度','湿化与配件','使用咨询','功能需求','数据排查','其他')
FIELDS = ('feedback_date','firmware_version','issue_type','user_uid','customer_name','customer_tier','channel','description','module')
LIMITS = dict(module=80,firmware_version=80,user_uid=80,customer_name=120,customer_tier=80,channel=80,description=262144)


def field_text(value,limit,*,required=False):
    if not isinstance(value,str) or len(value)>limit or (required and not value.strip()):raise ValueError('Invalid feedback detail')
    if any(ord(c)<32 and c not in '\n\r\t' or ord(c)==127 for c in value) or len(value.encode('utf-8'))>262144:raise ValueError('Invalid feedback text')
    return value


def structured(value,*,partial=False):
    if not isinstance(value,dict) or set(value)-set(FIELDS):raise ValueError('Invalid structured feedback')
    if not partial and not {'feedback_date','issue_type','description'}<=set(value):raise ValueError('Feedback date, type and description are required')
    result={}
    for key,item in value.items():
        if key=='feedback_date':
            if not isinstance(item,str):raise ValueError('Invalid business date')
            parsed=date.fromisoformat(item)
            if not 2020<=parsed.year<=2100 or parsed.isoformat()!=item:raise ValueError('Invalid business date')
            result[key]=item
        elif key=='issue_type':
            result[key]=field_text(item,80,required=True)
        else:result[key]=field_text(item,LIMITS[key],required=key=='description')
    if not partial:
        for key in LIMITS:
            if key!='module':result.setdefault(key,'')
    return result


def prepare_create(body):
    result=dict(body)
    for key in ('notes','resolution'):
        if key in result:field_text(result[key],4000)
    if 'share_description' in result and type(result['share_description']) is not bool:raise ValueError('Invalid sharing decision')
    if 'structured' not in result:
        if result.get('share_description'):raise ValueError('Sharing requires structured description')
        return result
    detail=structured(result['structured']);result['structured']=detail
    if not result.get('summary'):
        if result.get('share_description') is not True:raise ValueError('Review a public summary before sharing')
        result['summary']=detail['description'].strip()[:1200]
    if not result.get('title'):
        result['title']=field_text(result['summary'],1200,required=True).strip().splitlines()[0][:120]
    # A separate imported transcript is evidence, never replaced by description.
    result.setdefault('raw_text','')
    return result


OPTION_KEYS=('product_models','firmware_versions','issue_types','modules','customer_tiers')
SORTS={
    'feedback_date_desc':'feedback_date IS NULL,feedback_date DESC,id DESC',
    'feedback_date_asc':'feedback_date IS NULL,feedback_date ASC,id ASC',
    'priority_asc':'priority ASC,updated_at DESC,id DESC',
    'updated_at_desc':'updated_at DESC,id DESC',
}


def options(value):
    if not isinstance(value,dict) or set(value)!=set(OPTION_KEYS):raise ValueError('Invalid shared options')
    result={}
    for key in OPTION_KEYS:
        items=value[key]
        if not isinstance(items,list) or len(items)>100:raise ValueError('Too many options')
        result[key]=[]
        for item in items:
            cleaned=field_text(item,80,required=True).strip()
            if cleaned not in result[key]:result[key].append(cleaned)
    import json
    if len(json.dumps(result,ensure_ascii=False).encode('utf-8'))>64*1024:raise ValueError('Shared options exceed 64KiB')
    return result


def status_fields(status,reason=None):
    if status not in ('new','in_progress','resolved','deferred','closed'):raise ValueError('Invalid status')
    reason=field_text(reason,1000) if reason is not None else ''
    if status in ('deferred','closed'):
        if not reason.strip():raise ValueError('Reason required')
    elif reason:raise ValueError('Unexpected reason')
    return status,reason


def bulk_body(body):
    import re
    if not isinstance(body,dict) or set(body)-{'client_id','ids','action','changes','expected_versions'} or not {'client_id','ids','action','changes'}<=set(body):raise ValueError('Invalid bulk action')
    if not isinstance(body['client_id'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,80}',body['client_id']):raise ValueError('Invalid client id')
    ids=body['ids']
    if not isinstance(ids,list) or not 1<=len(ids)<=50 or any(not isinstance(i,str) or not re.fullmatch(r'[a-f0-9]{32}',i) for i in ids) or len(set(ids))!=len(ids):raise ValueError('Invalid selected IDs')
    action,changes=body['action'],body['changes']
    keys={'assign':{'assignee_id'},'priority':{'priority'},'status':{'status','reason'},'archive':{'archived'}}
    if action not in keys or not isinstance(changes,dict) or set(changes)-keys[action] or not changes:raise ValueError('Invalid action')
    if action=='status':status_fields(changes.get('status'),changes.get('reason'))
    elif action=='priority' and changes.get('priority') not in ('P0','P1','P2','P3'):raise ValueError('Invalid priority')
    elif action=='archive' and type(changes.get('archived')) is not bool:raise ValueError('Invalid archive value')
    elif action=='assign' and changes.get('assignee_id') is not None and (not isinstance(changes['assignee_id'],str) or not re.fullmatch(r'[a-f0-9]{32}',changes['assignee_id'])):raise ValueError('Invalid assignee')
    result=dict(client_id=body['client_id'],ids=list(ids),action=action,changes=dict(changes))
    if 'expected_versions' in body:
        versions=body['expected_versions']
        if not isinstance(versions,dict) or set(versions)!=set(ids) or any(type(value) is not int or not 1<=value<=2**53-1 for value in versions.values()):raise ValueError('Invalid versions')
        result['expected_versions']=dict(versions)
    return result

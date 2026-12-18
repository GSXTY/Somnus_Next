"""Native-only team feedback bridge. Personal account credentials stay in the host."""
import base64
import hashlib
import json
import re
import socket
import ssl
from datetime import date
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPSHandler, ProxyHandler, Request as UrlRequest

import anyio
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

from server.business_connection import NoRedirect, SESSION, certificate, endpoint
from data_gateway.mobile_feedback import source_record as mobile_source_record, decimal_id
from data_gateway.feedback_details import ISSUE_TYPES, prepare_create, structured as validate_structured, field_text, SORTS, OPTION_KEYS, options as validate_options, bulk_body, status_fields

BODY_LIMIT = 512 * 1024
RESPONSE_LIMIT = 128 * 1024
RAW_RESPONSE_LIMIT = 1024 * 1024
CSV_LIMIT=4*1024*1024
IMAGE_LIMIT = 5 * 1024 * 1024
AI_BODY_LIMIT = 12 * 1024 * 1024
AI_IMAGE_LIMIT = 2 * 1024 * 1024
AI_PROFILE_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}\Z')
AI_ERRORS = {'rate_limited':429,'ai_unavailable':503, 'ai_busy':429, 'vision_not_supported':400,
             'ai_timeout':504, 'ai_provider_failed':502, 'invalid_ai_response':502}
IMAGE_TYPES = ('image/png', 'image/jpeg', 'image/webp')
IDENT = re.compile(r'[a-f0-9]{32}\Z')
CLIENT_ID = re.compile(r'[A-Za-z0-9_-]{16,80}\Z')
CATEGORIES = ('product', 'bug', 'service', 'feature', 'other')
STATUSES = ('new', 'in_progress', 'resolved', 'deferred', 'closed')
SOURCES = ('manual', 'chat_import', 'mobile_app')
PRIORITIES = ('P0', 'P1', 'P2', 'P3')
MESSAGES = {
    'effective_already_retracted':'\u8be5\u6709\u6548\u8bb0\u5f55\u5df2\u64a4\u9500\u3002',
    'effective_event_not_eligible':'\u6b64\u8bb0\u5f55\u4e0d\u652f\u6301\u64a4\u9500\u8ba1\u5165\u3002',
    'return_queue_first':'\u8bf7\u5148\u9000\u51fa\u8ddf\u8fdb\uff0c\u518d\u64a4\u9500\u65e7\u8bb0\u5f55\u3002',
    'terminal_record':'\u8bf7\u5148\u5904\u7406\u5f53\u524d\u7ec8\u6001\u8bb0\u5f55\u3002',
    'effective_event_not_found':'\u672a\u627e\u5230\u76ee\u6807\u8bb0\u5f55\u3002',
    'draft_corrupt':'This saved draft cannot be read. Keep your current input before discarding it.',
    'draft_storage_failed':'Local feedback draft storage is unavailable.',
    'draft_capacity_reached':'Local feedback drafts exceed the storage limit.',
    'draft_image_missing':'A saved draft image is missing. Keep your current draft and retry.',
    'draft_image_conflict':'This draft image changed. Retry with a new image identifier.',
    'invalid_draft_image':'The draft image is invalid.',
    'draft_image_corrupt':'A saved draft image is unavailable. Keep your current draft.',
    'draft_scope_changed':'The signed-in account or server changed. This draft request was not applied.',
    'draft_too_large':'Feedback drafts exceed the local storage limit.',
    'draft_unavailable':'Local feedback draft storage is unavailable.',
    'excel_row_limit':'每批最多100条，请明确选择工作表及原始Excel行范围后重试；没有截断或提交。',
    'draft_not_found':'The chat feedback draft was not found. Prepare a new draft explicitly.',
    'draft_expired':'The chat feedback draft expired. Review a newly prepared draft before submitting.',
    'draft_submission_locked':'Submission may already have reached the server. Retry the same reviewed content; do not create a new copy.',
    'invalid_draft':'The feedback draft is invalid.',
    'issue_version_required':'Reload this feedback before saving. This client must supply a record version.',
    'issue_version_conflict':'This feedback was changed by another operation. Reload it before saving your draft.',
    'invalid_feedback_option':'Choose an existing option maintained by an administrator. Refresh options and try again.',
    'local_feedback_unavailable':'Local legacy test data is unavailable. The production feedback server was not used.',
    'local_dataset_forbidden':'This local legacy test dataset is authorized only for its bound account and server.',
    'export_too_large':'Narrow the filters before exporting more than 1000 records or 4MiB.',
    'mobile_source_conflict': 'App source changed. Review the existing feedback before importing again.',
    'app_ai_pending':'An AI request may still be running. Refresh before trying again.',
    'app_ai_manual_protected':'Human-reviewed feedback will not be replaced by AI.',
    'app_ai_budget_reached':'This feedback has reached its AI attempt limit.',
    'app_ai_retry_required':'Review the failed request before explicitly retrying.',
    'app_ai_empty':'App source text is empty.',
    'app_ai_unavailable':'App AI analysis is unavailable in this session.',
    'source_scope_not_supported':'Weekly reports are not available separately for this source.',
    'local_app_sync_unavailable':'本地测试模式不连接 App 数据库；同步操作不可用。',
    'app_sync_unavailable':'App 反馈同步尚未配置，请联系管理员检查服务器连接。',
    'app_sync_busy':'App 反馈正在同步，请稍后刷新状态。',
    'app_sync_failed':'App 反馈同步未完成，请检查同步状态后重试。',
    'already_running':'App 反馈正在同步，请稍后刷新状态。',
    'ai_unavailable': 'Feedback AI is unavailable. You can still write feedback manually.',
    'ai_busy': 'Feedback AI is busy. Please try again shortly.',
    'vision_not_supported': 'The selected AI model does not support images.',
    'ai_timeout': 'Feedback AI timed out. Please try again.',
    'ai_provider_failed': 'Feedback AI could not complete the draft. Please try again.',
    'invalid_ai_response': 'Feedback AI returned an invalid draft. Please try again.',
    'issue_withdrawn': 'This feedback is withdrawn. Restore it before making changes.',
    'feature_upgrade_required': '服务器尚未启用团队反馈，请联系管理员升级。',
    'session_expired': '登录已失效，请重新登录。',
    'desktop_login_required': '请先登录 Somnus。',
    'desktop_required': '请在本机 Somnus 桌面中使用团队反馈。',
    'forbidden': '你没有权限执行此操作。',
    'not_found': '问题或周报不存在，或无权查看。',
    'invalid_request': '提交内容或查询条件不符合要求。',
    'request_too_large': '提交内容过大，请缩短记录后再试。',
    'tls_error': '服务器证书验证失败，请检查连接设置。',
    'timeout': '服务器响应超时，请稍后重试。',
    'connection_failed': '暂时无法连接服务器，请稍后重试。',
    'invalid_feedback_response': '服务器返回的团队反馈数据不符合要求。',
    'secure_storage_unavailable': '无法读取本机加密登录凭证，请重新登录。',
    'settings_changed': '账号或服务器设置已改变，请刷新后重试。',
    'conflict': '提交内容冲突，请刷新后重试。',
    'rate_limited': '操作过于频繁，请稍后重试。',
    'capacity_reached': '团队反馈存储已达到容量上限，请联系管理员归档后重试。',
    'unsupported_image': '仅支持不超过 5MiB 的 PNG、JPEG 或 WebP 图片。',
    'response_too_large': '服务器返回的内容超过大小限制，请联系管理员。',
    'invalid_attachment': '图片格式或内容无效，仅支持有效的 PNG、JPEG 和 WebP 静态图片。',
    'image_too_large': '每张图片不得超过 5MiB。',
}


class FeedbackError(ValueError):
    def __init__(self, code, status=400):
        self.code, self.status = code, status
        super().__init__(code)


class ImagePacket:
    def __init__(self, data, content_type):
        self.data, self.content_type = data, content_type


class CsvPacket(ImagePacket):
    pass


def image_bytes(data, content_type, *, response=False):
    code = 'invalid_feedback_response' if response else 'invalid_attachment'
    status = 502 if response else 415
    if isinstance(data,bytes) and len(data)>IMAGE_LIMIT and not response:
        raise FeedbackError('image_too_large',413)
    if (not isinstance(data, bytes) or not data or len(data) > IMAGE_LIMIT or content_type not in IMAGE_TYPES):
        raise FeedbackError(code, status)
    matches = (data.startswith(b'\x89PNG\r\n\x1a\n') if content_type == 'image/png' else
               data.startswith(b'\xff\xd8\xff') if content_type == 'image/jpeg' else
               len(data) >= 12 and data[:4] == b'RIFF' and data[8:12] == b'WEBP')
    if not matches:
        raise FeedbackError(code, status)
    return data


def _identity(value):
    """Bind transport results to the exact credential/config, not /me's revision writes."""
    session = value.get('account_session') or {}
    return (value.get('url'), value.get('auth_mode'), value.get('certificate_pem'), value.get('default_trust_version'),
            session.get('url'), session.get('token_encrypted'), session.get('expires_at'),
            json.dumps(session.get('user'), sort_keys=True, separators=(',', ':')))


def _invalid_response():
    raise FeedbackError('invalid_feedback_response', 502)


def _dict(value):
    if not isinstance(value, dict):
        _invalid_response()
    return value


def _text(value, maximum, *, empty=True):
    if not isinstance(value, str) or len(value) > maximum or (not empty and not value.strip()):
        _invalid_response()
    return value


def _int(value, maximum=10**12):
    if type(value) is not int or not 0 <= value <= maximum:
        _invalid_response()
    return value


def _bool(value):
    if type(value) is not bool:
        _invalid_response()
    return value


def _enum(value, choices):
    if value not in choices:
        _invalid_response()
    return value


def _ident(value):
    if not isinstance(value, str) or not IDENT.fullmatch(value):
        _invalid_response()
    return value


def _week(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        raise ValueError
    if date.fromisoformat(value).weekday() != 0:
        raise ValueError
    return value


def _date(value, *, minimum_year=2020):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        raise ValueError
    parsed=date.fromisoformat(value)
    if not minimum_year <= parsed.year <= 2100:
        raise ValueError
    return value


def _report_id(value):
    if not isinstance(value, str) or not value.startswith('week_'):
        raise ValueError
    _week(value[5:])
    return value


def _list(value, limit, cleaner):
    if not isinstance(value, list) or len(value) > limit:
        _invalid_response()
    return [cleaner(item) for item in value]


def _author(value):
    value = _dict(value)
    return {'id': _ident(value.get('id')), 'username': _text(value.get('username'), 64, empty=False),
            'display_name': _text(value.get('display_name'), 80)}


def _current_user(value):
    value=_dict(value)
    return dict(_author(value), role=_enum(value.get('role'),('admin','member')),active=_bool(value.get('active')))


def _issue(value, *, admin=False):
    value = _dict(value)
    withdrawal = {'withdrawn', 'withdrawn_at', 'can_withdraw'}
    if withdrawal & value.keys():
        if not withdrawal <= value.keys():
            _invalid_response()
        withdrawn = _bool(value['withdrawn'])
        withdrawn_at = None if value['withdrawn_at'] is None else _int(value['withdrawn_at'])
        can_withdraw = _bool(value['can_withdraw'])
        if withdrawn != (withdrawn_at is not None):
            _invalid_response()
    else:
        # A v2 server remains readable but cannot advertise withdrawal support.
        withdrawn, withdrawn_at, can_withdraw = False, None, False
    # Deliberate public projection: neither raw_text nor source_name can cross it.
    result = {'id': _ident(value.get('id')), 'title': _text(value.get('title'), 120, empty=False),
            'summary': _text(value.get('summary'), 1200, empty=False),
            'category': _enum(value.get('category'), CATEGORIES), 'product': _text(value.get('product'), 80),
            'source': _enum(value.get('source'), SOURCES), 'status': _enum(value.get('status'), STATUSES),
            'author': _author(value.get('author')), 'created_at': _int(value.get('created_at')),
            'updated_at': _int(value.get('updated_at')), 'can_view_raw': _bool(value.get('can_view_raw')),
            'can_update_status': _bool(value.get('can_update_status')),
            'can_manage': _bool(value.get('can_manage')), 'priority': _enum(value.get('priority'),PRIORITIES),
            'assignee': None if value.get('assignee') is None else _author(value['assignee']),
            'archived': _bool(value.get('archived')), 'has_raw': _bool(value.get('has_raw')),
            'attachment_count': _int(value.get('attachment_count'),10),
            'resolved_at': None if value.get('resolved_at') is None else _int(value['resolved_at']),
            'classification': _enum(value.get('classification'), ('rules', 'manual')),
            'withdrawn': withdrawn, 'withdrawn_at': withdrawn_at, 'can_withdraw': can_withdraw}
    if result['source'] == 'mobile_app':
        ref = _dict(value.get('external_ref'))
        try:
            external_id = decimal_id(ref.get('id'), minimum=1, maximum=9223372036854775807, nullable=False)
        except (ValueError, TypeError):
            _invalid_response()
        if ref.get('table') != 'user_feedback' or set(ref) != {'table', 'id'}:
            _invalid_response()
        result['external_ref'] = {'table': 'user_feedback', 'id': external_id}
        try:result['app_userid']=decimal_id(value.get('app_userid'),minimum=0,maximum=9223372036854775807,nullable=True)
        except (ValueError,TypeError):_invalid_response()
        if 'author_kind' in value:
            result['author_kind'] = _enum(value['author_kind'], ('system','person'))
        if 'app_content_preview' in value:
            result['app_content_preview'] = _text(value['app_content_preview'],160)
        if 'app_review' in value:
            review=_dict(value['app_review'])
            result['app_review']=dict(state=_enum(review.get('state'),('pending','organized')),source_updated=_bool(review.get('source_updated')))
        if 'can_organize' in value:result['can_organize']=_bool(value['can_organize'])
        if 'app_ai' in value:
            ai=value['app_ai']
            if ai is None:result['app_ai']=None
            else:
                ai=_dict(ai);result['app_ai']=dict(state=_enum(ai.get('state'),('pending','ready','failed','stale','not_attempted')),error_code=None if ai.get('error_code') is None else _enum(ai['error_code'],(*AI_ERRORS,'app_ai_source_changed')),priority_suggestion=None if ai.get('priority_suggestion') is None else _enum(ai['priority_suggestion'],PRIORITIES),theme=None if ai.get('theme') is None else _text(ai['theme'],120),can_retry=_bool(ai.get('can_retry')))
    detail_fields={'feedback_date','firmware_version','issue_type','notes','resolution','status_reason','closed_at','can_edit_details','can_update_processing'}
    if detail_fields & value.keys():
        if not detail_fields<=value.keys():_invalid_response()
        business_day=value['feedback_date']
        if business_day is not None:
            try:
                if not isinstance(business_day,str) or date.fromisoformat(business_day).isoformat()!=business_day:raise ValueError
            except ValueError:_invalid_response()
        result.update(feedback_date=business_day,firmware_version=_text(value['firmware_version'],80),
                      issue_type=_text(value['issue_type'],80),notes=_text(value['notes'],4000),resolution=_text(value['resolution'],4000),
                      status_reason=_text(value['status_reason'],1000),closed_at=None if value['closed_at'] is None else _int(value['closed_at']),
                      can_edit_details=_bool(value['can_edit_details']),can_update_processing=_bool(value['can_update_processing']))
        if 'processing_text_truncated' in value:result['processing_text_truncated']=_bool(value['processing_text_truncated'])
    if 'version' in value:
        result['version']=_int(value['version'],2**53-1)
        if result['version']<1:_invalid_response()
    if 'module' in value:result['module']=_text(value['module'],80)
    if result['can_view_raw'] and 'private_customer' in value:
        private=_dict(value['private_customer'])
        result['private_customer']={key:_text(private.get(key),limit) for key,limit in (('user_uid',80),('customer_name',120),('customer_tier',80))}
        if 'private_description_preview' in value:result['private_description_preview']=_text(value['private_description_preview'],160)
    if 'legacy_source' in value:
        legacy=_dict(value['legacy_source'])
        result['legacy_source']=dict(source_id=_text(legacy.get('source_id'),80),reporter_label=_text(legacy.get('reporter_label'),120),assignee_label=_text(legacy.get('assignee_label'),120),completion_provenance=_enum(legacy.get('completion_provenance'),('legacy_recorded_unverified',)),recorded_resolved_at=_text(legacy.get('recorded_resolved_at'),80))
    return result


def _counts(value, *, unassigned=False):
    value = _dict(value)
    result={key:_int(value.get(key)) for key in ('total','new','in_progress','resolved',*(('unassigned','high_priority_open') if unassigned else ()))}
    if 'deferred' in value or 'closed' in value:
        result.update(deferred=_int(value.get('deferred',0)),closed=_int(value.get('closed',0)))
    return result


def _app_sync(value):
    value=_dict(value)
    errors=('not_configured','source_not_allowed','source_read_failed','source_batch_truncated','invalid_source_record','sync_failed','sync_interrupted','lease_lost','invalid_cursor','invalid_batch_limit','capacity_reached','local_test_mode','source_session_expired','source_forbidden','source_query_rejected','source_unavailable')
    result=dict(state=_enum(value.get('state'),('not_configured','never_synced','running','success','failed')),
                last_success_at=None if value.get('last_success_at') is None else _int(value['last_success_at']),
                last_attempt_at=None if value.get('last_attempt_at') is None else _int(value['last_attempt_at']),
                error_code=None if value.get('error_code') is None else _enum(value['error_code'],errors),
                backfill_pending=_bool(value.get('backfill_pending')),
                supported=_bool(value['supported']) if 'supported' in value else False,
                can_sync=_bool(value['can_sync']) if 'can_sync' in value else False)
    if result['can_sync'] and not result['supported']:_invalid_response()
    return result


def _attachment(value):
    value=_dict(value)
    result={'id':_ident(value.get('id')),'mime':_enum(value.get('mime'),IMAGE_TYPES),
            'bytes':_int(value.get('bytes'),IMAGE_LIMIT),'width':_int(value.get('width'),8192),
            'height':_int(value.get('height'),8192),'created_at':_int(value.get('created_at')),
            'position':_int(value.get('position'),10)}
    if not result['bytes'] or not result['width'] or not result['height'] or result['width']*result['height']>12000000:
        _invalid_response()
    return result


def _overview(value):
    if type(value.get('schema_version')) is not int or value.get('schema_version') not in (2, 3):
        raise FeedbackError('feature_upgrade_required',503)
    latest=value.get('latest_weekly_report_id')
    if latest is not None:
        try:_report_id(latest)
        except ValueError:_invalid_response()
    def priority(row):
        row=_dict(row)
        return {'priority':_enum(row.get('priority'),PRIORITIES),'count':_int(row.get('count'))}
    def assigned(row):
        row=_dict(row)
        return {'assignee':None if row.get('assignee') is None else _author(row['assignee']),'count':_int(row.get('count'))}
    def trend(row):
        row=_dict(row)
        try:day=_date(row.get('date'),minimum_year=1970)
        except ValueError:_invalid_response()
        return {'date':day,'count':_int(row.get('count')),'resolved':_int(row.get('resolved'))}
    result={'enabled':_bool(value.get('enabled')),'schema_version':value['schema_version'],'current_user':_current_user(value.get('current_user')),
            'counts':_counts(value.get('counts'),unassigned=True),'categories':_groups(value.get('categories'),'category',5),
            'products':_groups(value.get('products'),'product',20),'priorities':_list(value.get('priorities'),4,priority),
            'assignees':_list(value.get('assignees'),101,assigned),'trend':_list(value.get('trend'),366,trend),
            'trend_bucket':_enum(value.get('trend_bucket'),('day','week','month','year')),'latest_weekly_report_id':latest}
    if 'app_ai' in value:
        ai=_dict(value['app_ai']);result['app_ai']={key:_bool(ai.get(key)) for key in ('supported','enabled','can_analyze')}
        if 'can_retry_failed' in ai:result['app_ai']['can_retry_failed']=_bool(ai['can_retry_failed'])
        if 'provider_origin' in ai:result['app_ai']['provider_origin']=_enum(ai['provider_origin'],('business_server_feedback_ai',))
        if 'status' in ai:
            result['app_ai']['status']=_enum(ai['status'],('ready','not_enabled','failed','pending'))
            result['app_ai']['error_code']=None if ai.get('error_code') is None else _enum(ai['error_code'],('ai_unavailable','ai_busy','ai_timeout','ai_provider_failed','invalid_ai_response','rate_limited','app_ai_source_changed'))
            result['app_ai']['next_retry_at']=None if ai.get('next_retry_at') is None else _int(ai['next_retry_at'])
    for flag in ('app_ai_supported','app_ai_can_run'):
        if flag in value:result[flag]=_bool(value[flag])
    if 'source_scoping_supported' in value:result['source_scoping_supported']=_bool(value['source_scoping_supported'])
    if value.get('source_group') is not None:result['source_group']=_enum(value['source_group'],('manual','mobile_app'))
    if 'weekly_supported' in value:result['weekly_supported']=_bool(value['weekly_supported'])
    if 'app_analysis' in value:
        app=_dict(value['app_analysis'])
        if app.get('date_basis')!='feedback_date':_invalid_response()
        result['app_analysis']=dict(date_basis='feedback_date',**{key:_int(app.get(key)) for key in ('known_users','known_userid_records','missing_userid_count','pending_organization','organized','unknown_date_count')})
        def app_user(row):
            row=_dict(row)
            try:uid=decimal_id(row.get('userid'),minimum=0,maximum=9223372036854775807,nullable=False)
            except (ValueError,TypeError):_invalid_response()
            return dict(userid=uid,count=_int(row.get('count')))
        result['app_analysis'].update(top_users=_list(app.get('top_users'),20,app_user),status_counts=_counts(app.get('status_counts')),priority_counts=_list(app.get('priority_counts'),4,priority))
        if 'sync_from' in app:result['app_analysis']['sync_from']=_date(app['sync_from'])
        if 'organized_categories' in app:
            result['app_analysis']['organized_categories']=_list(app['organized_categories'],5,lambda row:dict(category=_enum(_dict(row).get('category'),CATEGORIES),count=_int(row.get('count'))))
            if sum(row['count'] for row in result['app_analysis']['organized_categories'])!=result['app_analysis']['organized']:_invalid_response()
        if 'ai_counts' in app:
            counts=_dict(app['ai_counts']);keys=('ready','failed','pending','stale','unprocessed')
            result['app_analysis']['ai_counts']={key:_int(counts.get(key)) for key in ('total',*keys)}
            if sum(counts[key] for key in keys)!=counts['total'] or counts['total']!=result['counts']['total']:_invalid_response()
        if 'known_product_count' in app:
            known=_int(app['known_product_count']);unknown=_int(app.get('unknown_product_count'))
            if known+unknown!=result['counts']['total']:_invalid_response()
            result['app_analysis'].update(known_product_count=known,unknown_product_count=unknown)
        if 'organized_type_counts' in app:
            rows=_list(app['organized_type_counts'],100,lambda row:dict(issue_type=_text(_dict(row).get('issue_type'),80,empty=False),count=_int(row.get('count'))))
            missing=_int(app.get('organized_missing_type_count'))
            if sum(row['count'] for row in rows)+missing!=app['organized']:_invalid_response()
            result['app_analysis'].update(organized_type_counts=rows,organized_missing_type_count=missing)
        facts=result['app_analysis'];total=result['counts']['total']
        facts['unknown_date_scope']=_enum(app.get('unknown_date_scope'),('matching_filters_without_date_range',))
        if facts['known_userid_records']+facts['missing_userid_count']!=total or facts['known_users']>facts['known_userid_records'] or facts['pending_organization']+facts['organized']!=total or facts['status_counts']['total']!=total or sum(row['count'] for row in facts['priority_counts'])!=total:_invalid_response()
    if 'resolution_unknown_count' in value:
        result['resolution_unknown_count']=_int(value['resolution_unknown_count'])
    result['mobile_app_import_supported'] = _bool(value['mobile_app_import_supported']) if 'mobile_app_import_supported' in value else False
    if 'sources' in value:
        def source(row):
            row = _dict(row)
            return {'source': _enum(row.get('source'), SOURCES), 'count': _int(row.get('count'))}
        result['sources'] = _list(value['sources'], len(SOURCES), source)
        if len({row['source'] for row in result['sources']}) != len(result['sources']) or sum(row['count'] for row in result['sources']) != result['counts']['total']:
            _invalid_response()
    if 'app_sync' in value and (result['current_user']['role']=='admin' or (value.get('data_source') or {}).get('kind')=='local_legacy_test'):
        result['app_sync']=_app_sync(value['app_sync'])
    if 'recent7_count' in value:result['recent7_count']=_int(value['recent7_count'])
    if 'recent14_trend' in value:
        def daily(row):
            row=_dict(row)
            try:day=_date(row.get('date'),minimum_year=1970)
            except (ValueError,TypeError):_invalid_response()
            return dict(date=day,count=_int(row.get('count')))
        result['recent14_trend']=_list(value['recent14_trend'],14,daily)
    if 'data_source' in value:
        source=_dict(value['data_source'])
        if source.get('kind')!='local_legacy_test' or source.get('production_writes') is not False:_invalid_response()
        result['data_source']=dict(kind='local_legacy_test',label=_text(source.get('label'),80),production_writes=False)
        if value.get('local_weekly_preview_supported') is True:
            if value.get('local_weekly_date_basis')!='feedback_date':_invalid_response()
            result.update(local_weekly_preview_supported=True,local_weekly_date_basis='feedback_date',
                          local_weekly_unknown_date_count=_int(value.get('local_weekly_unknown_date_count')))
        def legacy_reporter(row):
            row=_dict(row);return dict(reporter_label=_text(row.get('reporter_label'),120),count=_int(row.get('count')),counts=_counts(row.get('counts')))
        result['legacy_reporters']=_list(value.get('legacy_reporters'),200,legacy_reporter)
        metrics=_dict(value.get('legacy_metrics'));average=metrics.get('average_recorded_resolution_days')
        if average is not None and (type(average) not in (int,float) or not 0<=average<100000):_invalid_response()
        result['legacy_metrics']=dict(average_recorded_resolution_days=average,sample_count=_int(metrics.get('sample_count')),basis=_enum(metrics.get('basis'),('legacy_recorded_calendar_dates_unverified',)))
    result['version_conflicts_supported']=_bool(value['version_conflicts_supported']) if 'version_conflicts_supported' in value else False
    result['dictionary_options_enforced']=_bool(value['dictionary_options_enforced']) if 'dictionary_options_enforced' in value else False
    result['manual_workflow_supported']=_bool(value['manual_workflow_supported']) if 'manual_workflow_supported' in value else False
    if result['manual_workflow_supported']:
        result['modules']=_groups(value.get('modules'),'module',20)
        result['module_other_count']=_int(value.get('module_other_count'))
        result['issue_type_other_count']=_int(value.get('issue_type_other_count'))
    result['structured_feedback_supported']=_bool(value['structured_feedback_supported']) if 'structured_feedback_supported' in value else False
    if result['structured_feedback_supported']:
        result['date_basis']=_enum(value.get('date_basis'),('created','feedback'))
        def firmware(row):
            row=_dict(row);return dict(firmware_version=_text(row.get('firmware_version'),80),count=_int(row.get('count')))
        def issue_type(row):
            row=_dict(row);return dict(issue_type=_text(row.get('issue_type'),80),count=_int(row.get('count')))
        def reporter(row):
            row=_dict(row)
            result=dict(reporter=_author(row.get('reporter')),count=_int(row.get('count')))
            if 'counts' in row:result['counts']=_counts(row['counts'])
            return result
        result.update(firmwares=_list(value.get('firmwares'),20,firmware),issue_types=_list(value.get('issue_types'),100,issue_type),
                      reporters=_list(value.get('reporters'),101,reporter),unknown_feedback_date_count=_int(value.get('unknown_feedback_date_count')))
        flow=_dict(value.get('workflow'))
        def numeric(item,maximum=None):
            if item is None:return None
            if type(item) not in (int,float) or not 0<=item or maximum is not None and item>maximum:_invalid_response()
            if item==float('inf') or item!=item:_invalid_response()
            return item
        result['workflow']={key:_int(flow.get(key)) for key in ('active_count','deferred_count','closed_count','resolution_sample_count')}
        result['workflow'].update(closure_rate=numeric(flow.get('closure_rate'),100),resolution_rate=numeric(flow.get('resolution_rate'),100),average_resolution_days=numeric(flow.get('average_resolution_days')))
        if 'top_uids' in value:
            def uid(row):
                row=_dict(row);return dict(namespace=_enum(row.get('namespace'),('manual_uid','app_userid')),uid=_text(row.get('uid'),80,empty=False),count=_int(row.get('count')))
            result['top_uids']=_list(value['top_uids'],10,uid)
    return result


def _groups(value, key, maximum=200):
    def group(row):
        row = _dict(row)
        name = _enum(row.get(key), CATEGORIES) if key == 'category' else _text(row.get(key), 80)
        return {key: name, 'count': _int(row.get('count'))}
    return _list(value, maximum, group)


def _meta(value):
    value = _dict(value)
    try:
        ident, start, end = _report_id(value.get('id')), _week(value.get('week_start')), _week(value.get('week_end'))
        if ident != 'week_' + start or (date.fromisoformat(end) - date.fromisoformat(start)).days != 7:
            raise ValueError
    except ValueError:
        _invalid_response()
    result = {'id': ident, 'week_start': start, 'week_end': end, 'generated_at': _int(value.get('generated_at')),
            'issue_count': _int(value.get('issue_count')), 'method': _enum(value.get('method'), ('rules-v1',)),
            'model_status': _enum(value.get('model_status'), ('not_enabled',))}
    if 'projection' in value or 'filtered_withdrawn' in value:
        projection = _enum(value.get('projection'), ('snapshot', 'current_visible'))
        filtered = _bool(value.get('filtered_withdrawn'))
        if filtered != (projection == 'current_visible'):
            _invalid_response()
        result.update(projection=projection, filtered_withdrawn=filtered)
    if 'local_preview' in value:
        if value.get('local_preview') is not True or value.get('local_weekly_date_basis')!='feedback_date':_invalid_response()
        result.update(local_preview=True,local_weekly_date_basis='feedback_date',
                      local_weekly_unknown_date_count=_int(value.get('local_weekly_unknown_date_count')))
    return result


def _report(value):
    value = _dict(value)
    result = _meta(value)
    def question(row):
        row = _dict(row)
        return {'title': _text(row.get('title'), 120), 'summary': _text(row.get('summary'), 1200),
                'category': _enum(row.get('category'), CATEGORIES), 'product': _text(row.get('product'), 80),
                'count': _int(row.get('count')), 'source_issue_ids': _list(row.get('source_issue_ids'), 200, _ident)}
    result.update(counts=_counts(value.get('counts')), categories=_groups(value.get('categories'), 'category', 5),
                  products=_groups(value.get('products'), 'product'),
                  questions=_list(value.get('questions'), 200, question),
                  summary_text=_text(value.get('summary_text'), 200000),
                  source_issue_ids=_list(value.get('source_issue_ids'), 200, _ident),
                  source_issue_count=_int(value.get('source_issue_count')),
                  source_ids_truncated=_bool(value.get('source_ids_truncated')),
                  questions_truncated=_bool(value.get('questions_truncated')),
                  question_group_count=_int(value.get('question_group_count')))
    if 'analysis' in value and not result.get('filtered_withdrawn') and result.get('projection')!='current_visible':
        try:result['analysis'] = _weekly_analysis(value['analysis'], result)
        except (FeedbackError,ValueError,TypeError,RecursionError):pass
    if 'rebuild' in value:
        try:
            rebuild=_dict(value['rebuild'])
            result['rebuild']={'reason':_enum(rebuild.get('reason'),('legacy_format_replacement',)),
                'rebuilt_at':_int(rebuild.get('rebuilt_at')),'previous_generated_at':_int(rebuild.get('previous_generated_at')),
                'source_scope':_enum(rebuild.get('source_scope'),('current_visible',))}
        except (FeedbackError,ValueError,TypeError):pass
    if 'ai' in value:
        result['ai'] = _weekly_ai(value['ai'], result)
    return result


def _weekly_analysis(value, report):
    """Allowlisted optional weekly facts; no internal provider/snapshot material."""
    value=_dict(value)
    if value.get('version')!=1 or type(value.get('version')) is not int:_invalid_response()
    def identifiers(raw,limit=200):
        result=_list(raw,limit,_ident)
        if len(set(result))!=len(result):_invalid_response()
        return result
    def counts(raw,total):
        raw=_dict(raw);result={key:_int(raw.get(key)) for key in ('total',*STATUSES)}
        if result['total']!=total or sum(result[key] for key in STATUSES)!=total:_invalid_response()
        return result
    incoming=_dict(value.get('incoming'));current=_int(incoming.get('current'));previous=_int(incoming.get('previous'))
    delta=incoming.get('delta')
    if current!=report['issue_count'] or type(delta) is not int or delta!=current-previous:_invalid_response()
    def grouped(raw,key,maximum):
        def clean(row):
            row=_dict(row)
            label=_enum(row.get(key), SOURCES if key=='source' else PRIORITIES) if key in ('source','priority') else _text(row.get(key),80)
            return {key:label,'count':_int(row.get('count'))}
        rows=_list(raw,maximum,clean)
        if len({row[key] for row in rows})!=len(rows):_invalid_response()
        return rows
    products=grouped(incoming.get('products'),'product',20);other=_int(incoming.get('product_other_count'))
    if sum(row['count'] for row in products)+other!=current:_invalid_response()
    for row in products:row['share']=round(row['count']/current*100,1) if current else 0
    sources=grouped(incoming.get('sources'),'source',len(SOURCES));priorities=grouped(incoming.get('priorities'),'priority',len(PRIORITIES))
    if sum(row['count'] for row in sources)!=current or sum(row['count'] for row in priorities)!=current:_invalid_response()
    inc=dict(current=current,previous=previous,delta=delta,products=products,product_other_count=other,sources=sources,priorities=priorities,status_counts=counts(incoming.get('status_counts'),current))
    if 'app_imports' in incoming:
        app=_dict(incoming['app_imports'])
        app={key:_int(app.get(key)) for key in ('first_synced','original_in_period','original_outside_period','original_unknown','pending_organization')}
        app_count=sum(row['count'] for row in sources if row['source']=='mobile_app')
        if app['first_synced']!=app_count or app['original_in_period']+app['original_outside_period']+app['original_unknown']!=app_count or app['pending_organization']>app_count:_invalid_response()
        inc['app_imports']=app
    flow=_dict(value.get('resolution_flow'));flow_count=None if flow.get('count') is None else _int(flow['count'])
    flow_ids=identifiers(flow.get('source_issue_ids'));truncated=_bool(flow.get('source_ids_truncated',False))
    if flow_count is not None and (len(flow_ids)>flow_count or truncated!=(len(flow_ids)<flow_count)):_invalid_response()
    f=dict(count=flow_count,basis=_enum(flow.get('basis'),('native_resolved_events',)),source_issue_ids=flow_ids,source_ids_truncated=truncated,unknown_count=_int(flow.get('unknown_count')),reason=_text(flow.get('reason'),300))
    backlog=_dict(value.get('backlog'));total=_int(backlog.get('total'));high=_int(backlog.get('high_priority'));older7=_int(backlog.get('older_7_days'));older30=_int(backlog.get('older_30_days'))
    backlog_ids=identifiers(backlog.get('source_issue_ids'));backlog_truncated=_bool(backlog.get('truncated'))
    if high>total or older30>older7 or older7>total or len(backlog_ids)>total or backlog_truncated!=(len(backlog_ids)<total):_invalid_response()
    b=dict(total=total,high_priority=high,older_7_days=older7,older_30_days=older30,counts=counts(backlog.get('counts'),total),source_issue_ids=backlog_ids,truncated=backlog_truncated)
    allowed=set(report['source_issue_ids'])
    def issue(row):
        row=_dict(row);ident=_ident(row.get('id'))
        if ident not in allowed:_invalid_response()
        return dict(id=ident,title=_text(row.get('title'),120),summary=_text(row.get('summary'),200),product=_text(row.get('product'),80),category=_enum(row.get('category'),CATEGORIES),status=_enum(row.get('status'),STATUSES),priority=_enum(row.get('priority'),PRIORITIES),notes=_text(row.get('notes',''),200),resolution=_text(row.get('resolution',''),200))
    issues=_list(value.get('issues'),20,issue)
    if len({row['id'] for row in issues})!=len(issues) or _int(value.get('issues_total'))!=current or _bool(value.get('issues_truncated'))!=(len(issues)<current):_invalid_response()
    return dict(version=1,date_basis=_enum(value.get('date_basis'),('created_at',)),snapshot_at=_int(value.get('snapshot_at')),incoming=inc,resolution_flow=f,backlog=b,issues=issues,issues_total=current,issues_truncated=len(issues)<current)


def _weekly_ai_fallback(status, report):
    total = report['source_issue_count']
    return {'status':status, 'method':'model-v1', 'generated_at':0, 'profile':None,
            'source_issue_ids':[], 'coverage':{'total_issue_count':total,
                'included_issue_count':0, 'truncated':total>0}, 'summary':None}


def _weekly_ai(value, report):
    # A filtered rule projection cannot prove that an older model narrative is safe.
    if report.get('filtered_withdrawn') or report.get('projection')=='current_visible':
        return _weekly_ai_fallback('stale', report)
    try:
        value = _dict(value)
        status = _enum(value.get('status'), ('ready','pending','failed','not_enabled','empty','stale'))
        method = _enum(value.get('method'), ('model-v1',))
        generated = _int(value.get('generated_at'))
        profile = None if value.get('profile') is None else _ai_profile(value['profile'])
        sources = _list(value.get('source_issue_ids'),50,_ident)
        coverage = _dict(value.get('coverage'))
        total = _int(coverage.get('total_issue_count'))
        included = _int(coverage.get('included_issue_count'),50)
        truncated = _bool(coverage.get('truncated'))
        if (len(set(sources))!=len(sources) or not set(sources)<=set(report['source_issue_ids']) or
                total!=report['source_issue_count'] or included!=len(sources) or
                included>total or truncated!=(included<total)):
            _invalid_response()
        summary = value.get('summary')
        if status=='ready':
            if profile is None or not sources:
                _invalid_response()
            summary = _dict(summary)
            def evidence(item):
                item = _dict(item)
                refs = _list(item.get('source_issue_ids'),10,_ident)
                if not refs or len(set(refs))!=len(refs) or not set(refs)<=set(sources):
                    _invalid_response()
                return {'text':_text(item.get('text'),600,empty=False),'source_issue_ids':refs}
            original_summary=summary
            summary = {'overview':_text(summary.get('overview'),1200,empty=False),
                       'highlights':_list(summary.get('highlights'),5,evidence),
                       'recommendations':_list(summary.get('recommendations'),5,evidence)}
            for key in ('themes','outcomes','actions'):
                if key in original_summary:summary[key]=_list(original_summary[key],5,evidence)
        elif summary is not None:
            _invalid_response()
        if status in ('failed','stale'):
            return _weekly_ai_fallback(status, report)
        return {'status':status, 'method':method, 'generated_at':generated, 'profile':profile,
                'source_issue_ids':sources, 'coverage':{'total_issue_count':total,
                    'included_issue_count':included, 'truncated':truncated}, 'summary':summary}
    except (FeedbackError, ValueError, TypeError, RecursionError):
        # Optional enrichment must never make the independently validated rules unreadable.
        return _weekly_ai_fallback('failed', report)


def _page(value, cleaner):
    value = _dict(value)
    return {'items': _list(value.get('items'), 10, cleaner), 'total': _int(value.get('total')),
            'offset': _int(value.get('offset')), 'limit': _int(value.get('limit'), 10)}


def _ai_profile(value):
    value = _dict(value)
    ident = value.get('id')
    if not isinstance(ident, str) or not AI_PROFILE_ID.fullmatch(ident):
        _invalid_response()
    return {'id':ident, 'label':_text(value.get('label'),80,empty=False),
            'model':_text(value.get('model'),120,empty=False), 'vision':_bool(value.get('vision'))}


def _ai_status(value):
    enabled = _bool(value.get('enabled'))
    active = None if value.get('active_profile') is None else _ai_profile(value['active_profile'])
    if enabled and active is None:
        _invalid_response()
    return {'enabled':enabled, 'active_profile':active, 'profiles':_list(value.get('profiles'),100,_ai_profile)}


def _ai_draft(value):
    draft = _dict(value.get('draft'))
    return {'draft':{'title':_text(draft.get('title'),120,empty=False),
                     'summary':_text(draft.get('summary'),1200,empty=False),
                     'product':_text(draft.get('product'),80),
                     'category':_enum(draft.get('category'),CATEGORIES)},
            'profile':_ai_profile(value.get('profile')),
            'warnings':_list(value.get('warnings'),8,lambda item:_text(item,300))}


def _prepare_ai_draft(body):
    if not isinstance(body,dict) or set(body)-{'raw_text','title','product','images'}:
        raise ValueError
    raw = body.get('raw_text')
    if not isinstance(raw,str) or len(raw)>100000 or len(raw.encode('utf-8'))>400000:
        raise ValueError
    for key, maximum in (('title',120),('product',80)):
        if key in body and (not isinstance(body[key],str) or len(body[key])>maximum):
            raise ValueError
    images = body.get('images',[])
    if not isinstance(images,list) or len(images)>4:
        raise ValueError
    if not raw.strip() and not images:
        raise ValueError
    for item in images:
        if not isinstance(item,dict) or set(item)!={'mime','data_base64'}:
            raise ValueError
        encoded = item['data_base64']
        if not isinstance(encoded,str):
            raise ValueError
        if len(encoded)>4*((AI_IMAGE_LIMIT+2)//3):
            raise FeedbackError('image_too_large',413)
        try:
            decoded=base64.b64decode(encoded,validate=True)
        except (ValueError,UnicodeError):
            raise FeedbackError('invalid_attachment',415) from None
        if len(decoded)>AI_IMAGE_LIMIT:
            raise FeedbackError('image_too_large',413)
        image_bytes(decoded,item['mime'])
    return dict(body)


class FeedbackClient:
    def __init__(self, connection):
        self.connection = connection

    def _session(self):
        connection = self.connection
        with connection.lock:
            value = connection._read()
            if value.get('auth_mode') != 'account' or not connection._account_status(value)['authenticated']:
                raise FeedbackError('session_expired', 401)
            try:
                encrypted = value['account_session']['token_encrypted']
                token = connection.protect(base64.b64decode(encrypted, validate=True), decrypt=True).decode('ascii')
                if not SESSION.fullmatch(token):
                    raise ValueError
            except Exception:
                raise FeedbackError('secure_storage_unavailable', 401) from None
            return value, token, _identity(value)

    def _transport(self, suffix, *, method='GET', body=None, query=None, expected_identity=None, authorize=None,
             binary_body=None, content_type=None, attachment_id=None, expect_image=False,expect_csv=False,json_limit=RESPONSE_LIMIT):
        # suffix is built by call() from a closed set of operations and validated IDs.
        value, token, identity = self._session()
        if expected_identity is not None and expected_identity != identity:
            raise FeedbackError('settings_changed', 409)
        try:
            context = self.connection.tls_context(value)
            url = endpoint(value['url']) + '/api/feedback/' + suffix
            if query:
                url += '?' + urlencode(query)
            data = (image_bytes(binary_body, content_type) if binary_body is not None else
                    None if body is None else json.dumps(body, ensure_ascii=False, allow_nan=False).encode('utf-8'))
            if binary_body is None and data is not None and len(data) > (AI_BODY_LIMIT if suffix=='ai/draft' else BODY_LIMIT):
                raise FeedbackError('request_too_large', 413)
            headers={'Authorization': 'Bearer ' + token,
                     'X-Somnus-Feedback-Version': '3',
                     'Accept':'text/csv' if expect_csv else ', '.join(IMAGE_TYPES) if expect_image else 'application/json',
                     'Content-Type': content_type if binary_body is not None else 'application/json'}
            if attachment_id is not None:
                if not isinstance(attachment_id, str) or not CLIENT_ID.fullmatch(attachment_id):
                    raise FeedbackError('invalid_request',400)
                headers['X-Attachment-Id'] = attachment_id
            request = UrlRequest(url, data=data, method=method,
                                 headers=headers)
            opener = self.connection.opener(ProxyHandler({}), HTTPSHandler(context=context), NoRedirect())
            if authorize is not None:
                authorize()
            # The small ECS public link may need ~14 seconds for a 5MiB image.
            # Keep long transfers restricted to the closed screenshot operations.
            timeout=150 if suffix in ('ai/draft','app-analysis') else 60 if suffix=='app-sync' or binary_body is not None or expect_image or expect_csv else 10
            with opener.open(request, timeout=timeout) as response:
                if response.status != 200 and response.status != 201:
                    raise FeedbackError('invalid_feedback_response', 502)
                if expect_csv and (query or {}).get('source_group') and response.headers.get('X-Somnus-Feedback-Source-Group')!=query['source_group']:raise FeedbackError('feature_upgrade_required',503)
                received_type=response.headers.get('Content-Type', '').partition(';')[0].strip().lower()
                if not expect_image and not expect_csv and received_type != 'application/json':
                    raise FeedbackError('invalid_feedback_response', 502)
                maximum=CSV_LIMIT if expect_csv else IMAGE_LIMIT if expect_image else json_limit
                raw = response.read(maximum + 1)
            if len(raw) > maximum:
                raise FeedbackError('invalid_feedback_response', 502)
            if expect_csv:
                if received_type!='text/csv' or not raw.startswith(b'\xef\xbb\xbf'):_invalid_response()
                raw.decode('utf-8')
                packet=CsvPacket(raw,'text/csv; charset=utf-8')
            elif expect_image:
                packet=ImagePacket(image_bytes(raw,received_type,response=True),received_type)
            else:
                packet = json.loads(raw)
                if not isinstance(packet, dict):
                    raise FeedbackError('invalid_feedback_response', 502)
        except HTTPError as error:
            try:
                upstream_code = None
                try:
                    upstream = json.loads(error.read(4097))
                    if isinstance(upstream, dict) and isinstance(upstream.get('error'), dict):
                        upstream_code = upstream['error'].get('code')
                except (ValueError, UnicodeError, RecursionError):
                    pass
                code = ('feature_upgrade_required' if error.code in (404, 503) and suffix == 'overview' else
                        'feature_upgrade_required' if error.code==404 and (suffix.startswith('app-sync') or suffix.startswith('app-analysis')) else
                        'feature_upgrade_required' if error.code==404 and suffix.endswith('/organize') else
                        upstream_code if suffix=='app-analysis' and upstream_code in ('app_ai_pending','app_ai_manual_protected','app_ai_budget_reached','app_ai_retry_required','app_ai_empty') and error.code==409 else
                        upstream_code if suffix=='app-analysis' and upstream_code in AI_ERRORS else
                        'already_running' if suffix=='app-sync' and error.code==409 and upstream_code=='already_running' else
                        'app_sync_unavailable' if suffix=='app-sync' and error.code==503 and upstream_code in ('not_configured','source_not_allowed') else
                        'app_sync_failed' if suffix=='app-sync' and error.code==503 else
                        upstream_code if suffix=='app-sync' and upstream_code in ('app_sync_unavailable','app_sync_busy','app_sync_failed') else
                        'feature_upgrade_required' if error.code == 404 and suffix.startswith('ai/') else
                        upstream_code if suffix.startswith('ai/') and isinstance(upstream_code,str) and upstream_code in AI_ERRORS and error.code == AI_ERRORS[upstream_code] else
                        upstream_code if error.code==404 and upstream_code=='effective_event_not_found' else
                        'session_expired' if error.code == 401 else
                        'forbidden' if error.code == 403 else 'not_found' if error.code == 404 else
                        'invalid_attachment' if error.code == 415 else
                        'image_too_large' if error.code == 413 and upstream_code == 'image_too_large' else
                        'response_too_large' if error.code == 413 and upstream_code == 'response_too_large' else
                        'export_too_large' if error.code==413 and upstream_code=='export_too_large' else
                        'request_too_large' if error.code == 413 else
                        'issue_version_required' if error.code==428 and upstream_code=='issue_version_required' else
                        'issue_version_conflict' if error.code==409 and upstream_code=='issue_version_conflict' else
                        'issue_withdrawn' if error.code == 409 and upstream_code == 'issue_withdrawn' else
                        'mobile_source_conflict' if error.code == 409 and upstream_code == 'mobile_source_conflict' else
                        'capacity_reached' if error.code == 409 and upstream_code == 'capacity_reached' else
                        upstream_code if error.code==409 and upstream_code in ('workflow_upgrade_required','source_changed','handling_version_conflict','operation_conflict','claim_not_available','invalid_handling_transition','inactive_assignee','no_handling_change','assignee_required','resolution_required','reason_required','progress_retracted','result_not_resolved','use_edit_result','return_queue_not_available','issue_deleted','already_deleted','not_deleted','effective_already_retracted','return_queue_first','terminal_record','effective_event_not_eligible') else
                        'feature_upgrade_required' if error.code==404 and '/handling' in suffix and not '/operations/' in suffix else
                        'conflict' if error.code == 409 else
                        'rate_limited' if error.code == 429 else 'invalid_request' if error.code in (400, 422) else
                        'connection_failed')
                status = error.code if error.code in (400, 401, 403, 404, 409, 413, 415, 428, 429) else 503 if code == 'feature_upgrade_required' else 502
                if code in AI_ERRORS:
                    status=AI_ERRORS[code]
                elif code=='feature_upgrade_required':
                    status=503
                elif code in ('app_sync_unavailable','app_sync_failed'):
                    status=503
                if code == 'session_expired':
                    with self.connection.lock:
                        current = self.connection._read()
                        if _identity(current) != identity:
                            raise FeedbackError('settings_changed', 409) from None
                        current.pop('account_session', None)
                        self.connection._write(current)
                raise FeedbackError(code, status) from None
            finally:
                error.close()
        except FeedbackError:
            raise
        except (ssl.SSLError, ssl.CertificateError):
            raise FeedbackError('tls_error', 502) from None
        except (TimeoutError, socket.timeout):
            raise FeedbackError('timeout', 504) from None
        except URLError as error:
            code = 'tls_error' if isinstance(error.reason, ssl.SSLError) else 'timeout' if isinstance(error.reason, TimeoutError) else 'connection_failed'
            raise FeedbackError(code, 504 if code == 'timeout' else 502) from None
        except (ValueError, UnicodeError, RecursionError, TypeError):
            raise FeedbackError('invalid_feedback_response', 502) from None
        except Exception:
            raise FeedbackError('connection_failed', 502) from None
        with self.connection.lock:
            if _identity(self.connection._read()) != identity:
                raise FeedbackError('settings_changed', 409)
        from server.manual_feedback_bridge import note_transport_source
        note_transport_source('server_shared')
        return packet

    def call(self, operation, *, ident=None, body=None, query=None, expected_identity=None, authorize=None,
             attachment_ident=None, content_type=None, attachment_id=None):
        """The only bridge entry: no caller-controlled URL, headers, path or method."""
        if operation in ('app_sync_status','app_sync','app_analysis','app_analysis_retry'):
            raise FeedbackError('feature_upgrade_required',409)
        try:
            suffix, method, clean_body, clean_query = prepare(operation, ident=ident, body=body, query=query,
                    attachment_ident=attachment_ident,content_type=content_type,attachment_id=attachment_id)
        except FeedbackError:
            raise
        except (ValueError, TypeError, UnicodeError):
            raise FeedbackError('invalid_request', 400) from None
        if operation in ('edit','manage','status','withdraw','bulk','organize'):
            required='expected_versions' if operation=='bulk' else 'expected_version'
            if required not in (clean_body or {}):raise FeedbackError('issue_version_required',428)
        needs_workflow=operation in ('bulk','save_options') or operation=='create' and (any(key in (clean_body or {}) for key in ('status','reason','resolved_at','closed_at')) or 'module' in (clean_body or {}).get('structured',{})) or operation=='edit' and 'module' in (clean_body or {}).get('structured',{})
        if needs_workflow:
            capabilities=self._transport('overview',expected_identity=expected_identity,authorize=authorize)
            if capabilities.get('manual_workflow_supported') is not True:raise FeedbackError('feature_upgrade_required',409)
        if operation in ('edit','manage','status','withdraw','bulk','organize'):
            capability=self._transport('overview',expected_identity=expected_identity,authorize=authorize)
            if capability.get('version_conflicts_supported') is not True:raise FeedbackError('feature_upgrade_required',409)
        upload=operation=='upload_attachment'
        value = self._transport(suffix, method=method, body=None if upload else clean_body, query=clean_query,
                                expected_identity=expected_identity, authorize=authorize,
                                binary_body=clean_body if upload else None,content_type=content_type,
                                attachment_id=attachment_id,expect_image=operation=='image',
                                expect_csv=operation=='export_csv',
                                json_limit=RAW_RESPONSE_LIMIT if operation=='raw' else RESPONSE_LIMIT)
        if operation in ('ai_status','ai_profile'):
            return _ai_status(value)
        if operation in ('app_sync_status','app_sync'):
            return dict(sync=_app_sync(value.get('sync')))
        if operation in ('app_analysis','app_analysis_retry'):
            rows=_list(value.get('items'),5,lambda row:_issue(row,admin=True))
            if [row['id'] for row in rows]!=[item['id'] for item in clean_body['items']] or any(row['source']!='mobile_app' for row in rows):_invalid_response()
            return dict(items=rows)
        if operation in ('overview','issues') and clean_query.get('source_group'):
            if value.get('source_group')!=clean_query['source_group'] or value.get('source_scoping_supported') is not True:raise FeedbackError('feature_upgrade_required',503)
            if operation=='issues' and any((row.get('source')=='mobile_app')!=(clean_query['source_group']=='mobile_app') for row in value.get('items',[])):_invalid_response()
        if operation=='ai_draft':
            return _ai_draft(value)
        if operation == 'overview':
            result=_overview(value)
            current,_,identity=self._session()
            if expected_identity is not None and expected_identity!=identity:raise FeedbackError('settings_changed',409)
            if authorize:authorize()
            result['draft_scope']=hashlib.sha256((current['url']+'\n'+current['account_session']['user']['id']).encode()).hexdigest()
            result['chat_feedback_drafts_supported']=True
            return result
        if operation in ('options','save_options'):
            try:clean=validate_options(value.get('options'))
            except (ValueError,TypeError,UnicodeError):_invalid_response()
            return dict(options=clean,can_manage=_bool(value.get('can_manage')))
        if operation=='bulk':
            rows=value.get('results')
            if not isinstance(rows,list) or len(rows)!=len(clean_body['ids']):_invalid_response()
            results=[]
            for ident_value,row in zip(clean_body['ids'],rows):
                row=_dict(row)
                if _ident(row.get('id'))!=ident_value:_invalid_response()
                item=dict(id=ident_value,ok=_bool(row.get('ok')))
                if not item['ok']:item['error_code']=_enum(row.get('error_code'),('not_found','forbidden','issue_withdrawn','invalid_request','issue_version_conflict','issue_version_required'))
                results.append(item)
            succeeded=_int(value.get('succeeded'),50);failed=_int(value.get('failed'),50)
            if succeeded!=sum(item['ok'] for item in results) or succeeded+failed!=len(results):_invalid_response()
            return dict(results=results,succeeded=succeeded,failed=failed,replayed=_bool(value.get('replayed')))
        if operation=='assignees':
            return {'items':_list(value.get('items'),100,_author)}
        if operation=='attachments':
            return {'items':_list(value.get('items'),10,_attachment)}
        if operation=='upload_attachment':
            return {'attachment':_attachment(value.get('attachment')),'created':_bool(value.get('created'))}
        if operation in ('image','export_csv'):
            return value
        if operation in ('issues', 'weekly_reports'):
            admin = self._session()[0].get('account_session',{}).get('user',{}).get('role') == 'admin'
            result=_page(value, (lambda item:_issue(item,admin=admin)) if operation == 'issues' else _meta)
            if value.get('source_group') is not None:result['source_group']=_enum(value['source_group'],('manual','mobile_app'))
            if 'source_scoping_supported' in value:result['source_scoping_supported']=_bool(value['source_scoping_supported'])
            return result
        if operation in ('create','issue','status','manage','withdraw','edit','organize'):
            if operation == 'withdraw' and not {'withdrawn', 'withdrawn_at', 'can_withdraw'} <= _dict(value.get('issue')).keys():
                _invalid_response()
            admin = self._session()[0].get('account_session',{}).get('user',{}).get('role') == 'admin'
            issue = _issue(value.get('issue'),admin=admin)
            if ident is not None and issue['id'] != ident:
                _invalid_response()
            if operation == 'withdraw' and (issue['withdrawn'] != clean_body['withdrawn'] or not issue['can_withdraw']):
                _invalid_response()
            result = {'issue': issue}
            if operation == 'create':
                result['created'] = _bool(value.get('created'))
                if 'source_duplicate' in value:
                    result['source_duplicate'] = _bool(value['source_duplicate'])
                    if result['source_duplicate'] and (result['created'] or issue['source'] != 'mobile_app'):
                        _invalid_response()
            return result
        if operation == 'raw':
            raw = _text(value.get('raw_text'), 262144)
            raw_bytes = _int(value.get('raw_bytes'), 262144)
            if _ident(value.get('id')) != ident or len(raw.encode('utf-8')) != raw_bytes:
                _invalid_response()
            result = {'id': ident, 'raw_text': raw, 'raw_bytes': raw_bytes,
                    'source': _enum(value.get('source'), SOURCES),
                    'source_name': _text(value.get('source_name'), 128)}
            if result['source'] == 'mobile_app':
                try:
                    record = mobile_source_record(value.get('source_record'))
                except (ValueError, TypeError, UnicodeError):
                    _invalid_response()
                if (record['content'] or '') != raw:
                    _invalid_response()
                result['source_record'] = record
            if 'structured' in value:
                try:result['structured']=validate_structured(value['structured'],partial=True)
                except (ValueError,TypeError,UnicodeError):_invalid_response()
            return result
        if operation == 'weekly_report':
            report = _report(value.get('report'))
            if report['id'] != ident:
                _invalid_response()
            return {'report': report}
        raise FeedbackError('invalid_request', 400)


def prepare(operation, *, ident=None, body=None, query=None, attachment_ident=None,content_type=None,attachment_id=None):
    query = query or {}
    if not isinstance(query, dict): raise ValueError
    operations = {'overview', 'issues', 'create', 'issue', 'raw', 'status', 'weekly_reports', 'weekly_report',
                  'manage','edit','export_csv','options','save_options','bulk','withdraw','assignees','attachments','upload_attachment','image',
                  'ai_status','ai_profile','ai_draft','app_sync_status','app_sync','app_analysis','app_analysis_retry','organize'}
    if operation not in operations: raise ValueError
    if operation!='upload_attachment' and (content_type is not None or attachment_id is not None):raise ValueError
    if operation!='image' and attachment_ident is not None:raise ValueError
    if operation in ('issue','raw','status','manage','edit','withdraw','attachments','upload_attachment','image','organize') and (not isinstance(ident, str) or not IDENT.fullmatch(ident)):
        raise ValueError
    if operation=='image' and (not isinstance(attachment_ident,str) or not IDENT.fullmatch(attachment_ident)):
        raise ValueError
    if operation == 'weekly_report': _report_id(ident)
    if operation in ('weekly_reports','weekly_report') and query.get('source_group') in ('manual','mobile_app'):raise FeedbackError('source_scope_not_supported',409)
    clean_query = {}
    if operation in ('issues','export_csv','weekly_reports','overview'):
        common={'range','date_from','date_to','product','category','source','source_group','date_basis','firmware_version','issue_type','reporter_id','user_uid','customer_tier','module','reporter_label','app_userid','app_ai_state','app_review_state'}
        if operation=='weekly_reports' and query.get('source_group') in ('manual','mobile_app'):raise FeedbackError('source_scope_not_supported',409)
        allowed = (common if operation=='overview' else {'offset','limit'} | (common|{'status','status_group','priority','assignee_id','view','q','week','sort'} if operation in ('issues','export_csv') else set()))
        if set(query) - allowed: raise ValueError
        for name in ('offset', 'limit'):
            if name in query:
                raw = query[name]
                if not isinstance(raw, str) or not re.fullmatch(r'\d{1,9}', raw): raise ValueError
                number = int(raw)
                if not (1 <= number <= 10 if name == 'limit' else 0 <= number <= 20000): raise ValueError
                clean_query[name] = number
        for name in ('status', 'category','priority','view','source'):
            if name in query:
                choices={'status':STATUSES,'category':CATEGORIES,'priority':(*PRIORITIES,'high'),'view':('all','mine','assigned','archived','withdrawn'),'source':SOURCES}[name]
                if query[name] not in choices: raise ValueError
                clean_query[name] = query[name]
        if 'app_userid' in query:
            if query.get('source_group')!='mobile_app':raise ValueError
            clean_query['app_userid']=decimal_id(query['app_userid'],maximum=9223372036854775807,nullable=False)
        if 'source_group' in query:
            if query.get('source') or query['source_group'] not in ('manual','mobile_app'):
                raise ValueError
            clean_query['source_group'] = query['source_group']
        if 'status_group' in query:
            if query.get('status') or query['status_group'] not in ('active','finished','open'):raise ValueError
            clean_query['status_group']=query['status_group']
        if 'date_basis' in query:
            if query['date_basis'] not in ('created','feedback'):raise ValueError
            clean_query['date_basis']=query['date_basis']
        for key,choices in (('app_ai_state',('ready','failed','pending','stale','unprocessed')),('app_review_state',('organized','pending'))):
            if key in query:
                if query.get('source_group')!='mobile_app' or query[key] not in choices:raise ValueError
                clean_query[key]=query[key]
        if 'sort' in query:
            if query['sort'] not in SORTS:raise ValueError
            clean_query['sort']=query['sort']
        for name in ('firmware_version','user_uid','customer_tier','module','issue_type','reporter_label'):
            if name in query:clean_query[name]=field_text(query[name],80)
        if 'reporter_id' in query:
            if not isinstance(query['reporter_id'],str) or not IDENT.fullmatch(query['reporter_id']):raise ValueError
            clean_query['reporter_id']=query['reporter_id']
        if 'range' in query:
            if query['range'] not in ('7d','30d','90d','all','custom'):raise ValueError
            clean_query['range']=query['range']
        if query.get('range')=='custom':
            minimum_year=1970 if query.get('source_group')=='mobile_app' or query.get('source')=='mobile_app' else 2020
            clean_query['date_from']=_date(query.get('date_from'),minimum_year=minimum_year);clean_query['date_to']=_date(query.get('date_to'),minimum_year=minimum_year)
            if clean_query['date_from']>clean_query['date_to']:raise ValueError
        elif 'date_from' in query or 'date_to' in query:raise ValueError
        if 'product' in query:
            if not isinstance(query['product'],str) or len(query['product'])>80:raise ValueError
            clean_query['product']=query['product']
        if 'assignee_id' in query:
            if (not isinstance(query['assignee_id'],str) or
                    query['assignee_id']!='unassigned' and not IDENT.fullmatch(query['assignee_id'])):raise ValueError
            clean_query['assignee_id']=query['assignee_id']
        if 'q' in query:
            if not isinstance(query['q'], str) or len(query['q']) > 64: raise ValueError
            clean_query['q'] = query['q']
        if 'week' in query: clean_query['week'] = _week(query['week'])
    elif query:
        raise ValueError
    if operation in ('status','manage','edit','withdraw','organize') and isinstance(body,dict) and 'expected_version' in body:
        if type(body['expected_version']) is not int or not 1<=body['expected_version']<=2**53-1:raise ValueError
    if operation=='save_options':
        if not isinstance(body,dict) or set(body)!={'options'}:raise ValueError
        return 'options','POST',{'options':validate_options(body['options'])},{}
    if operation in ('app_analysis','app_analysis_retry'):
        if not isinstance(body,dict) or set(body)-{'items','retry_failed'} or not isinstance(body.get('items'),list) or not 1<=len(body['items'])<=5:raise ValueError
        clean=[]
        for item in body['items']:
            if not isinstance(item,dict) or set(item)!={'id','expected_version'} or not isinstance(item['id'],str) or not IDENT.fullmatch(item['id']) or type(item['expected_version']) is not int or not 1<=item['expected_version']<=2**53-1:raise ValueError
            clean.append(dict(item))
        if len({item['id'] for item in clean})!=len(clean):raise ValueError
        if 'retry_failed' in body and type(body['retry_failed']) is not bool:raise ValueError
        if operation=='app_analysis_retry' and body.get('retry_failed') is not True:raise ValueError
        return ('app-analysis-retry' if operation=='app_analysis_retry' else 'app-analysis'),'POST',dict(items=clean,**({'retry_failed':body['retry_failed']} if 'retry_failed' in body else {})),{}
    if operation=='app_sync':
        if not isinstance(body,dict) or body:raise ValueError
        return 'app-sync','POST',{},{}
    if operation=='organize':
        if not isinstance(body,dict) or set(body)-{'expected_version','title','summary','product','structured'} or not {'title','summary','product'}<=set(body):raise ValueError
        clean=dict(body)
        for key,limit in (('title',120),('summary',1200),('product',80)):field_text(clean[key],limit,required=key!='product')
        if 'structured' in clean:
            clean['structured']=validate_structured(clean['structured'],partial=True)
            if set(clean['structured'])-{'module','firmware_version','issue_type'}:raise ValueError
        return f'issues/{ident}/organize','POST',clean,{}
    if operation=='bulk':return 'issues/bulk','POST',bulk_body(body),{}
    if operation=='ai_profile':
        if not isinstance(body,dict) or set(body)!={'profile_id'} or not isinstance(body['profile_id'],str) or not AI_PROFILE_ID.fullmatch(body['profile_id']):
            raise ValueError
        return 'ai/profile','POST',dict(body),{}
    if operation=='ai_draft':
        return 'ai/draft','POST',_prepare_ai_draft(body),{}
    if operation == 'create':
        if not isinstance(body, dict) or set(body) - {'client_id','title','summary','category','product','source','raw_text','source_name','priority','assignee_id','structured','share_description','notes','resolution','status','reason','resolved_at','closed_at'}:
            raise ValueError
        body=prepare_create(body)
        status_fields(body.get('status','new'),body.get('reason'))
        for key,state in (('resolved_at','resolved'),('closed_at','closed')):
            value=body.get(key)
            if value is not None and (body.get('status')!=state or type(value) is not int or not 1577808000<=value<=10**12):raise ValueError
        if not {'client_id','title','summary','category','source'} <= set(body): raise ValueError
        if not isinstance(body['client_id'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,80}', body['client_id']): raise ValueError
        if body['category'] not in (*CATEGORIES, 'auto') or body['source'] not in ('manual','chat_import'): raise ValueError
        if body.get('priority','P2') not in PRIORITIES:raise ValueError
        if body.get('assignee_id') is not None and (not isinstance(body['assignee_id'],str) or not IDENT.fullmatch(body['assignee_id'])):raise ValueError
        for name, limit in (('title',120), ('summary',1200), ('product',80), ('source_name',128)):
            if name in body and (not isinstance(body[name], str) or len(body[name]) > limit): raise ValueError
        if not body['title'].strip() or not body['summary'].strip(): raise ValueError
        raw = body.get('raw_text', '')
        if not isinstance(raw, str) or len(raw.encode('utf-8')) > 262144: raise ValueError
        filename = body.get('source_name','')
        if any(c in filename for c in '/\\:') or any(ord(c) < 32 for c in filename): raise ValueError
        clean_body = dict(body)
        return 'issues', 'POST', clean_body, {}
    if operation == 'withdraw':
        if not isinstance(body, dict) or set(body)-{'withdrawn','expected_version'} or 'withdrawn' not in body or type(body['withdrawn']) is not bool:
            raise ValueError
        return f'issues/{ident}/withdraw', 'POST', dict(body), {}
    if operation == 'status':
        if not isinstance(body,dict) or 'status' not in body or set(body)-{'status','reason','expected_version'} or body['status'] not in STATUSES:raise ValueError
        reason=field_text(body['reason'],1000) if 'reason' in body else ''
        if body['status'] in ('deferred','closed'):
            if not reason.strip():raise ValueError
        elif reason:raise ValueError
        clean={'status':body['status']}
        if 'expected_version' in body:clean['expected_version']=body['expected_version']
        if 'reason' in body:clean['reason']=reason
        return f'issues/{ident}/status','POST',clean,{}
    if operation=='edit':
        if not isinstance(body,dict) or not body or set(body)-{'structured','title','summary','product','notes','resolution','expected_version'}:raise ValueError
        clean=dict(body)
        for name,limit in (('title',120),('summary',1200),('product',80),('notes',4000),('resolution',4000)):
            if name in clean:field_text(clean[name],limit,required=name in ('title','summary'))
        if 'structured' in clean:clean['structured']=validate_structured(clean['structured'],partial=True)
        return f'issues/{ident}/edit','POST',clean,{}
    if operation=='manage':
        if not isinstance(body,dict) or not body or set(body)-{'priority','assignee_id','archived','expected_version'}:raise ValueError
        if 'priority' in body and body['priority'] not in PRIORITIES:raise ValueError
        if 'archived' in body and type(body['archived']) is not bool:raise ValueError
        if body.get('assignee_id') is not None and (not isinstance(body['assignee_id'],str) or not IDENT.fullmatch(body['assignee_id'])):raise ValueError
        return f'issues/{ident}/manage','POST',dict(body),{}
    if operation=='upload_attachment':
        if not isinstance(attachment_id,str) or not CLIENT_ID.fullmatch(attachment_id):raise ValueError
        image_bytes(body,content_type)
        return f'issues/{ident}/attachments','POST',body,{}
    if body is not None: raise ValueError
    suffix = {'app_sync_status':'app-sync/status','options':'options','ai_status':'ai/status','export_csv':'issues/export.csv', 'overview':'overview', 'issues':'issues', 'issue':f'issues/{ident}',
              'raw':f'issues/{ident}/raw', 'weekly_reports':'weekly-reports',
              'weekly_report':f'weekly-reports/{ident}','assignees':'assignees',
              'attachments':f'issues/{ident}/attachments','image':f'issues/{ident}/attachments/{attachment_ident}'}[operation]
    return suffix, 'GET', None, clean_query


def packet(value, status=200):
    return JSONResponse(value, status_code=status,
                        headers={'Cache-Control': 'no-store', 'Pragma': 'no-cache'})


def failure(error):
    return packet({'error': {'code': error.code, 'message': MESSAGES.get(error.code, '团队反馈请求失败。')}}, error.status)


def _gate_generation(gate):
    with gate.lock:
        return gate.generation


def _invalidate_gate_if_current(gate, generation, reason):
    with gate.lock:
        if generation == gate.generation:
            gate.invalidate(reason)


def create_router(allowed):
    router = APIRouter(prefix='/api/assistant/team-feedback', tags=['team-feedback'])
    from server.feedback_excel_batches import create_excel_router,create_feedback_draft_list_router
    router.include_router(create_excel_router(allowed))
    router.include_router(create_feedback_draft_list_router(allowed))

    @router.get('/ai/chat-drafts/{ref}')
    async def chat_draft(request:Request,ref:str):
        from server.feedback_chat_drafts import native_context
        from server.feedback_drafts import DraftError
        try:
            if not allowed(request,native=True):raise FeedbackError('desktop_required',403)
            if request.query_params:raise FeedbackError('invalid_request',400)
            _,_,authorize,factory=await anyio.to_thread.run_sync(native_context,request.app.state)
            value=await anyio.to_thread.run_sync(lambda:factory().read(ref))
            await anyio.to_thread.run_sync(authorize)
            return packet(value)
        except DraftError as exc:return failure(FeedbackError(exc.code,exc.status))
        except FeedbackError as exc:return failure(exc)
        except Exception:return failure(FeedbackError('draft_unavailable',503))

    @router.post('/ai/chat-drafts/{ref}/discard')
    async def discard_chat_draft(request:Request,ref:str):
        from server.feedback_chat_drafts import native_context
        from server.feedback_drafts import DraftError
        try:
            if not allowed(request,native=True):raise FeedbackError('desktop_required',403)
            if request.query_params or request.headers.get('content-type','').partition(';')[0].strip().lower()!='application/json':raise FeedbackError('invalid_request',400)
            _,_,authorize,factory=await anyio.to_thread.run_sync(native_context,request.app.state)
            raw=bytearray()
            async for chunk in request.stream():
                if len(raw)+len(chunk)>2048:raise FeedbackError('request_too_large',413)
                raw.extend(chunk)
            try:
                body=json.loads(raw)
                if not isinstance(body,dict) or set(body)!={'expected_draft_scope'}:raise ValueError()
            except (ValueError,TypeError,UnicodeError):raise FeedbackError('invalid_request',400) from None
            await anyio.to_thread.run_sync(authorize)
            value=await anyio.to_thread.run_sync(lambda:factory().discard(ref,body['expected_draft_scope']))
            return packet(value)
        except DraftError as exc:return failure(FeedbackError(exc.code,exc.status))
        except FeedbackError as exc:return failure(exc)
        except Exception:return failure(FeedbackError('draft_unavailable',503))

    async def draft_dispatch(request,key,image_id=None):
        # Draft paths never reach FeedbackClient._transport or a remote server.
        from server.feedback_drafts import NativeFeedbackDrafts,DraftError
        try:
            if not getattr(request.app.state,'business_connection_enabled',False) or not allowed(request,native=True):raise FeedbackError('desktop_required',403)
            gate=getattr(request.app.state,'desktop_login_gate',None)
            if gate is None:raise FeedbackError('desktop_login_required',401)
            generation=await anyio.to_thread.run_sync(_gate_generation,gate)
            if not (await anyio.to_thread.run_sync(gate.status))['authenticated']:raise FeedbackError('desktop_login_required',401)
            connection=request.app.state.business_connection
            client=FeedbackClient(connection)
            value,_,identity=await anyio.to_thread.run_sync(client._session)
            scope=hashlib.sha256((value['url']+'\n'+value['account_session']['user']['id']).encode()).hexdigest()
            supplied=request.headers.getlist('x-somnus-feedback-draft-scope')
            if supplied!=[scope]:raise FeedbackError('draft_scope_changed',409)
            if request.query_params:raise FeedbackError('invalid_request',400)
            def authorize():
                if not gate.status()['authenticated']:raise FeedbackError('desktop_login_required',401)
                with gate.lock:
                    if gate.generation!=generation:raise FeedbackError('desktop_login_required',401)
                if client._session()[2]!=identity:raise FeedbackError('draft_scope_changed',409)
            await anyio.to_thread.run_sync(authorize)
            store=await anyio.to_thread.run_sync(lambda:NativeFeedbackDrafts(connection.folder.parent/'feedback-drafts',scope,authorize))
            if request.method=='PUT':
                mime=request.headers.get('content-type','').partition(';')[0].strip().lower()
                if image_id is not None and mime not in IMAGE_TYPES:raise FeedbackError('invalid_attachment',415)
                if image_id is None and mime!='application/json':raise FeedbackError('invalid_request',400)
                content=bytearray();limit=IMAGE_LIMIT if image_id is not None else BODY_LIMIT
                async for chunk in request.stream():
                    if len(content)+len(chunk)>limit:raise FeedbackError('image_too_large' if image_id is not None else 'request_too_large',413)
                    content.extend(chunk)
                await anyio.to_thread.run_sync(authorize)
                if image_id is not None:
                    result=await anyio.to_thread.run_sync(lambda:store.put_image(key,image_id,bytes(content),mime))
                else:
                    try:
                        body=json.loads(content)
                        if not isinstance(body,dict) or set(body)!={'data','image_ids'}:raise ValueError
                    except (ValueError,TypeError,UnicodeError,RecursionError):raise FeedbackError('invalid_draft',400) from None
                    result=await anyio.to_thread.run_sync(lambda:store.save(key,body['data'],body['image_ids']))
            elif request.method=='DELETE':result=await anyio.to_thread.run_sync(lambda:store.delete(key))
            elif image_id is not None:
                image=await anyio.to_thread.run_sync(lambda:store.image(key,image_id))
                await anyio.to_thread.run_sync(authorize)
                return Response(image['data'],media_type=image['mime'],headers={'Cache-Control':'no-store','Pragma':'no-cache','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"})
            else:result=await anyio.to_thread.run_sync(lambda:store.read(key))
            await anyio.to_thread.run_sync(authorize)
            return packet(result)
        except DraftError as error:return failure(FeedbackError(error.code,error.status))
        except FeedbackError as error:return failure(error)
        except Exception:return failure(FeedbackError('draft_unavailable',503))

    @router.get('/drafts/{key}')
    async def draft_read(request:Request,key:str):return await draft_dispatch(request,key)

    @router.put('/drafts/{key}')
    async def draft_save(request:Request,key:str):return await draft_dispatch(request,key)

    @router.delete('/drafts/{key}')
    async def draft_delete(request:Request,key:str):return await draft_dispatch(request,key)

    @router.put('/drafts/{key}/images/{image_id}')
    async def draft_image_save(request:Request,key:str,image_id:str):return await draft_dispatch(request,key,image_id)

    @router.get('/drafts/{key}/images/{image_id}')
    async def draft_image_read(request:Request,key:str,image_id:str):return await draft_dispatch(request,key,image_id)

    async def dispatch(request, operation, ident=None, attachment_ident=None):
        gate = getattr(request.app.state, 'desktop_login_gate', None)
        generation = None
        try:
            if not getattr(request.app.state, 'business_connection_enabled', False) or not allowed(request, native=True):
                raise FeedbackError('desktop_required', 403)
            if gate is None:
                raise FeedbackError('desktop_login_required', 401)
            generation = await anyio.to_thread.run_sync(_gate_generation, gate)
            state = await anyio.to_thread.run_sync(gate.status)
            if not state['authenticated']:
                raise FeedbackError('desktop_login_required', 401)
            client = FeedbackClient(request.app.state.business_connection)
            # Bind the form/body to the account that authorized the request before
            # reading an upload. Another member signing in cannot inherit its POST.
            expected_identity = await anyio.to_thread.run_sync(lambda: client._session()[2])
            pairs = list(request.query_params.multi_items())
            query = dict(pairs)
            if len(query) != len(pairs):
                raise FeedbackError('invalid_request', 400)
            body = None
            content_type=None
            attachment_id=None
            if request.method == 'POST':
                upload=operation=='upload_attachment'
                if upload:
                    content_types=request.headers.getlist('content-type')
                    attachment_ids=request.headers.getlist('x-attachment-id')
                    if len(content_types)!=1 or content_types[0].strip().lower() not in IMAGE_TYPES:
                        raise FeedbackError('invalid_attachment',415)
                    content_type=content_types[0].strip().lower()
                    if len(attachment_ids)!=1 or not CLIENT_ID.fullmatch(attachment_ids[0]):
                        raise FeedbackError('invalid_request',400)
                    attachment_id=attachment_ids[0]
                elif request.headers.get('content-type', '').partition(';')[0].strip().lower() != 'application/json':
                    raise FeedbackError('invalid_request', 400)
                maximum=IMAGE_LIMIT if upload else AI_BODY_LIMIT if operation=='ai_draft' else BODY_LIMIT
                raw = bytearray()
                async for chunk in request.stream():
                    if len(raw) + len(chunk) > maximum:
                        raise FeedbackError('image_too_large' if upload else 'request_too_large', 413)
                    raw.extend(chunk)
                if upload:
                    body=bytes(raw)
                else:
                    try:
                        body = json.loads(raw or b'{}')
                        if not isinstance(body, dict): raise ValueError
                    except (ValueError, UnicodeError, RecursionError):
                        raise FeedbackError('invalid_request', 400) from None
                del raw
            def still_authorized():
                if not gate.status()['authenticated']:
                    raise FeedbackError('desktop_login_required', 401)
                with gate.lock:
                    if gate.generation != generation:
                        raise FeedbackError('desktop_login_required', 401)
            if operation=='create' and isinstance(body,dict) and ('ai_draft_ref' in body or 'expected_draft_scope' in body):
                from server.feedback_chat_drafts import ChatFeedbackDrafts,actor_scope,submit_reviewed_chat_draft
                from server.feedback_drafts import DraftError
                if not {'ai_draft_ref','expected_draft_scope'} <= set(body):raise FeedbackError('draft_scope_changed',409)
                def submit_chat():
                    def authorize_chat():
                        still_authorized()
                        if client._session()[2]!=expected_identity:raise FeedbackError('draft_scope_changed',409)
                    current,_,_=client._session();authorize_chat()
                    store=ChatFeedbackDrafts(client.connection.folder.parent/'feedback-chat-drafts',actor_scope(current),authorize_chat)
                    clean={key:item for key,item in body.items() if key not in ('ai_draft_ref','expected_draft_scope')}
                    return submit_reviewed_chat_draft(client,store,body['ai_draft_ref'],body['expected_draft_scope'],clean,expected_identity,authorize_chat)
                try:value=await anyio.to_thread.run_sync(submit_chat)
                except DraftError as exc:raise FeedbackError(exc.code,exc.status) from None
            else:
                value = await anyio.to_thread.run_sync(lambda: client.call(operation, ident=ident, body=body, query=query,
                        expected_identity=expected_identity, authorize=still_authorized,attachment_ident=attachment_ident,
                        content_type=content_type,attachment_id=attachment_id))
            current = await anyio.to_thread.run_sync(gate.status)
            unchanged = await anyio.to_thread.run_sync(lambda: _gate_generation(gate) == generation)
            if not current['authenticated'] or not unchanged:
                raise FeedbackError('desktop_login_required', 401)
            if isinstance(value,ImagePacket):
                if isinstance(value,CsvPacket):
                    return Response(value.data,media_type=value.content_type,headers={'Cache-Control':'no-store','Pragma':'no-cache','X-Content-Type-Options':'nosniff','Content-Disposition':'attachment; filename="somnus-feedback.csv"'})
                return Response(value.data,media_type=value.content_type,
                        headers={'Cache-Control':'no-store','Pragma':'no-cache','X-Content-Type-Options':'nosniff',
                                 'Content-Security-Policy':"default-src 'none'; sandbox"})
            return packet(value)
        except FeedbackError as error:
            if gate is not None and error.code in ('session_expired', 'secure_storage_unavailable', 'tls_error'):
                # An old request must never revoke a newer member's login while
                # the network error is being delivered back to this coroutine.
                await anyio.to_thread.run_sync(_invalidate_gate_if_current, gate, generation, error.code)
            return failure(error)
        except Exception:
            return failure(FeedbackError('connection_failed', 502))

    @router.get('/overview')
    async def overview(request: Request): return await dispatch(request, 'overview')

    @router.get('/ai/status')
    async def ai_status(request: Request): return await dispatch(request, 'ai_status')

    @router.get('/app-sync/status')
    async def app_sync_status(request:Request):return await dispatch(request,'app_sync_status')

    @router.post('/app-analysis/retry')
    async def app_analysis_retry(request:Request):return await dispatch(request,'app_analysis_retry')

    @router.post('/app-analysis')
    async def app_analysis(request:Request):return await dispatch(request,'app_analysis')

    @router.post('/app-sync')
    async def app_sync(request:Request):return await dispatch(request,'app_sync')

    @router.post('/ai/profile')
    async def ai_profile(request: Request): return await dispatch(request, 'ai_profile')

    @router.post('/ai/draft')
    async def ai_draft(request: Request): return await dispatch(request, 'ai_draft')

    @router.get('/options')
    async def options(request:Request):return await dispatch(request,'options')

    @router.post('/options')
    async def save_options(request:Request):return await dispatch(request,'save_options')

    @router.post('/issues/bulk')
    async def bulk(request:Request):return await dispatch(request,'bulk')

    @router.get('/issues')
    async def issues(request: Request): return await dispatch(request, 'issues')

    @router.post('/issues')
    async def create_issue(request: Request): return await dispatch(request, 'create')

    @router.get('/issues/export.csv')
    async def export_csv(request:Request):return await dispatch(request,'export_csv')

    @router.get('/assignees')
    async def assignees(request: Request): return await dispatch(request, 'assignees')

    @router.get('/issues/{ident}')
    async def issue(request: Request, ident: str): return await dispatch(request, 'issue', ident)

    @router.get('/issues/{ident}/raw')
    async def raw(request: Request, ident: str): return await dispatch(request, 'raw', ident)

    @router.post('/issues/{ident}/status')
    async def status(request: Request, ident: str): return await dispatch(request, 'status', ident)

    @router.post('/issues/{ident}/edit')
    async def edit(request:Request,ident:str):return await dispatch(request,'edit',ident)

    @router.post('/issues/{ident}/organize')
    async def organize(request:Request,ident:str):return await dispatch(request,'organize',ident)

    @router.post('/issues/{ident}/manage')
    async def manage(request: Request, ident: str): return await dispatch(request, 'manage', ident)

    @router.post('/issues/{ident}/withdraw')
    async def withdraw(request: Request, ident: str): return await dispatch(request, 'withdraw', ident)

    @router.get('/issues/{ident}/attachments')
    async def attachments(request: Request, ident: str): return await dispatch(request, 'attachments', ident)

    @router.post('/issues/{ident}/attachments')
    async def upload_attachment(request: Request, ident: str): return await dispatch(request, 'upload_attachment', ident)

    @router.get('/issues/{ident}/attachments/{attachment_ident}')
    async def image(request: Request, ident: str, attachment_ident: str):
        return await dispatch(request, 'image', ident,attachment_ident)

    @router.get('/weekly-reports')
    async def reports(request: Request): return await dispatch(request, 'weekly_reports')

    @router.get('/weekly-reports/{ident}')
    async def report(request: Request, ident: str): return await dispatch(request, 'weekly_report', ident)

    @router.get('/issues/{ident}/handling')
    async def handling_read(request:Request,ident:str):return await dispatch(request,'handling',ident)

    @router.post('/issues/{ident}/handling')
    async def handling_write(request:Request,ident:str):return await dispatch(request,'handling_mutate',ident)

    @router.get('/issues/{ident}/handling/events')
    async def handling_events(request:Request,ident:str):return await dispatch(request,'handling_events',ident)

    @router.get('/issues/{ident}/handling/operations/{operation_id}')
    async def handling_operation(request:Request,ident:str,operation_id:str):return await dispatch(request,'handling_operation',ident,operation_id)

    return router

# Closed additive manual-workflow bridge; legacy data-source routing stays intact.
from server.manual_feedback_bridge import install as _install_manual_bridge
_install_manual_bridge(globals())

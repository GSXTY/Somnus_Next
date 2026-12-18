"""Native DSH feedback proposal tools. There is deliberately no submit tool."""
import hmac
import json
import secrets

from server.feedback_chat_drafts import FIELDS
from server.feedback_drafts import DraftError
from server.team_feedback import FeedbackError

SERVER_ID = 'team-feedback'
GET_OPTIONS = 'get_feedback_options'
PREPARE = 'prepare_feedback_draft'
QUERY = 'query_feedback_records'

TOOLS = (
    dict(name=QUERY,description='只读查询团队正式反馈记录。source_group必须明确：manual=人工/会话人工确认提交的团队反馈；mobile_app=App用户反馈。不是本机待审核草稿。人工查询不能用SQL user_feedback替代；同时问两来源须分别查询并标注，不得无记录后改查另一来源。只返回共享列表摘要，按next_offset读后续。',
         inputSchema=dict(type='object',properties=dict(source_group=dict(type='string',enum=['manual','mobile_app']),offset=dict(type='integer',minimum=0,maximum=20000),limit=dict(type='integer',minimum=1,maximum=10)),required=['source_group'],additionalProperties=False),annotations=dict(readOnlyHint=True)),
    dict(name=GET_OPTIONS,
         description='读取团队现有反馈选项。只能使用已有型号、固件、类型等；不修改选项。',
         inputSchema=dict(type='object', properties={}, additionalProperties=False),
         annotations=dict(readOnlyHint=True)),
    dict(name=PREPARE,
         description='将用户明确要整理的一个问题准备为本机反馈草稿，绝不提交。raw_text保留用户提供的原文供审核；'
                     'description是整理后的事实描述，不编造结论。聊天图片不会自动附入反馈，用户可在审核时手动补图；'
                     '不要声称已上传附件。未知字段留空，不能设置处理状态、负责人或权限。'
                     '用户必须点击原生草稿卡审核，并亲自确认提交。多个问题逐条准备，勿自动批量提交。',
         inputSchema=dict(type='object',
                          properties={key: dict(type='string', maxLength=limit) for key, limit in FIELDS.items()},
                          required=['description', 'raw_text'], additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=False)),
)


class FeedbackMcp:
    """One lease-bound proposal channel. Model tools never submit."""

    def __init__(self, context, cancel):
        self.client, self.identity, self.authorize, self.store = context
        self.cancel = cancel
        self.token = secrets.token_hex(32)

    def allows(self, token):
        return not self.cancel.is_set() and isinstance(token, str) and hmac.compare_digest(self.token, token)

    def dispatch(self, body):
        packet = {'jsonrpc': '2.0', 'id': body.get('id') if type(body.get('id')) in (int, str) else None}

        def error(code, message):
            return {**packet, 'error': {'code': code, 'message': message}}

        if body.get('jsonrpc') != '2.0' or not isinstance(body.get('method'), str):
            return error(-32600, 'Invalid request')
        method = body['method']
        if 'id' not in body and method.startswith('notifications/'):
            return None
        if type(body.get('id')) not in (int, str):
            return error(-32600, 'Invalid request')
        params = body.get('params', {})
        if not isinstance(params, dict):
            return error(-32602, 'Invalid params')
        try:
            self.authorize()
            if self.cancel.is_set():
                raise FeedbackError('draft_scope_changed', 409)
            if method == 'initialize':
                version = params.get('protocolVersion')
                result = {'protocolVersion': version if version in ('2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05') else '2025-11-25',
                          'capabilities': {'tools': dict(listChanged=False)},
                          'serverInfo': {'name': SERVER_ID, 'version': '1.0'}}
            elif method == 'tools/list':
                result = {'tools': list(TOOLS)}
            elif method == 'ping':
                result = {}
            elif method == 'tools/call':
                name, args = params.get('name'), params.get('arguments', {})
                if name not in (GET_OPTIONS, PREPARE, QUERY) or not isinstance(args, dict):
                    return error(-32602, 'Unknown feedback tool')
                if name == GET_OPTIONS and args:
                    return error(-32602, 'Invalid arguments')
                try:
                    if name == QUERY:
                        value = self.query_records(args)
                    else:
                        value = self.prepare_or_options(name,args)
                    self.authorize()
                    if self.cancel.is_set():raise FeedbackError('draft_scope_changed',409)
                    result = dict(content=[dict(type='text', text=json.dumps(value, ensure_ascii=False))],structuredContent=value,isError=False)
                except (DraftError, FeedbackError) as exc:
                    result = dict(content=[dict(type='text', text=exc.code)], isError=True)
                except Exception:
                    result = dict(content=[dict(type='text', text='feedback_query_unavailable' if name==QUERY else 'feedback_draft_unavailable')], isError=True)
            else:
                return error(-32601, 'Method not found')
        except (DraftError, FeedbackError) as exc:
            return error(-32000, exc.code)
        except Exception:
            return error(-32000, 'feedback_draft_unavailable')
        return {**packet, 'result': result}

    def prepare_or_options(self,name,args):
        choices=self.client.call('options',expected_identity=self.identity,authorize=self.authorize)['options']
        if self.cancel.is_set():raise FeedbackError('draft_scope_changed',409)
        return {'options':choices} if name==GET_OPTIONS else self.store().prepare(args,choices)

    def query_records(self,args):
        if set(args)-{'source_group','offset','limit'} or args.get('source_group') not in ('manual','mobile_app'):raise FeedbackError('invalid_request',400)
        offset,limit=args.get('offset',0),args.get('limit',10)
        if type(offset) is not int or not 0<=offset<=20000 or type(limit) is not int or not 1<=limit<=10:raise FeedbackError('invalid_request',400)
        group=args['source_group']
        packet=self.client.call('issues',query=dict(source_group=group,offset=str(offset),limit=str(limit),range='all',sort='updated_at_desc'),expected_identity=self.identity,authorize=self.authorize)
        self.authorize()
        if self.cancel.is_set():raise FeedbackError('draft_scope_changed',409)
        if packet.get('source_group')!=group or packet.get('source_scoping_supported') is not True:raise FeedbackError('feature_upgrade_required',503)
        rows=packet.get('items')
        if not isinstance(rows,list) or len(rows)>limit or any(row.get('source') not in (('mobile_app',) if group=='mobile_app' else ('manual','chat_import')) for row in rows):raise FeedbackError('invalid_response',502)
        total=packet.get('total')
        if type(total) is not int or total<0 or rows and total<offset+len(rows) or not rows and offset<total:raise FeedbackError('invalid_response',502)
        result=dict(source_group=group,source_label='团队正式人工反馈' if group=='manual' else 'App用户反馈',total=total,offset=offset,items=[])
        for row in rows:
            title=str(row.get('title',''));summary=str(row.get('summary',''))
            item=dict(id=row['id'],source=row['source'],status=row.get('status'),title=title[:80],summary=summary[:120],text_truncated=len(title)>80 or len(summary)>120)
            result['items'].append(item)
            if len(json.dumps(result,ensure_ascii=False).encode())>3000:
                result['items'].pop();break
        if rows and not result['items']:raise FeedbackError('response_too_large',502)
        result['next_offset']=offset+len(result['items']) if offset+len(result['items'])<total else None
        return result

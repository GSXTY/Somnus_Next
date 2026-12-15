"""Account-bound, read-only server App feedback workflow tools."""
import json
from urllib.request import Request, HTTPSHandler, ProxyHandler
from urllib.parse import urlencode
from urllib.error import HTTPError, URLError
from server.business_connection import NoRedirect, endpoint
from server.team_feedback import FeedbackClient, FeedbackError

SERVER_ID = 'feedback-records'
QUERY = 'query_app_feedback_operations'
MINE = 'get_my_handled_app_feedback'
PROPERTIES = dict(
    item_id=dict(type='string',description='Somnus App feedback item ID (32 hexadecimal characters).'),
    source_id=dict(type='string',description='Original App feedback numeric ID, preserved as a string.'),
    start_date=dict(type='string',description='Operation start date YYYY-MM-DD in Asia/Shanghai; supply end_date too.'),
    end_date=dict(type='string',description='Inclusive operation end date YYYY-MM-DD in Asia/Shanghai.'),
    offset=dict(type='integer',minimum=0,maximum=100000),
    limit=dict(type='integer',minimum=1,maximum=50))
TOOLS = (
    dict(name=QUERY,description='Query actual server App feedback workflow changes: who changed which fields, before/after values and when. Read only; excludes manual feedback and source/AI edits. Paginate using next_offset.',
         inputSchema=dict(type='object',properties=dict(PROPERTIES,actor_id=dict(type='string',description='Operator account ID; never the current assignee.'),mine=dict(type='boolean'),handled_only=dict(type='boolean',description='Only effective meaningful handling events, excluding withdrawn counting/progress.')),additionalProperties=False)),
    dict(name=MINE,description='List App feedback I actually handled, using the signed-in operator and effective meaningful workflow events. Current assignment alone does not count. distinct_feedback_count counts feedback; total counts events. Read all pages for complete records.',
         inputSchema=dict(type='object',properties=PROPERTIES,additionalProperties=False)),
)

class FeedbackReadClient:
    def __init__(self, connection, gate):
        self.client, self.gate = FeedbackClient(connection), gate
        self.bound = self.snapshot()
    def snapshot(self):
        if self.gate is None or not self.gate.status()['authenticated']:
            raise FeedbackError('desktop_login_required',401)
        with self.gate.lock: generation = self.gate.generation
        value, token, identity = self.client._session()
        return value, token, identity, generation
    def check(self):
        current = self.snapshot()
        if current[2:] != self.bound[2:]: raise FeedbackError('settings_changed',409)
        return current
    def available(self):
        try: self.check(); return True
        except FeedbackError: return False
    def call(self, name, args):
        spec = next((tool for tool in TOOLS if tool['name']==name),None)
        if spec is None or not isinstance(args,dict) or set(args)-set(spec['inputSchema']['properties']):
            raise FeedbackError('invalid_request',400)
        for key,value in args.items():
            kind = spec['inputSchema']['properties'][key]['type']
            if not (type(value) is int if kind=='integer' else type(value) is bool if kind=='boolean' else isinstance(value,str)):
                raise FeedbackError('invalid_request',400)
        query = {key: str(value).lower() if type(value) is bool else str(value) for key,value in args.items()}
        if name == MINE: query.update(mine='true',handled_only='true')
        value, token, _, _ = self.check()
        # Validate filters locally too, without granting SQL or accepting caller identity for 'mine'.
        from data_gateway.app_feedback_pipeline.operation_queries import filters
        from data_gateway.app_feedback_pipeline.store import PipelineError
        actor = dict(value['account_session']['user'],active=True)
        try: filters(query,actor)
        except PipelineError: raise FeedbackError('invalid_request',400) from None
        connection = self.client.connection
        opener = connection.opener(ProxyHandler({}),HTTPSHandler(context=connection.tls_context(value)),NoRedirect())
        request = Request(endpoint(value['url'])+'/api/app-feedback/v1/operation-records?'+urlencode(query),
                          method='GET',headers={'Authorization':'Bearer '+token,'Accept':'application/json'})
        self.check()
        try:
            with opener.open(request,timeout=20) as response:
                if response.status != 200 or response.headers.get('Content-Type','').partition(';')[0].strip().lower()!='application/json':
                    raise FeedbackError('invalid_pipeline_response',502)
                raw=response.read(128*1024+1)
            if len(raw)>128*1024: raise FeedbackError('response_too_large',502)
            result=json.loads(raw)
            if not isinstance(result,dict) or result.get('schema_version')!=1 or result.get('source')!='mobile_app' or result.get('basis')!='actual_workflow_events' or not isinstance(result.get('items'),list):
                raise FeedbackError('invalid_pipeline_response',502)
            if result.get('current_actor',{}).get('id')!=actor.get('id'): raise FeedbackError('settings_changed',409)
            self.check()
            return result
        except HTTPError as error:
            status=error.code; error.close()
            raise FeedbackError('server_upgrade_required' if status==404 else 'session_expired' if status==401 else 'feedback_query_failed',status) from None
        except (URLError,OSError,TimeoutError): raise FeedbackError('pipeline_connection_failed',503) from None
        except (ValueError,RecursionError): raise FeedbackError('invalid_pipeline_response',502) from None

def client_for(remote):
    # CombinedRemoteData carries personal account authority even when SQL routing is disabled.
    account = getattr(remote,'account_sql',remote)
    connection, gate = getattr(account,'connection',None), getattr(account,'gate',None)
    if connection is None or gate is None: return None
    try: return FeedbackReadClient(connection,gate)
    except FeedbackError: return None

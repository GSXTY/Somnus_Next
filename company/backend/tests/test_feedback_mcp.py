import json
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace

from ai_assistant.feedback_mcp import FeedbackMcp, SERVER_ID, GET_OPTIONS, PREPARE, QUERY
from server.feedback_chat_drafts import ChatFeedbackDrafts
from server.feedback_drafts import DraftError
from server.team_feedback import FeedbackError

SCOPE = 'a' * 64
OPTIONS = {key: [] for key in ('product_models', 'firmware_versions', 'issue_types', 'modules', 'customer_tiers')}


class FakeClient:
    def __init__(self):
        self.calls = []

    def call(self, operation, **kwargs):
        self.calls.append(operation)
        kwargs['authorize']()
        if operation != 'options':
            raise AssertionError(operation)
        return {'options': OPTIONS}


class FeedbackMcpTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.cancel = SimpleNamespace(is_set=lambda: False)
        self.store = ChatFeedbackDrafts(Path(self.temp.name), SCOPE, lambda: None)
        self.client = FakeClient()
        context = (self.client, 'identity', lambda: None, lambda: self.store)
        self.mcp = FeedbackMcp(context, self.cancel)

    def tearDown(self):
        self.temp.cleanup()

    def dispatch(self, method, params=None, ident=1):
        return self.mcp.dispatch(dict(jsonrpc='2.0', id=ident, method=method, params=params or {}))

    def test_tools_never_offer_submit_and_prepare_never_commits(self):
        names = [tool['name'] for tool in self.dispatch('tools/list')['result']['tools']]
        self.assertEqual(names, [QUERY, GET_OPTIONS, PREPARE])
        self.assertNotIn('submit', ' '.join(names))
        result = self.dispatch('tools/call', dict(name=PREPARE, arguments=dict(description='synthetic', raw_text='raw synthetic')))
        content = result['result']
        self.assertFalse(content['isError'])
        value = json.loads(content['content'][0]['text'])
        self.assertTrue(value['requires_confirmation'])
        self.assertEqual(value['status'], 'prepared')
        self.assertEqual(len(self.store.summaries()), 1)
        self.assertEqual(self.store.read(value['draft_ref'])['status'], 'prepared')

    def test_options_tool_is_read_only_and_rejects_arguments(self):
        result = self.dispatch('tools/call', dict(name=GET_OPTIONS, arguments={}))['result']
        self.assertFalse(result['isError'])
        self.assertEqual(result['structuredContent'], {'options': OPTIONS})
        bad = self.dispatch('tools/call', dict(name=GET_OPTIONS, arguments={'x': 1}))
        self.assertEqual(bad['error']['code'], -32602)
        self.assertIn('options', self.client.calls)

    def test_account_cancel_and_storage_errors_are_contained(self):
        ctx = (self.client, 'identity', lambda: None, lambda: self.store)
        cancelled = FeedbackMcp(ctx, SimpleNamespace(is_set=lambda: True))
        self.assertFalse(cancelled.allows('x'))
        self.assertEqual(cancelled.dispatch(dict(jsonrpc='2.0', id=1, method='tools/list'))['error']['code'], -32000)
        result = self.dispatch('tools/call', dict(name=PREPARE, arguments=dict(description='', raw_text='')))
        self.assertTrue(result['result']['isError'])
        self.assertEqual(result['result']['content'][0]['text'], 'invalid_draft')

    def test_unknown_tool_and_invalid_request(self):
        self.assertEqual(self.dispatch('tools/call', dict(name='submit_feedback', arguments={}))['error']['code'], -32602)
        self.assertEqual(self.dispatch('nope')['error']['code'], -32601)
        self.assertEqual(self.mcp.dispatch(dict(jsonrpc='1.0', id=1, method='ping'))['error']['code'], -32600)


class RuntimeWiringTests(unittest.TestCase):
    def test_lease_exposes_team_feedback_only_when_context_is_bound(self):
        from ai_assistant.dsh_next_runtime import DshNextRuntime
        with tempfile.TemporaryDirectory() as folder:
            service = SimpleNamespace(path=Path(folder) / 'assistant.sqlite3', lock=threading.RLock(),
                                      delegation_settings=lambda: dict(enabled=False, dsh_max_depth=0, dsh_max_active=1))
            runtime = DshNextRuntime(service)
            runtime._refresh_model = lambda host: None
            plain = runtime.open(None, None)
            self.assertNotIn('team-feedback', {row['id'] for row in plain['data_servers']})
            runtime.close(plain['id'])
            store_holder = {}
            context = (FakeClient(), 'identity', lambda: None, lambda: store_holder['store'])
            lease = runtime.open(None, None, context)
            self.assertIn('team-feedback', {row['id'] for row in lease['data_servers']})
            token = next(row['token'] for row in lease['data_servers'] if row['id'] == 'team-feedback')
            server = runtime.server(lease['id'], 'team-feedback', token)
            self.assertIsNotNone(server)
            tools=server.dispatch(dict(jsonrpc='2.0',id=1,method='tools/list'))['result']['tools']
            query=next(tool for tool in tools if tool['name']==QUERY)
            self.assertEqual(query['inputSchema']['required'],['source_group'])
            self.assertIn('SQL user_feedback',query['description'])
            self.assertEqual(query['inputSchema']['properties']['limit']['maximum'],10)
            self.assertIsNone(runtime.server(lease['id'], 'team-feedback', 'a' * 64))
            runtime.close(lease['id'])


if __name__ == '__main__':
    unittest.main()

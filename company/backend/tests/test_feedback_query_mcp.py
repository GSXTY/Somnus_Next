import json,threading,unittest
from types import SimpleNamespace
from ai_assistant.feedback_mcp import FeedbackMcp,QUERY,TOOLS
from server.team_feedback import FeedbackError
class QueryTests(unittest.TestCase):
 def fixture(self,packet=None):
  self.calls=[];self.valid=True
  def authorize():
   if not self.valid:raise FeedbackError('desktop_login_required',401)
  def call(operation,**kwargs):
   self.calls.append((operation,kwargs));group=kwargs['query']['source_group']
   return packet if packet is not None else dict(source_group=group,source_scoping_supported=True,total=1,items=[dict(id='a'*32,source='manual' if group=='manual' else 'mobile_app',title='Synthetic',summary='Shared synthetic',status='new',raw_text='PRIVATE',user_uid='PRIVATE')])
  return FeedbackMcp((SimpleNamespace(call=call),'identity',authorize,lambda:None),threading.Event())
 def dispatch(self,tool,args):return tool.dispatch(dict(jsonrpc='2.0',id=1,method='tools/call',params=dict(name=QUERY,arguments=args)))['result']
 def test_sources_are_explicit_and_never_sql_or_private(self):
  tool=self.fixture()
  for source in ('manual','mobile_app'):
   value=self.dispatch(tool,dict(source_group=source));self.assertFalse(value['isError']);self.assertEqual(value['structuredContent']['source_group'],source);self.assertNotIn('PRIVATE',json.dumps(value));self.assertEqual(self.calls[-1][0],'issues')
  self.assertTrue(self.dispatch(tool,{})['isError']);self.assertEqual(len(self.calls),2)
 def test_empty_manual_does_not_fallback_and_missing_capability_is_error(self):
  tool=self.fixture(dict(source_group='manual',source_scoping_supported=True,total=0,items=[]));self.assertFalse(self.dispatch(tool,dict(source_group='manual'))['isError']);self.assertEqual(len(self.calls),1)
  tool=self.fixture(dict(total=0,items=[]));value=self.dispatch(tool,dict(source_group='manual'));self.assertTrue(value['isError']);self.assertEqual(value['content'][0]['text'],'feature_upgrade_required')
 def test_cross_source_and_identity_change_fail_closed(self):
  tool=self.fixture(dict(source_group='manual',source_scoping_supported=True,total=1,items=[dict(source='mobile_app')]));self.assertTrue(self.dispatch(tool,dict(source_group='manual'))['isError'])
  tool=self.fixture();base=tool.client.call
  def changed(*a,**kw):result=base(*a,**kw);self.valid=False;return result
  tool.client.call=changed;self.assertTrue(self.dispatch(tool,dict(source_group='manual'))['isError'])
 def test_utf8_budget_and_pagination(self):
  rows=[dict(id=format(i,'032x'),source='manual',status='new',title='汉'*500,summary='汉'*500) for i in range(10)]
  tool=self.fixture(dict(source_group='manual',source_scoping_supported=True,total=10,items=rows));value=self.dispatch(tool,dict(source_group='manual',limit=10))['structuredContent']
  self.assertLess(len(json.dumps(value,ensure_ascii=False).encode()),4000);self.assertGreater(value['next_offset'],0);self.assertTrue(value['items'][0]['text_truncated'])
  self.assertFalse(any(t['name'].startswith('submit') for t in TOOLS))

 def test_actual_feedback_client_call_prepares_query_before_transport(self):
  from server.team_feedback import FeedbackClient
  client=FeedbackClient(SimpleNamespace());client._session=lambda:({'url':'https://synthetic.invalid','account_session':{'user':{'id':'synthetic-member','role':'member'}}},None,'identity')
  transported=[]
  def transport(suffix,**kwargs):
   query=kwargs['query'];transported.append(query)
   return dict(items=[],total=0,offset=query['offset'],limit=query['limit'],source_group=query['source_group'],source_scoping_supported=True)
  client._transport=transport
  tool=FeedbackMcp((client,'identity',lambda:None,lambda:None),threading.Event())
  for source in ('manual','mobile_app'):
   result=self.dispatch(tool,dict(source_group=source,offset=20000,limit=10));self.assertFalse(result['isError'],result);self.assertIsNone(result['structuredContent']['next_offset'])
  self.assertEqual([q['source_group'] for q in transported],['manual','mobile_app']);self.assertTrue(all(q['range']=='all' and q['limit']==10 for q in transported))
 def test_inconsistent_empty_page_cannot_loop(self):
  tool=self.fixture(dict(source_group='manual',source_scoping_supported=True,total=2,items=[]));self.assertTrue(self.dispatch(tool,dict(source_group='manual'))['isError'])

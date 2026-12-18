import hashlib,tempfile,unittest
from pathlib import Path
from server.feedback_excel_batches import ExcelFeedbackBatches
from server.feedback_chat_drafts import canonical
from server.feedback_drafts import DraftError
from server.team_feedback import FeedbackError
SCOPE='a'*64
def preview(count=2,issues=None):
 return dict(source_id='sha256:'+'f'*64,sha256='f'*64,rows=[dict(source=dict(sheet='Sheet1',row=i+2,cells={'description':'A'+str(i+2)}),values=dict(title='Report '+str(i),summary='Reviewed public summary',description='private '+str(i),feedback_date='2026-12-17',issue_type='bug'),raw_cells={'A':{'value':'original '+str(i),'type':'s'}},issues=issues or []) for i in range(count)])
class Server:
 def __init__(self):self.requests=[];self.commits={};self.lose=set()
 def call(self,operation,*,body,expected_identity,authorize):
  authorize();assert operation=='create';key=body['client_id'];self.requests.append(key);raw=canonical(body)
  if key in self.commits:
   if self.commits[key][0]!=raw:raise FeedbackError('conflict',409)
  else:self.commits[key]=(raw,hashlib.md5(key.encode()).hexdigest())
  if key in self.lose:self.lose.remove(key);raise FeedbackError('upstream_unavailable',502)
  return {'issue':{'id':self.commits[key][1]},'created':False}
class BatchTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.clock=[1000];self.valid=True;self.server=Server();self.store=ExcelFeedbackBatches(Path(self.temp.name),SCOPE,self.authorize,clock=lambda:self.clock[0])
 def tearDown(self):self.temp.cleanup()
 def authorize(self):
  if not self.valid:raise FeedbackError('desktop_login_required',401)
 def prepare(self,n=2,issues=None):return self.store.prepare(preview(n,issues),'synthetic.xlsx','session-a')
 def submit(self,p,confirmed=True):return self.store.submit(p['batch_ref'],SCOPE,p['version'],[i['item_id'] for i in p['items']],self.server,'identity',confirmed=confirmed)
 def test_partial_loss_reopen_keeps_commits(self):
  p=self.prepare();lost=p['items'][1]['client_id'];first=p['items'][0]['client_id'];self.server.lose.add(lost);p=self.submit(p)
  self.assertEqual([i['status'] for i in p['items']],['committed','unknown']);self.assertEqual(len(self.server.commits),2)
  self.store=ExcelFeedbackBatches(Path(self.temp.name),SCOPE,self.authorize,clock=lambda:self.clock[0]);p=self.submit(self.store.read(p['batch_ref']))
  self.assertEqual([i['status'] for i in p['items']],['committed','committed']);self.assertEqual(self.server.requests.count(first),1);self.assertEqual(self.server.requests.count(lost),2);self.assertEqual(len(self.server.commits),2)
  with self.assertRaises(DraftError):self.store.review(p['batch_ref'],SCOPE,p['version'],[dict(item_id=p['items'][0]['item_id'],draft={'title':'changed'})])
 def test_stale_version_and_committed_never_post_again(self):
  p=self.prepare(1);version=p['version'];p=self.submit(p);count=len(self.server.requests)
  with self.assertRaises(DraftError):self.store.submit(p['batch_ref'],SCOPE,version,[p['items'][0]['item_id']],self.server,'identity',confirmed=True)
  self.submit(p);self.assertEqual(len(self.server.requests),count)
 def test_confirmation_scope_and_source(self):
  p=self.prepare(1)
  with self.assertRaises(DraftError):self.submit(p,False)
  other=ExcelFeedbackBatches(Path(self.temp.name),'b'*64,lambda:None)
  with self.assertRaises(DraftError):other.read(p['batch_ref'])
  self.assertFalse(self.server.requests);draft={**p['items'][0]['draft'],'description':'human','raw_text':'replace source'}
  p=self.store.review(p['batch_ref'],SCOPE,p['version'],[dict(item_id=p['items'][0]['item_id'],draft=draft)]);self.submit(p)
  raw=next(iter(self.server.commits.values()))[0];self.assertIn('original 0',raw);self.assertNotIn('replace source',raw)
 def test_only_human_correction_can_clear_issue(self):
  p=self.prepare(1,[{'field':'description','code':'formula_requires_confirmation','cell':'A2'}]);draft={**p['items'][0]['draft'],'description':'model'}
  p=self.store.review(p['batch_ref'],SCOPE,p['version'],[dict(item_id=p['items'][0]['item_id'],draft=draft)],session_id='session-a');self.assertTrue(p['items'][0]['issues'])
  with self.assertRaises(DraftError):self.submit(p)
  draft['description']='human';p=self.store.review(p['batch_ref'],SCOPE,p['version'],[dict(item_id=p['items'][0]['item_id'],draft=draft,confirmed_fields=['description'])]);self.assertFalse(p['items'][0]['issues']);self.assertEqual(self.submit(p)['items'][0]['status'],'committed')
 def test_generation_changes_after_server_commit(self):
  p=self.prepare(1);base=self.server.call
  def changed(*a,**kw):result=base(*a,**kw);self.valid=False;return result
  self.server.call=changed
  with self.assertRaises(FeedbackError):self.submit(p)
  self.valid=True;self.clock[0]+=61;self.server.call=base;p=self.store.read(p['batch_ref']);self.assertEqual(p['items'][0]['status'],'unknown')
  self.assertEqual(self.submit(p)['items'][0]['status'],'committed');self.assertEqual(len(self.server.commits),1)
 def test_source_reuse_and_capacity(self):
  p=self.prepare();self.assertEqual(self.prepare()['batch_ref'],p['batch_ref'])
  with self.assertRaises(DraftError):self.prepare(101)
  with self.assertRaises(DraftError):self.store.review(p['batch_ref'],SCOPE,p['version'],[dict(item_id=p['items'][0]['item_id'],draft={})],session_id='other')

class MappingRequirementTests(unittest.TestCase):
 def test_missing_mapping_returns_headers_instead_of_empty_drafts(self):
  from server.feedback_excel_batches import ExcelFeedbackBatches
  import tempfile
  from pathlib import Path
  temp=tempfile.TemporaryDirectory()
  try:
   store=ExcelFeedbackBatches(Path(temp.name),SCOPE,lambda:None)
   preview_data=preview(2)
   preview_data['headers']=[{'column':'A','label':'description'}]
   for row in preview_data['rows']: row['values']={}
   result=store.prepare(preview_data,'synthetic.xlsx','session-a')
   self.assertTrue(result['requires_mapping'])
   self.assertIn('headers',result)
   self.assertEqual(store.list_batches()['total'],0)
   with self.assertRaises(DraftError):store.read('fbx_'+'a'*64)
  finally: temp.cleanup()

if __name__=='__main__':unittest.main()

import asyncio,io,json,threading
from types import SimpleNamespace
from urllib.parse import quote
from unittest.mock import patch
import httpx
from fastapi import FastAPI
from openpyxl import Workbook
from server.feedback_excel_batches import create_excel_router
class RouteTests(unittest.IsolatedAsyncioTestCase):
 async def asyncSetUp(self):
  self.temp=tempfile.TemporaryDirectory();self.server=Server();self.server.connection=SimpleNamespace(folder=Path(self.temp.name)/'business')
  self.server._session=lambda:({'url':'https://synthetic.invalid','account_session':{'user':{'id':'synthetic'}}},None,'identity')
  self.authorize=lambda:None;self.app=FastAPI();self.app.state.desktop_login_gate=SimpleNamespace(status=lambda:dict(authenticated=True,instance_id='a'*32,generation=1,account_scope='c'*64))
  @self.app.get('/health')
  async def health():return {'healthy':True}
  self.app.include_router(create_excel_router(lambda request,native=False:True),prefix='/api/assistant/team-feedback')
  self.context=patch('server.feedback_excel_batches.native_context',lambda state:(self.server,'identity',self.authorize,None));self.context.start()
  self.client=httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app),base_url='http://fixture')
 async def asyncTearDown(self):await self.client.aclose();self.context.stop();self.temp.cleanup()
 async def upload(self,extra=None,*,meta_extra=None,rows=1,multisheet=False):
  workbook=Workbook();workbook.active.append(['description'])
  for number in range(rows):workbook.active.append(['synthetic private row '+str(number)])
  if multisheet:workbook.create_sheet('Second').append(['other worksheet header'])
  stream=io.BytesIO();workbook.save(stream);raw=stream.getvalue()
  headers={'x-somnus-import-account-key':'a'*32+':1:'+'c'*64,'x-somnus-import':quote(json.dumps(dict(resource_id='sha256:'+hashlib.sha256(raw).hexdigest(),filename='synthetic.xlsx',session_id='session-a',mapping={'description':'A'},**(meta_extra or {}))))}
  headers.update(extra or {})
  return await self.client.post('/api/assistant/team-feedback/ai/excel-batches/prepare',headers=headers,content=raw)
 async def test_real_upload_model_proposal_human_review_and_confirm(self):
  response=await self.upload();self.assertEqual(response.status_code,200,response.text);p=response.json();self.assertFalse(self.server.requests)
  root='/api/assistant/team-feedback/ai/excel-batches/'+p['batch_ref'];item=p['items'][0]
  draft=dict(title='Human-reviewed title',summary='Public summary',description='description',feedback_date='2026-12-17',issue_type='bug')
  response=await self.client.post(root+'/propose',headers={'x-somnus-import-account-key':'a'*32+':1:'+'c'*64},json=dict(expected_batch_scope=p['batch_scope'],expected_version=p['version'],session_id='session-a',items=[dict(item_id=item['item_id'],draft=draft)]))
  self.assertEqual(response.status_code,200,response.text);p=response.json();self.assertFalse(self.server.requests)
  response=await self.client.post(root+'/submit',json=dict(expected_batch_scope=p['batch_scope'],expected_version=p['version'],item_ids=[item['item_id']],confirmed=False));self.assertEqual(response.status_code,400);self.assertFalse(self.server.requests)
  response=await self.client.post(root+'/submit',json=dict(expected_batch_scope=p['batch_scope'],expected_version=p['version'],item_ids=[item['item_id']],confirmed=True));self.assertEqual(response.status_code,200,response.text);self.assertEqual(response.json()['items'][0]['status'],'committed');self.assertEqual(len(self.server.commits),1)
  response=await self.client.get(root);self.assertEqual(response.json()['items'][0]['status'],'committed')
 async def test_discard_route_deletes_only_unsubmitted_batch(self):
  response=await self.upload();self.assertEqual(response.status_code,200,response.text);p=response.json();root='/api/assistant/team-feedback/ai/excel-batches/'+p['batch_ref']
  bad=await self.client.request('DELETE',root,json={'expected_batch_scope':'b'*64});self.assertEqual(bad.status_code,409)
  gone=await self.client.request('DELETE',root,json={'expected_batch_scope':p['batch_scope']});self.assertEqual(gone.status_code,200,gone.text);self.assertTrue(gone.json()['discarded'])
  missing=await self.client.get(root);self.assertEqual(missing.status_code,404)
  self.assertFalse(self.server.requests)
 async def test_origin_and_captured_generation_are_enforced(self):


  self.assertEqual((await self.upload({'origin':'https://outside.invalid'})).status_code,403)
  self.assertEqual((await self.upload({'x-somnus-import-account-key':'a'*32+':0:'+'c'*64})).status_code,409)
  self.assertFalse(self.server.requests)
 async def test_xlsx_parsing_does_not_block_health(self):
  from ai_assistant.feedback_excel_import import preview_workbook
  entered,release=threading.Event(),threading.Event()
  def blocked(*a,**kw):entered.set();release.wait(2);return preview_workbook(*a,**kw)
  with patch('ai_assistant.feedback_excel_import.preview_workbook',blocked):
   app=FastAPI();app.state.desktop_login_gate=self.app.state.desktop_login_gate
   @app.get('/health')
   async def health():return {'healthy':True}
   app.include_router(create_excel_router(lambda request,native=False:True),prefix='/api/assistant/team-feedback')
   await self.client.aclose();self.client=httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://fixture')
   pending=asyncio.create_task(self.upload())
   try:
    did_enter=await asyncio.wait_for(asyncio.to_thread(entered.wait,1),1.5)
    if not did_enter:
     response=await pending;self.fail(str(response.status_code)+': '+response.text)
    self.assertEqual((await asyncio.wait_for(self.client.get('/health'),.5)).status_code,200)
   finally:release.set()
   self.assertEqual((await pending).status_code,200)

class GatewayContractTests(unittest.TestCase):
 def test_actual_remote_create_same_client_returns_existing_and_changed_payload_conflicts(self):
  from data_gateway.accounts import Accounts,AccountError
  from data_gateway.feedback import Feedback
  with tempfile.TemporaryDirectory() as directory:
   root=Path(directory);accounts=Accounts(root/'accounts.sqlite3');accounts.initialize_admin('fixture-admin','Synthetic Admin','Fixture-password-123!');token=accounts.login('fixture-admin','Fixture-password-123!','synthetic-client')['token']
   feedback=Feedback(root/'feedback.sqlite3',accounts,ai_database=root/'ai.sqlite3')
   body=dict(client_id='excel_'+'a'*32,title='Synthetic public title',summary='Synthetic summary',category='auto',source='chat_import',source_name='excel-row.json',raw_text='{"synthetic":true}')
   first=feedback.create(token,body);second=feedback.create(token,body)
   self.assertEqual(first['issue']['id'],second['issue']['id']);self.assertFalse(second['created'])
   with self.assertRaises(AccountError) as caught:feedback.create(token,{**body,'title':'changed'})
   self.assertEqual(caught.exception.status,409)

class SafetyTests(unittest.TestCase):
 setUp=BatchTests.setUp
 tearDown=BatchTests.tearDown
 authorize=BatchTests.authorize
 prepare=BatchTests.prepare
 submit=BatchTests.submit
 def test_discard_keeps_committed_and_removes_pending(self):
  p=self.prepare(2);scope=p['batch_scope']
  out=self.store.submit(p['batch_ref'],scope,p['version'],[p['items'][0]['item_id']],self.server,'identity',confirmed=True)
  self.assertEqual([i['status'] for i in out['items']],['committed','prepared'])
  result=self.store.discard(p['batch_ref'],scope)
  self.assertEqual(result,{'discarded':True,'batch_ref':p['batch_ref'],'remaining':1})
  kept=self.store.read(p['batch_ref'])
  self.assertEqual([i['status'] for i in kept['items']],['committed'])
  self.assertEqual(kept['items'][0]['issue_id'],out['items'][0]['issue_id'])
  self.assertEqual(self.store.list_batches(0,20,'pending')['total'],0)
  self.assertEqual(self.store.list_batches(0,20,'committed')['total'],1)
  self.assertEqual(self.server.requests.count(p['items'][1]['client_id']),0)
 def test_discard_removes_only_never_submitted_draft(self):
  p=self.prepare();scope=self.store.read(p['batch_ref'])['batch_scope']
  with self.assertRaises(DraftError):self.store.discard(p['batch_ref'],'b'*64)
  self.assertEqual(self.store.discard(p['batch_ref'],scope)['discarded'],True)
  with self.assertRaises(DraftError):self.store.read(p['batch_ref'])
  submitted=self.prepare(1);self.submit(submitted)
  with self.assertRaises(DraftError):self.store.discard(submitted['batch_ref'],scope)
  self.assertEqual(self.store.read(submitted['batch_ref'])['items'][0]['status'],'committed')
  pending=self.prepare(1);self.server.lose.add(pending['items'][0]['client_id'])
  unknown=self.submit(pending)
  with self.assertRaises(DraftError):self.store.discard(unknown['batch_ref'],scope)
 def test_explicit_same_uid_confirmation_is_human_only_and_audited(self):
  data=preview(1,[{'field':'user_uid','code':'numeric_uid_requires_confirmation','cell':'B2'}]);data['rows'][0]['values']['user_uid']='123'
  p=self.store.prepare(data,'uid.xlsx','session-a');item=p['items'][0];change=dict(item_id=item['item_id'],draft=item['draft'],confirmed_fields=['user_uid'])
  with self.assertRaises(DraftError):self.store.review(p['batch_ref'],SCOPE,p['version'],[change],session_id='session-a')
  p=self.store.review(p['batch_ref'],SCOPE,p['version'],[change]);self.assertFalse(p['items'][0]['issues']);self.assertEqual(p['items'][0]['draft']['user_uid'],'123');self.assertEqual(p['items'][0]['human_confirmations'][0]['cell'],'B2')
 def test_formula_cannot_be_confirmed_without_human_literal(self):
  data=preview(1,[{'field':'description','code':'formula_requires_confirmation','cell':'A2'}]);data['rows'][0]['values']['description']='=EXTERNAL()'
  p=self.store.prepare(data,'formula.xlsx','session-a');item=p['items'][0]
  p=self.store.review(p['batch_ref'],SCOPE,p['version'],[dict(item_id=item['item_id'],draft=item['draft'],confirmed_fields=['description'])]);self.assertTrue(p['items'][0]['issues'])
  with self.assertRaises(DraftError):self.submit(p)
 def test_auth_failure_stops_remaining_rows_and_preserves_frozen_intents(self):
  p=self.prepare();calls=[]
  def reject(*a,**kw):calls.append(kw['body']['client_id']);raise FeedbackError('session_expired',401)
  self.server.call=reject
  with self.assertRaises(FeedbackError):self.submit(p)
  self.assertEqual(len(calls),1);p=self.store.read(p['batch_ref']);self.assertEqual([x['status'] for x in p['items']],['unknown','unknown'])
  with self.assertRaises(DraftError):self.store.review(p['batch_ref'],SCOPE,p['version'],[dict(item_id=p['items'][1]['item_id'],draft=p['items'][1]['draft'])])
 def test_parallel_submit_does_not_post_active_item_again(self):
  import concurrent.futures
  p=self.prepare(1);entered,release=threading.Event(),threading.Event();base=self.server.call
  def blocked(*a,**kw):entered.set();release.wait(2);return base(*a,**kw)
  self.server.call=blocked
  with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
   running=pool.submit(self.submit,p)
   try:
    self.assertTrue(entered.wait(1));latest=self.store.read(p['batch_ref']);self.assertEqual(latest['items'][0]['status'],'submitting')
    response=self.submit(latest);self.assertEqual(response['items'][0]['status'],'submitting')
   finally:release.set()
   self.assertEqual(running.result()['items'][0]['status'],'committed')
  self.assertEqual(len(self.server.requests),1)

class SourceIdentityTests(unittest.TestCase):
 setUp=BatchTests.setUp
 tearDown=BatchTests.tearDown
 authorize=BatchTests.authorize
 submit=BatchTests.submit
 def test_overlap_ranges_and_renamed_file_share_committed_row_identity(self):
  data=preview(3);first={**data,'rows':data['rows'][:2]};second={**data,'rows':data['rows'][1:]}
  a=self.store.prepare(first,'original.xlsx','session-a');b=self.store.prepare(second,'renamed.xlsx','session-a')
  self.assertEqual(a['items'][1]['client_id'],b['items'][0]['client_id']);self.assertEqual(a['items'][1]['item_id'],b['items'][0]['item_id'])
  self.submit(a);b=self.store.read(b['batch_ref']);self.assertEqual(b['items'][0]['status'],'committed');self.submit(b)
  self.assertEqual(len(self.server.commits),3);self.assertEqual(len(self.server.requests),3)
 def test_unknown_shared_source_intent_retries_same_client_and_new_sha_is_new_version(self):
  data=preview(1);a=self.store.prepare(data,'original.xlsx','session-a');self.server.lose.add(a['items'][0]['client_id']);self.submit(a)
  b=self.store.prepare(data,'renamed.xlsx','session-a');self.assertEqual(b['items'][0]['status'],'unknown');self.assertEqual(a['items'][0]['client_id'],b['items'][0]['client_id']);self.submit(b);self.assertEqual(len(self.server.commits),1)
  newer=self.store.prepare({**data,'sha256':'e'*64},'changed.xlsx','session-a');self.assertNotEqual(newer['items'][0]['client_id'],a['items'][0]['client_id']);self.assertEqual(newer['items'][0]['status'],'prepared')

class SelectionRouteTests(unittest.IsolatedAsyncioTestCase):
 asyncSetUp=RouteTests.asyncSetUp
 asyncTearDown=RouteTests.asyncTearDown
 upload=RouteTests.upload
 async def test_multi_sheet_requires_selection_without_creating_batch(self):
  result=await self.upload(multisheet=True);self.assertEqual(result.status_code,200,result.text);body=result.json();self.assertTrue(body['requires_sheet_selection']);self.assertEqual(len(body['sheets']),2);self.assertNotIn('batch_ref',body);self.assertFalse(self.server.requests)
 async def test_over_limit_does_not_truncate_and_explicit_original_row_range_works(self):
  result=await self.upload(rows=101);self.assertEqual(result.status_code,413,result.text);self.assertEqual(result.json()['error']['code'],'excel_row_limit')
  result=await self.upload(rows=101,meta_extra={'row_start':3,'row_end':102});self.assertEqual(result.status_code,200,result.text);items=result.json()['items'];self.assertEqual(len(items),100);self.assertEqual(items[0]['source']['row'],3);self.assertEqual(items[-1]['source']['row'],102);self.assertFalse(self.server.requests)

class DerivedUidTests(unittest.TestCase):
 setUp=BatchTests.setUp
 tearDown=BatchTests.tearDown
 authorize=BatchTests.authorize
 prepare=BatchTests.prepare
 def test_model_derived_uid_without_column_mapping_requires_human_confirmation(self):
  p=self.prepare(1);item=p['items'][0];draft={**item['draft'],'user_uid':'123'}
  p=self.store.review(p['batch_ref'],SCOPE,p['version'],[dict(item_id=item['item_id'],draft=draft)],session_id='session-a')
  self.assertEqual(p['items'][0]['issues'][0]['code'],'model_uid_requires_confirmation')
  with self.assertRaises(DraftError):self.store.review(p['batch_ref'],SCOPE,p['version'],[dict(item_id=item['item_id'],draft=draft,confirmed_fields=['user_uid'])],session_id='session-a')
  p=self.store.review(p['batch_ref'],SCOPE,p['version'],[dict(item_id=item['item_id'],draft=draft,confirmed_fields=['user_uid'])]);self.assertFalse(p['items'][0]['issues']);self.assertTrue(p['items'][0]['human_confirmations'])

class LauncherVerificationTests(unittest.TestCase):
 def test_excel_probe_is_memory_only(self):
  from launcher import self_test_excel_feedback
  with patch('launcher.configure_product_environment',side_effect=AssertionError('must not configure user profile')):
   self.assertEqual(self_test_excel_feedback(),{'excel_parser':True,'batch_store':True,'rows':1})
 def test_normal_launcher_still_calls_cli(self):
  import os,runpy,sys
  called=[]
  with patch.object(sys,'argv',['launcher.py']),patch.dict(sys.modules,{'server.cli':SimpleNamespace(main=lambda:called.append(True))}),patch.dict(os.environ,{},clear=False):
   with self.assertRaises(SystemExit) as result:runpy.run_path(str(Path(__file__).resolve().parents[1]/'launcher.py'),run_name='__main__')
   self.assertEqual(result.exception.code,0)
  self.assertEqual(called,[True])

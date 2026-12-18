"""Native API -> durable batch -> actual temporary remote database; no production I/O."""
from pathlib import Path
import unittest
import test_feedback_excel_batches as existing
from data_gateway.accounts import Accounts
from data_gateway.feedback import Feedback
from server.team_feedback import FeedbackError

class RealGatewayFlow(unittest.IsolatedAsyncioTestCase):
 asyncSetUp=existing.RouteTests.asyncSetUp
 asyncTearDown=existing.RouteTests.asyncTearDown
 upload=existing.RouteTests.upload
 async def test_confirm_response_loss_actual_database_idempotency(self):
  root=Path(self.temp.name);accounts=Accounts(root/'accounts.sqlite3')
  accounts.initialize_admin('synthetic-admin','Synthetic Admin','Fixture-password-123!')
  token=accounts.login('synthetic-admin','Fixture-password-123!','synthetic-client')['token']
  remote=Feedback(root/'remote.sqlite3',accounts,ai_database=root/'ai.sqlite3');calls=[];lost=[True]
  def create(operation,*,body,expected_identity,authorize):
   authorize();self.assertEqual(operation,'create');calls.append(body['client_id']);result=remote.create(token,body)
   if lost[0]:lost[0]=False;raise FeedbackError('upstream_unavailable',502)
   return result
  self.server.call=create
  response=await self.upload();self.assertEqual(response.status_code,200,response.text);p=response.json()
  url='/api/assistant/team-feedback/ai/excel-batches/'+p['batch_ref'];item=p['items'][0]
  draft=dict(title='Synthetic title',summary='Synthetic summary',description='Human checked description',feedback_date='2026-12-17',issue_type=remote.options(token)['options']['issue_types'][0])
  response=await self.client.post(url+'/propose',headers={'x-somnus-import-account-key':'a'*32+':1:'+'c'*64},json=dict(expected_batch_scope=p['batch_scope'],expected_version=p['version'],session_id='session-a',items=[dict(item_id=item['item_id'],draft=draft)]))
  self.assertEqual(response.status_code,200,response.text);p=response.json();self.assertEqual(calls,[])
  response=await self.client.post(url+'/review',json=dict(expected_batch_scope=p['batch_scope'],expected_version=p['version'],items=[dict(item_id=item['item_id'],draft=draft)]))
  self.assertEqual(response.status_code,200,response.text);p=response.json()
  async def submit(packet,confirmed):
   return await self.client.post(url+'/submit',json=dict(expected_batch_scope=packet['batch_scope'],expected_version=packet['version'],item_ids=[item['item_id']],confirmed=confirmed))
  self.assertEqual((await submit(p,False)).status_code,400);self.assertEqual(calls,[])
  response=await submit(p,True);self.assertEqual(response.status_code,200,response.text);p=response.json();self.assertEqual(p['items'][0]['status'],'unknown')
  response=await submit(p,True);self.assertEqual(response.status_code,200,response.text);p=response.json();self.assertEqual(p['items'][0]['status'],'committed')
  self.assertEqual(len(calls),2);self.assertEqual(calls[0],calls[1]);await submit(p,True);self.assertEqual(len(calls),2)

 async def test_model_read_requires_current_session_and_generation(self):
  response=await self.upload();self.assertEqual(response.status_code,200);packet=response.json()
  url='/api/assistant/team-feedback/ai/excel-batches/'+packet['batch_ref']
  headers={'x-somnus-import-session-id':'other-session','x-somnus-import-account-key':'a'*32+':1:'+'c'*64}
  self.assertEqual((await self.client.get(url,headers=headers)).status_code,409)
  headers['x-somnus-import-session-id']='session-a'
  self.assertEqual((await self.client.get(url,headers=headers)).status_code,200)
  headers['x-somnus-import-account-key']='a'*32+':0:'+'c'*64
  self.assertEqual((await self.client.get(url,headers=headers)).status_code,409)
  self.assertEqual((await self.client.get(url)).status_code,200)

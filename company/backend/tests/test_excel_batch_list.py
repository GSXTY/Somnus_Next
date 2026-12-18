import asyncio,json,threading,unittest
from test_feedback_excel_batches import preview,SCOPE
from server.feedback_excel_batches import ExcelFeedbackBatches
from server.feedback_drafts import DraftError
import test_feedback_excel_batches as existing

class ListStoreTests(unittest.TestCase):
 setUp=existing.BatchTests.setUp
 tearDown=existing.BatchTests.tearDown
 authorize=existing.BatchTests.authorize
 def test_old_69_rows_summary_has_no_content_and_no_invented_time(self):
  p=self.store.prepare(preview(69),'synthetic.xlsx','session-a')
  with self.store.db(True) as db:
   value=self.store._read(db,p['batch_ref']);value.pop('created_at');value.pop('updated_at');db.execute('UPDATE batches SET packet=? WHERE ref=?',(json.dumps(value),p['batch_ref']))
  result=self.store.list_batches();self.assertEqual(result['total'],1);item=result['items'][0]
  self.assertEqual(item['total'],69);self.assertEqual(item['counts']['prepared'],69);self.assertIsNone(item['updated_at'])
  raw=json.dumps(result);self.assertNotIn('original_cells',raw);self.assertNotIn('session-a',raw);self.assertNotIn('private',raw);self.assertNotIn('description',raw)
  other=ExcelFeedbackBatches(self.temp.name,'b'*64,self.authorize);self.assertEqual(other.list_batches()['total'],0)
 def test_filter_before_pagination_and_invalid_bounds(self):
  packets=[self.store.prepare(preview(i+1),'file'+str(i)+'.xlsx','session-a') for i in range(3)]
  self.assertEqual(self.store.list_batches(1,1)['total'],3);self.assertEqual(len(self.store.list_batches(1,1)['items']),1)
  self.assertEqual(self.store.list_batches(99,1)['items'],[]);self.assertEqual(self.store.list_batches(status='committed')['total'],0)
  first=packets[0];self.store.submit(first['batch_ref'],SCOPE,first['version'],[first['items'][0]['item_id']],self.server,'identity',confirmed=True)
  self.assertEqual(self.store.list_batches(status='pending')['total'],2);self.assertEqual(self.store.list_batches(status='committed')['total'],1);self.assertEqual(self.store.list_batches(status='all')['total'],3)
  for args in [(-1,20),(0,0),(0,101)]:
   with self.assertRaises(DraftError):self.store.list_batches(*args)

class ListRouteTests(unittest.IsolatedAsyncioTestCase):
 asyncSetUp=existing.RouteTests.asyncSetUp
 asyncTearDown=existing.RouteTests.asyncTearDown
 upload=existing.RouteTests.upload
 async def test_list_authorization_query_and_worker_responsiveness(self):
  await self.upload();url='/api/assistant/team-feedback/ai/excel-batches'
  result=await self.client.get(url+'?offset=0&limit=20&status=pending');self.assertEqual(result.status_code,200,result.text);self.assertEqual(result.json()['total'],1)
  for query in ['?limit=0','?offset=-1','?limit=2&limit=3','?unknown=1','?status=invalid']:
   self.assertEqual((await self.client.get(url+query)).status_code,400)
  valid=[True]
  def authorize():
   if not valid[0]:raise existing.FeedbackError('desktop_login_required',401)
  self.authorize=authorize
  entered,release=threading.Event(),threading.Event();original=ExcelFeedbackBatches.list_batches
  def blocked(store,*a):entered.set();release.wait(2);return original(store,*a)
  from unittest.mock import patch
  with patch.object(ExcelFeedbackBatches,'list_batches',blocked):
   pending=asyncio.create_task(self.client.get(url))
   try:
    self.assertTrue(await asyncio.to_thread(entered.wait,1));self.assertEqual((await asyncio.wait_for(self.client.get('/health'),.5)).status_code,200)
    valid[0]=False
   finally:release.set()
   self.assertEqual((await pending).status_code,401)

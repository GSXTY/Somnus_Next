import json,tempfile,unittest
from pathlib import Path
from server.feedback_chat_drafts import ChatFeedbackDrafts,MAX_DRAFTS
from server.feedback_drafts import DraftError
from server.feedback_excel_batches import create_feedback_draft_list_router
import test_feedback_excel_batches as existing
OPTIONS={key:[] for key in ('product_models','firmware_versions','issue_types','modules','customer_tiers')}
SCOPE='a'*64
class RetentionTests(unittest.TestCase):
 def test_old_pending_is_readable_and_prepare_never_evicts_history(self):
  with tempfile.TemporaryDirectory() as folder:
   clock=[1];store=ChatFeedbackDrafts(folder,SCOPE,lambda:None,clock=lambda:clock[0]);old=store.prepare({'description':'synthetic','raw_text':'synthetic'},OPTIONS)
   clock[0]=100*86400
   store.prepare({'description':'second','raw_text':'second'},OPTIONS)
   self.assertEqual(store.read(old['draft_ref'])['status'],'prepared');self.assertEqual(len(store.summaries()),2)
   other=ChatFeedbackDrafts(folder,'b'*64,lambda:None);self.assertEqual(other.summaries(),[])
   for _ in range(MAX_DRAFTS-2):store.prepare({'description':'bounded','raw_text':'bounded'},OPTIONS)
   with self.assertRaises(DraftError):store.prepare({'description':'extra','raw_text':'extra'},OPTIONS)
   self.assertEqual(len(store.summaries()),MAX_DRAFTS)
 def test_2000_total_capacity_does_not_delete_committed_history(self):
  with tempfile.TemporaryDirectory() as folder:
   store=ChatFeedbackDrafts(folder,SCOPE,lambda:None)
   with store.db(write=True) as db:
    db.executemany('INSERT INTO proposals VALUES(?,?,?,?,?,?,NULL,NULL)',[(('fd_'+format(i,'064x')),'client'+str(i),'{}','[]',1,'committed') for i in range(2000)])
   with self.assertRaises(DraftError):store.prepare({'description':'extra','raw_text':'extra'},OPTIONS)
   self.assertEqual(len(store.summaries()),2000)

class IntentRetentionTests(unittest.TestCase):
 def test_old_unknown_intent_keeps_frozen_client_and_committed_identity(self):
  with tempfile.TemporaryDirectory() as folder:
   clock=[1];store=ChatFeedbackDrafts(folder,SCOPE,lambda:None,clock=lambda:clock[0])
   prepared=store.prepare({'description':'synthetic','raw_text':'synthetic'},OPTIONS);packet=store.read(prepared['draft_ref'])
   body={'client_id':packet['client_id'],'title':'Synthetic'};first=store.freeze(prepared['draft_ref'],SCOPE,body)
   clock[0]=100*86400
   self.assertEqual(store.freeze(prepared['draft_ref'],SCOPE,body)['frozen_payload'],first['frozen_payload'])
   with self.assertRaises(DraftError):store.freeze(prepared['draft_ref'],SCOPE,{**body,'title':'changed'})
   store.committed(prepared['draft_ref'],'a'*32);summary=store.summaries()[0]
   self.assertEqual(summary['status'],'committed');self.assertEqual(summary['issue_id'],'a'*32)
   self.assertEqual(store.freeze(prepared['draft_ref'],SCOPE,body)['client_id'],body['client_id'])

class HumanSubmitTests(unittest.TestCase):
 def test_expired_age_submit_response_loss_reuses_client_and_committed_does_not_create(self):
  from server.feedback_chat_drafts import submit_reviewed_chat_draft
  from server.team_feedback import FeedbackError
  from types import SimpleNamespace
  with tempfile.TemporaryDirectory() as folder:
   clock=[1];store=ChatFeedbackDrafts(folder,SCOPE,lambda:None,clock=lambda:clock[0])
   ref=store.prepare({'description':'synthetic','raw_text':'synthetic'},OPTIONS)['draft_ref'];clock[0]=100*86400
   calls=[];lost=[True]
   def call(operation,**kwargs):
    if operation=='issue':return {'issue':{'id':'a'*32}}
    calls.append(kwargs['body'])
    if lost[0]:lost[0]=False;raise FeedbackError('upstream_unavailable',502)
    return {'issue':{'id':'a'*32},'created':False}
   client=SimpleNamespace(call=call);body=dict(title='Synthetic title',summary='Public synthetic summary',category='auto',raw_text='synthetic')
   def submit(value):return submit_reviewed_chat_draft(client,store,ref,SCOPE,value,'identity',lambda:None)
   with self.assertRaises(FeedbackError):submit(body)
   with self.assertRaises(DraftError):submit({**body,'title':'Changed frozen payload'})
   submit(body);self.assertEqual(calls[0]['client_id'],calls[1]['client_id']);self.assertEqual(store.read(ref)['status'],'committed')
   submit(body);self.assertEqual(len(calls),2)

class UnifiedRouteTests(unittest.IsolatedAsyncioTestCase):
 asyncSetUp=existing.RouteTests.asyncSetUp
 asyncTearDown=existing.RouteTests.asyncTearDown
 upload=existing.RouteTests.upload
 async def test_merge_before_pagination_and_unknown_not_pending_submission(self):
  self.app.include_router(create_feedback_draft_list_router(lambda request,native=False:True),prefix='/api/assistant/team-feedback')
  await self.upload()
  from server.feedback_chat_drafts import actor_scope
  scope=actor_scope(self.server._session()[0]);folder=self.server.connection.folder.parent/'feedback-chat-drafts'
  chat=ChatFeedbackDrafts(folder,scope,lambda:None,clock=lambda:1)
  a=chat.prepare({'description':'private synthetic','raw_text':'secret synthetic'},OPTIONS);b=chat.prepare({'description':'second','raw_text':'second'},OPTIONS)
  with chat.db(write=True) as db:db.execute("UPDATE proposals SET state='submitting' WHERE ref=?",(a['draft_ref'],))
  url='/api/assistant/team-feedback/ai/feedback-drafts'
  pages=[(await self.client.get(url+'?limit=1&offset='+str(i))).json() for i in range(3)]
  self.assertTrue(all(p['total']==3 for p in pages));self.assertEqual(len({p['items'][0]['id'] for p in pages}),3)
  raw=json.dumps(pages);self.assertNotIn('private synthetic',raw);self.assertNotIn('secret synthetic',raw);self.assertIn('unknown',raw)
  self.assertEqual((await self.client.get(url+'?status=committed')).json()['total'],0)
  self.assertEqual((await self.client.get(url+'?limit=0')).status_code,400)

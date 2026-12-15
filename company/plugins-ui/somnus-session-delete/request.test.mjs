import test from 'node:test'
import assert from 'node:assert/strict'
import {deleteSelectedSession} from './src/request.mjs'
test('committed delete with failed UI sync retries only synchronization',async()=>{let posts=0,syncs=0;const result=await deleteSelectedSession({sessionId:'synthetic',fetch:async()=>{posts++;return Response.json({deleted:true,cleanupPending:true})},workspaces:{archiveSession:async()=>{if(++syncs===1)throw Error('sync unavailable')}}});assert.equal(result.deleted,true);assert.match(result.syncError.message,/sync/);await result.retrySync();assert.equal(posts,1);assert.equal(syncs,2)})

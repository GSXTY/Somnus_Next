import test from 'node:test'
import assert from 'node:assert/strict'
import {fetchSchema,askQuestion,runQuery} from '../../../page_design/frontend/src/dashboard/sqlApi.ts'

test('SQL uses the existing same-origin schema, question and explicit query contracts',async()=>{
 const original=globalThis.fetch,requests=[]
 globalThis.fetch=async(path,init)=>{requests.push({path,init});return Response.json(path.endsWith('schema')?{database:'synthetic',tables:[],max_rows:100}:{sql:'SELECT 1',columns:['value'],rows:[[1]],truncated:false,elapsed_ms:1})}
 try {assert.equal((await fetchSchema()).database,'synthetic');await askQuestion('合成问题');await runQuery('SELECT 1');assert.deepEqual(requests.map(r=>r.path),['/api/sql/schema','/api/sql/ask','/api/sql/query']);assert.equal(JSON.parse(requests[1].init.body).question,'合成问题');assert.equal(JSON.parse(requests[2].init.body).sql,'SELECT 1')}finally{globalThis.fetch=original}
})
test('SQL failures remain explicit and no automatic second POST is made',async()=>{
 const original=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;return Response.json({error:'合成查询失败'},{status:400})}
 try{await assert.rejects(askQuestion('合成问题'),/合成查询失败/);assert.equal(calls,1)}finally{globalThis.fetch=original}
})

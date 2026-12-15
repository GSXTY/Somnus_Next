import test from 'node:test'
import assert from 'node:assert/strict'
import {deepStatus,createAnalysisTask,uploadAnalysisFile,safeArtifactUrl,imageArtifact} from '../../../page_design/frontend/src/analysis/deepAnalysisApi.mjs'

test('deep analysis preserves trial/readiness status and rejects malformed service state',async()=>{
 const original=globalThis.fetch;globalThis.fetch=async()=>Response.json({configured:false,execution_ready:false,execution_reason:'synthetic unavailable'})
 try{assert.equal((await deepStatus()).execution_ready,false);globalThis.fetch=async()=>Response.json({configured:true});await assert.rejects(deepStatus(),/状态格式无效/)}finally{globalThis.fetch=original}
})
test('deep create uploads explicit file id and question once; no automatic retry on failure',async()=>{
 const original=globalThis.fetch,requests=[];globalThis.fetch=async(path,init)=>{requests.push({path,init});return Response.json({error:{code:'synthetic_failure',message:'合成失败'}},{status:503})}
 try{await assert.rejects(createAnalysisTask('synthetic-file',' 合成分析 '),/合成失败/);assert.equal(requests.length,1);assert.deepEqual(JSON.parse(requests[0].init.body),{file_id:'synthetic-file',question:'合成分析'})}finally{globalThis.fetch=original}
})
test('deep accepts only explicitly chosen supported files and scoped artifact paths',async()=>{
 await assert.rejects(uploadAnalysisFile(new File(['data'],'synthetic.txt')),/CSV/);assert.equal(safeArtifactUrl('https://external.invalid/report'),null);assert.equal(safeArtifactUrl('/api/deep-analysis/artifacts/report'),'/api/deep-analysis/artifacts/report');assert.equal(imageArtifact({mime:'image/png',url:'/api/deep-analysis/artifacts/plot'}),'/api/deep-analysis/artifacts/plot')
})

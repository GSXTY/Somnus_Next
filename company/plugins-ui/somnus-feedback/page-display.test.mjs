import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
const require=createRequire(new URL('../../../dsh-desktop-next/package.json',import.meta.url))
const entry=fileURLToPath(new URL('../../page_design/frontend/src/feedback/appFeedbackList.ts',import.meta.url))
const built=await require('esbuild').build({stdin:{contents:`export {feedbackCsv,feedbackCsvCell} from ${JSON.stringify(entry)}`,resolveDir:fileURLToPath(new URL('../../../',import.meta.url)),loader:'ts'},bundle:true,write:false,format:'cjs',platform:'node',loader:{'.css':'empty','.png':'dataurl'},external:['@deepseek-ai/dsh-client-ui-primitives'],nodePaths:[fileURLToPath(new URL('../../../dsh-desktop-next/node_modules',import.meta.url))]})
const module={exports:{}};new Function('module','exports','require',built.outputFiles[0].text)(module,module.exports,name=>name==='@deepseek-ai/dsh-client-ui-primitives'?{}:require(name))
const {feedbackCsv,feedbackCsvCell,sortFeedbackPage,APP_FEEDBACK_PAGE_SIZES}=module.exports
const item=(id,extra={})=>({id,source_id:id,source:{userid:'uid',content_preview:'preview',content:'原文，"quoted"\n第二行',create_time:null,update_time:null,attachment_count:0,source_hash:'hash'},analysis:{state:'ready',source_hash:'hash',summary:'current summary',method:'model'},review_version:1,...extra})

test('CSV has BOM, RFC quoting and prevents formulas after leading whitespace/control characters',()=>{
 assert.equal(feedbackCsvCell('a,"b"\nc'),'"a,""b""\nc"')
 for(const value of ['=1+1','+SUM(1)','-1+2','@SUM(1)',' \t=cmd','\r\n@cmd','\u200b=cmd'])assert.equal(feedbackCsvCell(value).replace(/^"/,'').startsWith("'"),true,value)
 assert.equal(feedbackCsvCell('正常文本'),'正常文本');assert.equal(feedbackCsv([item('1')]).charCodeAt(0),0xfeff);assert.match(feedbackCsv([item('1')]),/"原文，""quoted""\n第二行"/)
})
test('CSV never exports stale AI summaries or forbidden/mismatched user device context',()=>{
 const context={schema_version:1,state:'forbidden',source_kind:'business_server_readonly',as_of:1,uid:'uid',account:{state:'forbidden',account_language:null},contacts:{state:'forbidden',can_view:false,email_masked:null,phone_masked:null},devices:{state:'forbidden',complete:false,relation:null,items:[{product_id:'device',product_code:null,product_type:null,model:'SECRET MODEL',firmware:'SECRET FW',bound_at:null}]}}
 const csv=feedbackCsv([item('1',{analysis:{state:'stale',summary:'SECRET STALE',source_hash:'old'},user_context:context})]);assert.doesNotMatch(csv,/SECRET/);assert.doesNotMatch(feedbackCsv([item('mismatch',{user_context:{...context,uid:'another-account',state:'ready',devices:{...context.devices,state:'ready'}}})]),/SECRET/)
 assert.match(feedbackCsv([item('2',{analysis:{state:'ready',source_hash:'hash',summary:'human summary',method:'human_review'}})]),/人工复核,human summary/)
})
test('CSV preserves canonical server order and every row including folded members',()=>{const records=[item('a'),item('b'),item('c')],csv=feedbackCsv(records);assert.ok(csv.indexOf('#a')<csv.indexOf('#b')&&csv.indexOf('#b')<csv.indexOf('#c'));assert.match(csv,/#c/);assert.deepEqual(records.map(r=>r.id),['a','b','c'])})

import {feedbackPageCount,feedbackPageTokens,feedbackJumpPage} from '../../page_design/frontend/src/feedback/feedbackPagination.mjs'
test('fixed 20-row pager bounds and neighbourhood handle empty, large and invalid input',()=>{assert.equal(feedbackPageCount(0),1);assert.equal(feedbackPageCount(125),7);assert.equal(feedbackPageCount(9999999),5001);assert.deepEqual(feedbackPageTokens(5,10),[1,'gap-1',4,5,6,'gap-6',10]);for(const input of ['0','-1','1.2','1e2','8','abc',''])assert.equal(feedbackJumpPage(input,7),null);assert.equal(feedbackJumpPage(' 7 ',7),7)})

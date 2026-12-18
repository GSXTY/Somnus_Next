import test from 'node:test'
import assert from 'node:assert/strict'
import {excelBatchManifest,excelRowsPage} from './feedback-import-host.mjs'
const packet={batch_ref:'fbx_'+'a'.repeat(64),batch_scope:'b'.repeat(64),version:4,status:'prepared',items:Array.from({length:69},(_,i)=>({item_id:'row'+i,status:'draft',source:{sheet:'Sheet1',row:i+2},original_cells:{A:{value:'x'.repeat(10000)}},draft:{description:'x'.repeat(10000),title:'synthetic'},issues:[]}))}
test('69-row prepare/propose manifest never contains source cells or drafts',()=>{
 const out=JSON.stringify(excelBatchManifest(packet));assert.ok(out.length<1000);assert.ok(!out.includes('original_cells'));assert.ok(!out.includes('description'));assert.equal(JSON.parse(out).item_count,69)
})
test('read pages preserve row and field continuation instead of silently cutting text',()=>{
 const first=excelRowsPage(packet,{offset:0,limit:5});assert.ok(JSON.stringify(first).length<4000);assert.ok(first.next_offset>0);assert.equal(first.items[0].fields.description.text.length,80);assert.equal(first.items[0].fields.description.next_offset,80);assert.equal(first.items[0].fields.description.truncated,true)
 const next=excelRowsPage(packet,{offset:0,limit:1,field_offset:80});assert.equal(next.items[0].fields.description.offset,80);assert.equal(next.items[0].fields.description.next_offset,160);assert.ok(!JSON.stringify(next).includes('original_cells'))
 assert.throws(()=>excelRowsPage(packet,{limit:6}));assert.throws(()=>excelRowsPage(packet,{offset:-1}))
})

test('UTF8 page budget is bounded for Chinese fields and oversized rows fail explicitly',()=>{
 const chinese={...packet,items:packet.items.map(item=>({...item,draft:Object.fromEntries(Array.from({length:20},(_,i)=>['field'+i,'汉'.repeat(10000)]))}))}
 const page=excelRowsPage(chinese,{limit:5});assert.ok(Buffer.byteLength(JSON.stringify(page),'utf8')<=4000);assert.ok(page.items[0].omitted_fields.length>0)
 const huge={...packet,items:[{...packet.items[0],issues:Array(1000).fill('long_warning')}]}
 assert.throws(()=>excelRowsPage(huge,{}),/field/)
})

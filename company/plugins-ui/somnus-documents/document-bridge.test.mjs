import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {runInNewContext} from 'node:vm'
const require=createRequire(new URL('../../../dsh-desktop-next/package.json',import.meta.url))
const code=(await require('esbuild').transform(await readFile(new URL('../../page_design/frontend/src/documents/documentLibraryBridge.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs'})).code
function fixture(reply){const calls=[],window={somnusApi:{request:async(path,init)=>{calls.push({path,init});const body=reply(path,init);return{status:body.status||200,body:new TextEncoder().encode(JSON.stringify(body.packet)).buffer}}}},module={exports:{}};runInNewContext(code,{module,exports:module.exports,window,TextDecoder,TextEncoder,Response,File,Blob,Uint8Array,btoa,atob,console});return{window,calls,bridge:module.exports.documentBridge()}}
test('document bridge preserves exact private/shared scope and encoded folder paths',async()=>{const f=fixture(()=>({packet:{folder:'合成 目录',entries:[]}}));await f.bridge.list('shared','合成 目录');assert.match(f.calls[0].path,/^\/api\/assistant\/documents\?scope=shared&folder=/);assert.ok(f.calls[0].path.includes(encodeURIComponent('合成 目录')));await f.bridge.list('private','');assert.match(f.calls[1].path,/scope=private/);assert.equal(f.calls[0].init.method,undefined)})
test('unavailable document service remains an error and never invents files',async()=>{const f=fixture(()=>({status:503,packet:{error:{message:'synthetic unavailable'}}}));await assert.rejects(f.bridge.list('private'),/synthetic unavailable/)})
test('cached HTTP bridge uses the current account adapter after identity replacement',async()=>{const f=fixture(()=>({packet:{folder:'',entries:[{name:'A synthetic',path:'a',kind:'file'}]}}));assert.equal((await f.bridge.list('private')).entries[0].name,'A synthetic');f.window.somnusApi={request:async()=>({status:200,body:new TextEncoder().encode(JSON.stringify({folder:'',entries:[{name:'B synthetic',path:'b',kind:'file'}]})).buffer})};assert.equal((await f.bridge.list('private')).entries[0].name,'B synthetic')})

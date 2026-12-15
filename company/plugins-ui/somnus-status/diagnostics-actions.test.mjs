import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {runInNewContext} from 'node:vm'
const require=createRequire(new URL('../../../dsh-desktop-next/package.json',import.meta.url))
const code=(await require('esbuild').transform(await readFile(new URL('./src/entry.tsx',import.meta.url),'utf8'),{loader:'tsx',format:'cjs'})).code
function fixture(fetch){const links=[],timers=[],module={exports:{}},document={createElement:()=>({click(){links.push(this)},remove(){}}),body:{append(){}}},window={setTimeout(fn){timers.push(fn);return 1}};runInNewContext(code,{module,exports:module.exports,require:()=>({}),document,window,fetch,AbortController,AbortSignal,URL,Response,DOMException,setTimeout,clearTimeout});return{download:module.exports.downloadLogs,links,timers}}
test('diagnostic export rejects HTTP failure without starting a download',async()=>{const f=fixture(async()=>Response.json({error:'fixture'},{status:503}));await assert.rejects(f.download(),/导出未能完成/);assert.equal(f.links.length,0)})
test('diagnostic export initiates one blob download and schedules owned URL cleanup',async()=>{const f=fixture(async()=>new Response(new Uint8Array([80,75])));await f.download();assert.equal(f.links.length,1);assert.equal(f.links[0].download,'somnus-diagnostics.zip');assert.equal(f.timers.length,1);f.timers[0]()})
test('diagnostic export cancellation reaches its underlying request and never downloads late bytes',async()=>{let signal;const f=fixture(async(_p,init)=>{signal=init.signal;return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}))});const parent=new AbortController(),pending=f.download(parent.signal);parent.abort();await assert.rejects(pending,/Aborted/);assert.equal(signal.aborted,true);assert.equal(f.links.length,0)})

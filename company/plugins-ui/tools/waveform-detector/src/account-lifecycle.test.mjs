import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import vm from 'node:vm'
import {createDetectionAccountLifecycle} from './accountLifecycle.mjs'

function target(){
 const listeners=new Map()
 return {__somnusGateState:{phase:'checking',accountKey:''},sessionStorage:{getItem:()=>undefined},addEventListener:(name,fn)=>{const set=listeners.get(name)||new Set();set.add(fn);listeners.set(name,set)},removeEventListener:(name,fn)=>listeners.get(name)?.delete(fn),emit(name){for(const fn of listeners.get(name)||[])fn()},setTimeout,clearTimeout}
}
const ready=(window,key)=>{window.__somnusGateState={phase:'ready',accountKey:key};window.emit('somnus:gate-state')}

test('readiness and account identity cancel old UI work, but same-key renewal preserves it',()=>{
 const window=target(),lifecycle=createDetectionAccountLifecycle(window)
 assert.equal(lifecycle.current(lifecycle.capture()),false)
 ready(window,'account-a');const a=lifecycle.capture()
 assert.equal(lifecycle.current(a),true)
 ready(window,'account-a');assert.equal(lifecycle.current(a),true);assert.equal(a.signal.aborted,false)
 window.__somnusGateState={phase:'checking',accountKey:'account-a'};window.emit('somnus:gate-state')
 assert.equal(a.signal.aborted,true);assert.equal(lifecycle.current(a),false)
 ready(window,'account-b');assert.equal(lifecycle.current(a),false);assert.equal(lifecycle.current(lifecycle.capture()),true)
 lifecycle.dispose()
})

async function detectorFixture({fakeTimers=false}={}){
 const require=createRequire(new URL('../../../../../dsh-desktop-next/package.json',import.meta.url))
 const {build}=require('esbuild')
 const result=await build({entryPoints:[new URL('./detectorRun.ts',import.meta.url).pathname.replace(/^\/(?:([A-Za-z]):)/,'$1:')],bundle:true,write:false,format:'cjs',platform:'node',external:['react'],logLevel:'silent'})
 const window=target();ready(window,'account-a');const requests=[],cleanups=[],timers=new Map();let notify=0,nextTimer=0
 if(fakeTimers){window.setTimeout=(fn,ms)=>{timers.set(++nextTimer,{fn,ms});return nextTimer};window.clearTimeout=id=>timers.delete(id)}
 window.somnusApi={request(path,init){let resolve,reject;const promise=new Promise((done,fail)=>{resolve=done;reject=fail});requests.push({path,init,resolve,reject});return promise}}
 const module={exports:{}}
 vm.runInNewContext(result.outputFiles[0].text,{module,exports:module.exports,window,require:name=>{assert.equal(name,'react');return {useCallback:callback=>callback,useSyncExternalStore(subscribe,snapshot){cleanups.push(subscribe(()=>{notify++}));return snapshot()}}},AbortController,AbortSignal,File,TextDecoder,JSON,URL,Blob,setTimeout,clearTimeout})
 return {api:module.exports,window,requests,notifications:()=>notify,unmount(){for(const cleanup of cleanups.splice(0))cleanup()},fire(ms){for(const [id,timer] of [...timers])if(timer.ms===ms){timers.delete(id);timer.fn()}},timers}
}
const reply=value=>({status:200,body:new TextEncoder().encode(JSON.stringify(value)).buffer})
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve()}

test('late submit response after account switch cannot poll or update the new account',async()=>{
 const f=await detectorFixture(),file=new File(['time,flow\n0,1'],'synthetic.csv')
 const run=f.api.useDetectorRun(file),pending=run.start('light');await flush()
 assert.equal(f.requests.length,1);assert.equal(f.requests[0].path,'/api/expert/runs')
 const before=f.notifications();ready(f.window,'account-b')
 assert.equal(f.requests[0].init.signal.aborted,false) // Accepted submissions may finish; cross-account results are still rejected.
 f.requests[0].resolve(reply({id:'old-run',status:'running'}));await pending
 assert.equal(f.requests.length,1);assert.equal(f.notifications(),before)
 assert.equal(f.api.useDetectorRun(file).runId,undefined)
})

test('a poll in flight is ignored after mutation, without sending Detector cancellation',async()=>{
 const f=await detectorFixture(),file=new File(['time,flow\n0,1'],'synthetic.csv')
 const ref='view_'+'a'.repeat(64)
 f.api.attachWorkspaceTask(file,{report_ref:ref,name:file.name,status:'running',mode:'light'})
 assert.equal(f.requests.length,1)
 f.window.__somnusGateState={phase:'checking',accountKey:'account-a'};f.window.emit('somnus:gate-state')
 f.requests[0].resolve(reply({status:'done'}));await flush()
 assert.equal(f.requests.length,1)
 assert.ok(f.requests.every(request=>request.init?.method!=='DELETE'))
})


test('same-scope reconnection resumes the existing run without another start POST',async()=>{
 const f=await detectorFixture(),file=new File(['time,flow\n0,1'],'synthetic.csv'),ref='view_'+'b'.repeat(64)
 f.api.attachWorkspaceTask(file,{report_ref:ref,name:file.name,status:'running',mode:'light'})
 f.window.__somnusGateState={phase:'checking',accountKey:'account-a',accountScope:'account-a'};f.window.emit('somnus:gate-state')
 assert.equal(f.api.useDetectorRun(file).runId,ref)
 assert.equal(f.api.useDetectorRun(file).paused,true)
 ready(f.window,'account-a')
 assert.equal(f.requests.length,2)
 assert.equal(f.requests[1].path,f.requests[0].path)
 f.requests[0].resolve(reply({status:'done'}));await flush()
 assert.equal(f.requests.length,2) // stale poll cannot launch an analysis request
 f.requests[1].resolve(reply({status:'done'}));await flush()
 assert.equal(f.requests.length,3)
 f.requests[2].resolve(reply({reviewed_events:[],features:[]}));await flush()
 const recovered=f.api.useDetectorRun(file)
 assert.equal(recovered.runId,ref);assert.equal(recovered.running,false);assert.equal(recovered.paused,false)
 assert.ok(f.requests.every(request=>request.path!=='/api/expert/runs'))
})

test('an accepted submit completing during same-account reconnect retains its run id',async()=>{
 const f=await detectorFixture(),file=new File(['time,flow\n0,1'],'synthetic.csv')
 const pending=f.api.useDetectorRun(file).start('light');await flush()
 f.window.__somnusGateState={phase:'checking',accountKey:'account-a',accountScope:'account-a'};f.window.emit('somnus:gate-state')
 ready(f.window,'account-a')
 f.requests[0].resolve(reply({id:'original-run'}));await pending;await flush()
 assert.equal(f.requests.filter(request=>request.path==='/api/expert/runs').length,1)
 assert.equal(f.requests[1].path,'/api/expert/runs/original-run')
 f.requests[1].resolve(reply({status:'done'}));await flush()
 f.requests[2].resolve(reply({reviewed_events:[],features:[]}));await flush()
 assert.equal(f.api.useDetectorRun(file).runId,'original-run')
})


test('new backend lease for the same stable account rebinds an active poll',async()=>{
 const f=await detectorFixture(),file=new File(['time,flow\n0,1'],'synthetic.csv'),ref='view_'+'c'.repeat(64)
 f.window.__somnusGateState={phase:'ready',accountKey:'account-a',accountScope:'account-a'};f.window.emit('somnus:gate-state')
 f.api.attachWorkspaceTask(file,{report_ref:ref,name:file.name,status:'running',mode:'light'})
 f.window.__somnusGateState={phase:'ready',accountKey:'new-instance:account-a',accountScope:'account-a'};f.window.emit('somnus:gate-state')
 assert.equal(f.requests.length,2)
 f.requests[0].resolve(reply({status:'done'}));await flush();assert.equal(f.requests.length,2)
 f.requests[1].resolve(reply({status:'done'}));await flush()
 f.requests[2].resolve(reply({reviewed_events:[],features:[]}));await flush()
 assert.equal(f.api.useDetectorRun(file).runId,ref)
 assert.equal(f.api.useDetectorRun(file).running,false)
})


test('network failure before gate loss still resumes the same run when ready returns',async()=>{
 const f=await detectorFixture(),file=new File(['x'],'synthetic.csv'),ref='view_'+'d'.repeat(64)
 f.api.attachWorkspaceTask(file,{report_ref:ref,name:file.name,status:'running',mode:'light'})
 f.requests[0].reject(new Error('offline'));await flush()
 assert.equal(f.api.useDetectorRun(file).paused,true)
 f.window.__somnusGateState={phase:'checking',accountKey:'account-a',accountScope:'account-a'};f.window.emit('somnus:gate-state');ready(f.window,'account-a')
 assert.equal(f.requests.length,2);assert.equal(f.requests[1].path,f.requests[0].path)
 f.requests[1].resolve(reply({status:'failed'}));await flush()
})

test('unmount aborts only UI reads and remount resumes the original task',async()=>{
 const f=await detectorFixture(),file=new File(['x'],'synthetic.csv'),ref='view_'+'e'.repeat(64)
 f.api.attachWorkspaceTask(file,{report_ref:ref,name:file.name,status:'running',mode:'light'})
 f.api.useDetectorRun(file);f.unmount()
 assert.equal(f.requests[0].init.signal.aborted,true)
 f.requests[0].resolve(reply({status:'done'}));await flush();assert.equal(f.requests.length,1)
 f.api.useDetectorRun(file);assert.equal(f.requests.length,2);assert.equal(f.requests[1].path,f.requests[0].path)
 f.requests[1].resolve(reply({status:'failed'}));await flush()
 assert.ok(f.requests.every(request=>request.init.method!=='DELETE'))
})

test('poll timeout aborts the underlying read and leaves no active timeout timer',async()=>{
 const f=await detectorFixture({fakeTimers:true}),file=new File(['x'],'synthetic.csv'),ref='view_'+'f'.repeat(64)
 f.api.attachWorkspaceTask(file,{report_ref:ref,name:file.name,status:'running',mode:'light'})
 f.fire(30000);await flush()
 assert.equal(f.requests[0].init.signal.aborted,true)
 assert.equal(f.api.useDetectorRun(file).paused,true)
 assert.equal(f.timers.size,0)
 f.requests[0].resolve(reply({status:'done'}));await flush();assert.equal(f.requests.length,1)
})

test('a timed-out submit stays explicitly uncertain after lease refresh without another POST',async()=>{
 const f=await detectorFixture({fakeTimers:true}),file=new File(['x'],'synthetic.csv')
 const pending=f.api.useDetectorRun(file).start('light');await flush()
 f.window.__somnusGateState={phase:'checking',accountKey:'account-a',accountScope:'account-a'};f.window.emit('somnus:gate-state');ready(f.window,'account-a')
 f.fire(30000);await pending;await flush()
 const state=f.api.useDetectorRun(file)
 assert.equal(state.submissionUncertain,true);assert.equal(state.running,false);assert.equal(state.submission.name,'synthetic.csv')
 assert.equal(state.submission.bytes,1);assert.equal(state.submission.mode,'light')
 assert.match(state.status,/未自动重发/)
 await state.start('light');state.resume();await flush()
 assert.equal(f.requests.length,1);assert.equal(f.timers.size,0)
})

test('submit accepted after unmount is retained for remount without background UI polling',async()=>{
 const f=await detectorFixture(),file=new File(['x'],'synthetic.csv')
 const pending=f.api.useDetectorRun(file).start('light');await flush();f.unmount()
 f.requests[0].resolve(reply({id:'retained-run'}));await pending;await flush()
 assert.equal(f.requests.length,1)
 f.api.useDetectorRun(file);assert.equal(f.requests.length,2);assert.equal(f.requests[1].path,'/api/expert/runs/retained-run')
 f.requests[1].resolve(reply({status:'failed'}));await flush()
})


test('unmount immediately clears the read timeout even if the bridge ignores abort',async()=>{
 const f=await detectorFixture({fakeTimers:true}),file=new File(['x'],'synthetic.csv'),ref='view_'+'1'.repeat(64)
 f.api.attachWorkspaceTask(file,{report_ref:ref,name:file.name,status:'running',mode:'light'});f.api.useDetectorRun(file)
 f.unmount();await flush();assert.equal(f.timers.size,0);assert.equal(f.requests.length,1)
})

test('connection change during file reading stays unsubmitted instead of an unusable paused task',async()=>{
 const f=await detectorFixture();let complete
 const file={name:'synthetic.csv',size:1,arrayBuffer:()=>new Promise(resolve=>{complete=resolve})}
 const pending=f.api.useDetectorRun(file).start('light')
 f.window.__somnusGateState={phase:'checking',accountKey:'account-a',accountScope:'account-a'};f.window.emit('somnus:gate-state');ready(f.window,'account-a')
 complete(new ArrayBuffer(1));await pending
 const state=f.api.useDetectorRun(file);assert.equal(state.running,false);assert.equal(state.paused,false);assert.match(state.status,/尚未提交/)
 assert.equal(f.requests.length,0)
})

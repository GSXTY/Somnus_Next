import test from 'node:test'
import assert from 'node:assert/strict'
import {createHealthPresentation} from './src/health-state.mjs'
test('expected startup and login probes are not misreported as a disconnected session',()=>{let time=0;const present=createHealthPresentation({now:()=>time});assert.equal(present('down',{phase:'checking'}).visible,false);time=90000;assert.equal(present('down',{phase:'error'}).visible,false);assert.equal(present('starting',{phase:'login'}).visible,false)})
test('actual ready-session outages are shown after debounce and recovery simply clears the banner',()=>{let time=0;const present=createHealthPresentation({now:()=>time});assert.equal(present('up',{phase:'ready'}).visible,false);assert.equal(present('down',{phase:'ready'}).visible,false);time=2000;assert.equal(present('down',{phase:'ready'}).visible,true);assert.equal(present('up',{phase:'ready'}).visible,false);assert.equal(present('up',{phase:'ready',degraded:true}).visible,true)})

test('diagnostic timeout aborts the underlying request and finishes even when its body never resolves',async()=>{const{readDiagnosticJson}=await import('./src/health-state.mjs');let signal;const result=await readDiagnosticJson('/api/health',async(_path,init)=>{signal=init.signal;return{ok:true,json:()=>new Promise(()=>{})}},undefined,5);assert.equal(result,undefined);assert.equal(signal.aborted,true)})
test('disposal aborts diagnostic reads independently of network completion',async()=>{const{readDiagnosticJson}=await import('./src/health-state.mjs');const controller=new AbortController();let signal;const pending=readDiagnosticJson('/api/health',async(_path,init)=>{signal=init.signal;return new Promise(()=>{})},controller.signal,1000);await new Promise(resolve=>setImmediate(resolve));controller.abort();assert.equal(await pending,undefined);assert.equal(signal.aborted,true)})

test('manual health retry aborts a pending probe and actually starts a new check',async()=>{
 const{createHealthMonitor}=await import('./src/health-state.mjs');const requests=[],results=[];const gate={phase:'ready',accountKey:'A'}
 const monitor=createHealthMonitor({getGate:()=>gate,read:signal=>new Promise(resolve=>requests.push({signal,resolve})),onResult:result=>results.push(result)})
 const first=monitor.check();await new Promise(resolve=>setImmediate(resolve));const second=monitor.check(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,2);assert.equal(requests[0].signal.aborted,true)
 requests[1].resolve('up');await second;requests[0].resolve('down');await first;assert.deepEqual(results,['up']);monitor.dispose()
})
test('old health results are ignored after account change or gate interruption and disposal',async()=>{
 const{createHealthMonitor}=await import('./src/health-state.mjs');let gate={phase:'ready',accountKey:'A'},release;const results=[]
 const monitor=createHealthMonitor({getGate:()=>gate,read:()=>new Promise(resolve=>release=resolve),onResult:value=>results.push(value)})
 let pending=monitor.check();await new Promise(resolve=>setImmediate(resolve));gate={phase:'checking',accountKey:'A'};monitor.invalidate();release('down');await pending;assert.deepEqual(results,[])
 gate={phase:'ready',accountKey:'B'};pending=monitor.check();await new Promise(resolve=>setImmediate(resolve));monitor.dispose();release('up');await pending;assert.deepEqual(results,[])
})
test('a normal repeated poll shares its existing check rather than stacking probes',async()=>{
 const{createHealthMonitor}=await import('./src/health-state.mjs');let count=0,release;const monitor=createHealthMonitor({getGate:()=>({phase:'ready'}),read:()=>{count++;return new Promise(resolve=>release=resolve)},onResult:()=>{}})
 const first=monitor.check(),second=monitor.check();assert.equal(first,second);await new Promise(resolve=>setImmediate(resolve));assert.equal(count,1);release('up');await first;monitor.dispose()
})
test('a healthy probe never shows a tool warning behind a login or error gate',()=>{
 const present=createHealthPresentation();assert.equal(present('up',{phase:'login',degraded:true}).visible,false);assert.equal(present('up',{phase:'error',degraded:true}).visible,false)
})

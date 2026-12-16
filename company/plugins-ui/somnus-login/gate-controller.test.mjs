const INSTANCE='1'.repeat(32), SCOPE='a'.repeat(64), OTHER='b'.repeat(64)
import test from 'node:test'
import assert from 'node:assert/strict'
import {createGateController} from './src/gate-controller.mjs'
const gate=(extra={})=>({authenticated:true,account_scope:SCOPE,instance_id:INSTANCE,generation:1,valid_for_seconds:60,...extra})
const runtime=(extra={})=>({phase:'ready',accountKey:INSTANCE+':1:'+SCOPE,revision:1,...extra})
function fixture(overrides={}){const states=[],ready=[];let time=0;const controller=createGateController({readGate:async()=>gate(),verify:async()=>gate(),readRuntime:async()=>runtime(),onState:state=>states.push(state),onReady:state=>ready.push(state),now:()=>time,...overrides});return{controller,states,ready,advance:value=>{time=value}}}
test('saved account verifies and waits for matching runtime without showing the password form',async()=>{let stage=0,restored=false;const f=fixture({readGate:async()=>restored?gate():({authenticated:false,reason:'verification_required'}),verify:async()=>{restored=true;return gate()},readRuntime:async()=>runtime({phase:stage++?'ready':'connecting'})});await f.controller.tick();assert.equal(f.controller.state().phase,'checking');await f.controller.tick();assert.equal(f.controller.state().phase,'ready');assert.ok(f.states.every(state=>state.phase!=='login'));assert.equal(f.ready.length,1);f.controller.dispose()})
test('an existing verification stays in checking until it completes, without a second verify request',async()=>{let stage=0,verified=0;const f=fixture({readGate:async()=>stage++?gate():({authenticated:false,reason:'login_required',verifying:true}),verify:async()=>{verified++;return gate()}});await f.controller.tick();assert.equal(f.controller.state().phase,'checking');await f.controller.tick();assert.equal(f.controller.state().phase,'ready');assert.equal(verified,0);f.controller.dispose()})
test('same identity renewals and authenticated reconnecting grace do not re-enter or remount business pages',async()=>{const f=fixture({readGate:async()=>gate({valid_for_seconds:20}),verify:async()=>gate({connectivity:'reconnecting',retryable:true,valid_for_seconds:200})});await f.controller.tick();await f.controller.tick();assert.equal(f.ready.length,1);assert.deepEqual(f.states.map(state=>state.phase),['ready']);f.controller.dispose()})
test('short transport failures retain the last verified scope within its server lease',async()=>{let down=false;const f=fixture({readGate:async()=>{if(down)throw Error('network');return gate()}});await f.controller.tick();down=true;await f.controller.tick();assert.equal(f.controller.state().phase,'ready');assert.equal(f.controller.state().reconnecting,true);assert.equal(f.ready.length,1);f.controller.dispose()})
test('startup failures are bounded and explicit retry can recover without a reload',async()=>{let down=true;const f=fixture({readGate:async()=>{if(down)throw Error('unavailable');return gate()}});await f.controller.tick();await f.controller.tick();await f.controller.tick();assert.equal(f.controller.state().phase,'error');assert.ok(f.states.every(state=>state.phase!=='login'));down=false;await f.controller.retry();assert.equal(f.controller.state().phase,'ready');f.controller.dispose()})
test('stale gate results cannot reveal a prior account after explicit account mutation',async()=>{let release;const f=fixture({readGate:()=>new Promise(resolve=>release=resolve)});const pending=f.controller.tick();await new Promise(resolve=>setImmediate(resolve));f.controller.changing();release(gate());await pending;assert.equal(f.controller.state().phase,'checking');assert.equal(f.controller.state().accountChanged,true);assert.equal(f.ready.length,0);f.controller.dispose()})
test('even an unresponsive request releases the polling slot after its bounded timeout',async()=>{const f=fixture({readGate:()=>new Promise(()=>{}),requestTimeoutMs:5});await f.controller.tick();await f.controller.tick();await f.controller.tick();assert.equal(f.controller.state().phase,'error');f.controller.dispose()})
test('runtime identity mismatch never unlocks; runtime errors explicitly retry the Host before readiness',async()=>{let ready=false,retried=0;const f=fixture({readRuntime:async()=>ready?runtime():runtime({phase:'error',accountKey:'wrong'}),retryRuntime:async()=>{retried++;ready=true}});await f.controller.tick();assert.equal(f.controller.state().phase,'error');await f.controller.retry();assert.equal(retried,1);assert.equal(f.controller.state().phase,'ready');f.controller.dispose()})
test('first offline verification never becomes a password error or offline unlock',async()=>{const f=fixture({readGate:async()=>({authenticated:false,reason:'verification_required'}),verify:async()=>({authenticated:false,retryable:true,reason:'connection_failed'})});await f.controller.tick();assert.equal(f.controller.state().phase,'error');assert.equal(f.ready.length,0);f.controller.showLogin();assert.equal(f.controller.state().phase,'login');f.controller.dispose()})


test('request deadlines abort the actual operation signal and free the polling slot',async()=>{const signals=[];const f=fixture({readGate:signal=>{signals.push(signal);return new Promise(()=>{})},requestTimeoutMs:5});await f.controller.tick();await f.controller.tick();assert.equal(signals.length,2);assert.ok(signals.every(signal=>signal.aborted));f.controller.dispose()})
test('runtime retry is bounded, abortable and remains an explicit error on failure',async()=>{let signal;const f=fixture({readRuntime:async()=>runtime({phase:'error'}),retryRuntime:current=>{signal=current;return new Promise(()=>{})},requestTimeoutMs:5});await f.controller.tick();await f.controller.retry();assert.equal(signal.aborted,true);assert.equal(f.controller.state().phase,'error');f.controller.dispose()})
test('an in-flight account mutation cannot reopen the previous verified account',async()=>{const f=fixture();await f.controller.tick();f.controller.changing(true);await f.controller.tick();assert.equal(f.controller.state().phase,'checking');assert.equal(f.ready.length,1);await f.controller.changed();assert.equal(f.controller.state().phase,'ready');f.controller.dispose()})

test('an explicit unauthenticated status cannot fall back to an earlier ready lease after verify fails',async()=>{let expired=false;const f=fixture({readGate:async()=>expired?{authenticated:false,reason:'verification_required'}:gate(),verify:async()=>{throw Error('network failure')}});await f.controller.tick();expired=true;await f.controller.tick();assert.notEqual(f.controller.state().phase,'ready');f.controller.dispose()})
test('a new account status cannot retain the old account surface when its runtime probe fails',async()=>{let changed=false;const f=fixture({readGate:async()=>gate(changed?{account_scope:OTHER,generation:2}:{}),readRuntime:async()=>{if(changed)throw Error('runtime unavailable');return runtime()}});await f.controller.tick();changed=true;await f.controller.tick();assert.notEqual(f.controller.state().phase,'ready');f.controller.dispose()})
test('explicit account settings remain open until the user returns or completes an account action',async()=>{const f=fixture();await f.controller.tick();f.controller.showLogin();await f.controller.tick();assert.equal(f.controller.state().phase,'login');assert.equal(f.controller.state().settings,true);await f.controller.resume();assert.equal(f.controller.state().phase,'ready');f.controller.dispose()})

test('offline account settings remain usable without any background request overriding them',async()=>{let reads=0;const f=fixture({readGate:async()=>{reads++;throw Error('offline')}});f.controller.showLogin();await f.controller.tick();await f.controller.tick();assert.equal(f.controller.state().phase,'login');assert.equal(f.controller.state().settings,true);assert.equal(reads,0);f.controller.dispose()})
test('multiple reconnection rounds recover read-only data once per transition without duplicate readiness',async()=>{let connecting=false,recoveries=0;const f=fixture({readRuntime:async()=>runtime({phase:connecting?'connecting':'ready'}),onRecovery:()=>recoveries++});await f.controller.tick();for(let round=0;round<8;round++){connecting=true;await f.controller.tick();assert.equal(f.controller.state().phase,'checking');connecting=false;await f.controller.tick();await f.controller.tick();assert.equal(f.controller.state().phase,'ready')}assert.equal(recoveries,8);assert.equal(f.ready.length,1);f.controller.dispose()})
test('malformed gate identities produce an explicit locked error rather than an endless startup',async()=>{for(const invalid of [{instance_id:'bad'},{generation:-1},{account_scope:'short'},{generation:Number.MAX_SAFE_INTEGER+1}]){const f=fixture({readGate:async()=>gate(invalid)});await f.controller.tick();assert.equal(f.controller.state().phase,'error');assert.equal(f.ready.length,0);f.controller.dispose()}})

test('a slow Host does not consume the account budget and late readiness can enter login or ready',async()=>{
 for(const signedIn of [false,true]){
  let release,reads=0; const bootReady=new Promise(resolve=>release=resolve)
  const f=fixture({bootReady,readGate:async()=>{reads++;return signedIn?gate():{authenticated:false,reason:'login_required'}},verify:async()=>({authenticated:false,reason:'login_required'})})
  const pending=f.controller.tick();await new Promise(resolve=>setImmediate(resolve));f.advance(180000)
  assert.equal(reads,0);assert.equal(f.controller.state().phase,'checking')
  release();await pending;assert.equal(f.controller.state().phase,signedIn?'ready':'login');f.controller.dispose()
 }
})
test('the budget starts at the first operation rather than controller construction',async()=>{
 const f=fixture({readRuntime:async()=>runtime({phase:'connecting'})});f.advance(180000);await f.controller.tick();assert.equal(f.controller.state().phase,'checking')
 f.advance(240001);await f.controller.tick();assert.equal(f.controller.state().phase,'error');assert.match(f.controller.state().message,/组件准备超时/);f.controller.dispose()
})
test('genuine verification keeps waiting with elapsed progress past the start-up budget',async()=>{
 const f=fixture({readGate:async()=>({authenticated:false,verifying:true})});await f.controller.tick();f.advance(61000);await f.controller.tick();assert.equal(f.controller.state().phase,'checking');assert.match(f.controller.state().message,/正在验证账号/);assert.match(f.controller.state().message,/已等待/);f.controller.dispose()
})
test('verification waiting ends in an actionable error when it never finishes',async()=>{
 const f=fixture({readGate:async()=>({authenticated:false,verifying:true})});await f.controller.tick();f.advance(601000);await f.controller.tick();assert.equal(f.controller.state().phase,'error');assert.match(f.controller.state().message,/账号验证久未完成/);f.controller.dispose()
})
test('disposing while Host is pending prevents late boot completion from making account requests',async()=>{
 let release,reads=0;const f=fixture({bootReady:new Promise(resolve=>release=resolve),readGate:async()=>{reads++;return gate()}});const pending=f.controller.tick();await new Promise(resolve=>setImmediate(resolve));f.controller.dispose();await pending;release();await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,0)
})
test('an expired business session goes straight to sign-in instead of spinning',async()=>{
 const f=fixture({readGate:async()=>({authenticated:false,verifying:true}),readConnection:async()=>({account:{needs_login:true,expires_at:0}})})
 await f.controller.tick()
 assert.equal(f.controller.state().phase,'login');assert.equal(f.controller.state().expired,true);f.controller.dispose()
})
test('a session whose stored expiry has passed also goes to sign-in',async()=>{
 const f=fixture({readGate:async()=>({authenticated:false,verifying:true}),readConnection:async()=>({account:{needs_login:false,expires_at:100}})})
 f.advance(600000);await f.controller.tick()
 assert.equal(f.controller.state().phase,'login');f.controller.dispose()
})
test('an unreadable connection status keeps waiting rather than claiming expiry',async()=>{
 const f=fixture({readGate:async()=>({authenticated:false,verifying:true}),readConnection:async()=>{throw new Error('offline')}})
 await f.controller.tick()
 assert.equal(f.controller.state().phase,'checking');f.controller.dispose()
})

test('slow successful verification starts a fresh original runtime budget, without extending a hung runtime',async()=>{
 let authenticated=false,up=false;const f=fixture({readGate:async()=>authenticated?gate():({authenticated:false,verifying:true}),readRuntime:async()=>runtime({phase:up?'ready':'connecting'})})
 await f.controller.tick();f.advance(61000);authenticated=true;await f.controller.tick();assert.equal(f.controller.state().phase,'checking')
 f.advance(62000);up=true;await f.controller.tick();assert.equal(f.controller.state().phase,'ready');f.controller.dispose()
 const hung=fixture({readGate:async()=>authenticated?gate():({authenticated:false,verifying:true}),readRuntime:async()=>runtime({phase:'connecting'})});authenticated=false;await hung.controller.tick();hung.advance(61000);authenticated=true;await hung.controller.tick();assert.equal(hung.controller.state().phase,'checking');hung.advance(121001);await hung.controller.tick();assert.equal(hung.controller.state().phase,'error');hung.controller.dispose()
})

test('same-account successful renewals do not keep extending a hung runtime preparation',async()=>{
 const f=fixture({readGate:async()=>gate({valid_for_seconds:20}),verify:async()=>gate({valid_for_seconds:20}),readRuntime:async()=>runtime({phase:'connecting'})});await f.controller.tick();f.advance(30000);await f.controller.tick();assert.equal(f.controller.state().phase,'checking');f.advance(60001);await f.controller.tick();assert.equal(f.controller.state().phase,'error');f.controller.dispose()
})

test('first slow Host plus temporary runtime status failure recovers by GET only without a retry click',async()=>{
 let release,reads=0,retries=0;const f=fixture({bootReady:new Promise(resolve=>release=resolve),readRuntime:async()=>++reads===1?{phase:'error',reason:'status-unavailable',retryable:true}:runtime(),retryRuntime:async()=>retries++})
 const pending=f.controller.tick();f.advance(131000);release();await pending;assert.equal(f.controller.state().phase,'checking');assert.equal(f.ready.length,0)
 await f.controller.tick();assert.equal(f.controller.state().phase,'ready');assert.equal(retries,0);assert.equal(reads,2);f.controller.dispose()
})
test('transient status failure stays locked and bounded; manual recheck does not mutate runtime',async()=>{
 let up=false,retries=0;const f=fixture({readRuntime:async()=>up?runtime():{phase:'error',reason:'status-unavailable',retryable:true},retryRuntime:async()=>retries++});await f.controller.tick();assert.equal(f.ready.length,0);f.advance(60001);await f.controller.tick();assert.equal(f.controller.state().phase,'error');up=true;await f.controller.tick();assert.equal(f.controller.state().phase,'error');await f.controller.retry();assert.equal(f.controller.state().phase,'ready');assert.equal(retries,0);f.controller.dispose()
})
test('hard runtime errors cannot impersonate temporary status failures or silently recover',async()=>{
 for(const extra of [{reason:'status-unavailable',retryable:false},{reason:'module-failed',retryable:true},{}]){let reads=0;const f=fixture({readRuntime:async()=>{reads++;return{phase:'error',...extra}}});await f.controller.tick();await f.controller.tick();assert.equal(f.controller.state().phase,'error');assert.equal(reads,1);assert.equal(f.ready.length,0);f.controller.dispose()}
})
test('a retryable reason cannot mask an expired business session',async()=>{
 // The backend reports retryable network_verification_unavailable while the real
 // session is already gone; the window must go straight to sign-in, not spin.
 const f=fixture({readGate:async()=>({authenticated:false,reason:'network_verification_unavailable',retryable:true}),readConnection:async()=>({account:{needs_login:true,expires_at:0}})});
 await f.controller.tick();
 assert.equal(f.controller.state().phase,'login');assert.equal(f.controller.state().expired,true);f.controller.dispose()
})

import test from 'node:test';
import assert from 'node:assert/strict';

test('account caches preserve legacy data, isolate views and clear in-memory CSV on switch',async()=>{
 const previous=globalThis.window;
 const local=new Map([['somnus-waveform-detector:view',JSON.stringify({fileName:'legacy.csv'})]]);
 const state=new Map([['somnus-account-scope','a'.repeat(64)]]),listeners=new Map(),timers=new Map();let next=0;
 globalThis.window={localStorage:{getItem:k=>local.get(k),setItem:(k,v)=>local.set(k,v)},sessionStorage:{getItem:k=>state.get(k)},addEventListener:(k,f)=>listeners.set(k,f),setTimeout:f=>{timers.set(++next,f);return next},clearTimeout:k=>timers.delete(k)};
 try{
  const cache=await import('./cache.ts');
  const {detectionAccount}=await import('./accountLifecycle.mjs');
  const ownerA=detectionAccount.capture();
  assert.equal(cache.readStoredView(),undefined);
  cache.writeSession({file:{name:'a.csv'},dataset:{tracks:[]}});
  cache.writeStoredView({fileName:'a.csv'});for(const f of timers.values())f();timers.clear();
  state.set('somnus-account-scope','b'.repeat(64));
  assert.deepEqual(cache.readSession(),{});assert.equal(cache.readStoredView(),undefined);
  cache.writeSession({file:{name:'b.csv'}});
  cache.writeSession({file:{name:'a.csv'}},ownerA);
  assert.equal(cache.readSession().file.name,'b.csv');
  cache.writeStoredView({fileName:'b.csv'});
  state.delete('somnus-account-scope');listeners.get('somnus:account-changing')();
  assert.equal(timers.size,0);assert.deepEqual(cache.readSession(),{});
  state.set('somnus-account-scope','a'.repeat(64));
  assert.equal(cache.readStoredView().fileName,'a.csv');
  assert.equal(JSON.parse(local.get('somnus-waveform-detector:view')).fileName,'legacy.csv');
  assert.equal(local.has('somnus-waveform-detector:view:'+ 'b'.repeat(64)),false);
 }finally{globalThis.window=previous}
});

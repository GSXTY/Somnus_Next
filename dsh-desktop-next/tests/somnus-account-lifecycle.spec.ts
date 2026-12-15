import { describe, it, expect } from 'vitest'
import { createSomnusAccountLifecycle, type SomnusGate } from '../src/somnus-account-lifecycle.ts'
describe('Somnus account lifecycle', () => {
 it('starts login Host without account, binds after verification, and keeps login alive on logout', async () => {
  let gate: SomnusGate={authenticated:false}; let binds=0; let revokes=0
  const lifecycle=createSomnusAccountLifecycle({readGate:async()=>gate,profile:()=> 'desktop',ready:()=>true,
   bind:async()=>{binds++;return true},revoke:async()=>{revokes++}})
  await lifecycle.tick();expect(binds).toBe(0)
  gate={authenticated:true,account_scope:'a'.repeat(64),instance_id:'b'.repeat(32),generation:1}
  await lifecycle.tick();await lifecycle.tick();expect(binds).toBe(1)
  gate={authenticated:false};await lifecycle.tick();expect(binds).toBe(1);expect(revokes).toBe(2)
  gate={authenticated:true,account_scope:'b'.repeat(64),instance_id:'b'.repeat(32),generation:3};await lifecycle.tick();expect(binds).toBe(2)
 })
 it('revokes a lease if logout races an asynchronous rebind',async()=>{
  let gate:SomnusGate={authenticated:true,account_scope:'a'.repeat(64),instance_id:'b'.repeat(32),generation:1};let revoked=0
  const lifecycle=createSomnusAccountLifecycle({readGate:async()=>gate,profile:()=> 'desktop',ready:()=>true,
   bind:async()=>{gate={authenticated:false};return true},revoke:async()=>{revoked++}})
  await lifecycle.tick();expect(revoked).toBe(2)
 })
})

it('dispose drains an in-flight bind and revokes anything it published before resolving',async()=>{
 let release!:()=>void;let bound=false;let revokes=0
 const waiting=new Promise<void>(resolve=>release=resolve)
 const lifecycle=createSomnusAccountLifecycle({readGate:async()=>({authenticated:true,account_scope:'a'.repeat(64),instance_id:'b'.repeat(32),generation:0}),profile:()=>'',ready:()=>true,bind:async()=>{await waiting;bound=true;return true},revoke:async()=>{bound=false;revokes++}})
 const tick=lifecycle.tick();await new Promise(resolve=>setImmediate(resolve));const stopping=lifecycle.dispose();release();await Promise.all([tick,stopping]);expect(bound).toBe(false);expect(revokes).toBeGreaterThanOrEqual(2);await lifecycle.tick();expect(bound).toBe(false)
})

it('a failed profile rebind cannot leave a revoked previous binding marked current',async()=>{
 let profile='a',allow=true,binds=0
 const lifecycle=createSomnusAccountLifecycle({readGate:async()=>({authenticated:true,account_scope:'a'.repeat(64),instance_id:'b'.repeat(32),generation:0}),profile:()=>profile,ready:()=>true,bind:async()=>{binds++;return allow},revoke:async()=>{}})
 await lifecycle.tick();profile='b';allow=false;await lifecycle.tick();profile='a';allow=true;await lifecycle.tick();expect(binds).toBe(3);await lifecycle.dispose()
})

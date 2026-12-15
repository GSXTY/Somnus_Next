import { describe, expect, it } from 'vitest'
import { createSomnusLoginRenewal, type NativeLoginGate } from '../src/somnus-login-renewal.ts'
const instance='b'.repeat(32)
const verified=(remaining=60,generation=0):NativeLoginGate=>({authenticated:true,instance_id:instance,account_scope:'a'.repeat(64),generation,valid_for_seconds:remaining,reason:'verified'})
describe('native login renewal independent of renderer scheduling',()=>{
 it('renews over multiple lease periods while renderer/Host never run a verification callback',async()=>{
  let now=0,until=60000,calls=0
  const native=createSomnusLoginRenewal({now:()=>now,readStatus:async()=>now<until?verified((until-now)/1000):{authenticated:false,instance_id:instance,generation:1,reason:'verification_required'},verify:async()=>{calls++;until=now+60000;return verified()}})
  for(let i=0;i<20;i++){now=i*10000;expect((await native.read())?.authenticated).toBe(true)}
  expect(calls).toBeGreaterThanOrEqual(4)
 })
 it('coalesces renewals, then returns fresh B status instead of a late A verify response',async()=>{
  let current=verified(10),calls=0,release!:(gate:NativeLoginGate)=>void
  const native=createSomnusLoginRenewal({readStatus:async()=>current,verify:()=>{calls++;return new Promise(resolve=>release=resolve)}})
  const first=native.read(),second=native.read();expect(first).toBe(second)
  await new Promise(resolve=>setImmediate(resolve));current={...verified(60,2),account_scope:'c'.repeat(64)};release(verified(60))
  expect(await first).toEqual(current);expect(calls).toBe(1)
 })
 it('real rejection locks without automatic login loops; explicit mutations are never verified',async()=>{
  let gate=verified(10),calls=0,now=0
  const native=createSomnusLoginRenewal({now:()=>now,readStatus:async()=>gate,verify:async()=>{calls++;gate={authenticated:false,instance_id:instance,generation:1,reason:'session_expired'};return gate}})
  expect((await native.read())?.authenticated).toBe(false)
  for(let i=0;i<5;i++){now+=60000;await native.read()}
  gate={authenticated:false,instance_id:'c'.repeat(32),generation:2,reason:'authentication_changing'};await native.read();expect(calls).toBe(1)
 })
 it('respects remote backoff and never invents valid proof when local status is unavailable',async()=>{
  let now=0,calls=0,available=true
  const native=createSomnusLoginRenewal({now:()=>now,readStatus:async()=>{if(!available)throw Error('offline');return {...verified(10),retryable:true,next_retry_at:15}},verify:async()=>{calls++;throw Error('HTTP401')}})
  await native.read();expect(calls).toBe(0);now=15000;await native.read();expect(calls).toBe(1)
  now=16000;await native.read();expect(calls).toBe(1);available=false;expect(await native.read()).toBeUndefined()
 })
 it('an existing in-flight restore does not consume the native initial-restore opportunity',async()=>{
  let gate:NativeLoginGate={authenticated:false,instance_id:instance,generation:0,reason:'login_required',verifying:true},calls=0
  const native=createSomnusLoginRenewal({readStatus:async()=>gate,verify:async()=>{calls++;gate=verified();return gate}})
  await native.read();gate={...gate,verifying:false};await native.read();expect(calls).toBe(1)
 })
})

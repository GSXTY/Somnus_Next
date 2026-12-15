import test from 'node:test'
import assert from 'node:assert/strict'
import { createLiveRuntime, accountKey } from './runtime-tools.mjs'
import { createGateController } from '../somnus-login/src/gate-controller.mjs'
const gate={authenticated:true,account_scope:'a'.repeat(64),generation:1,instance_id:'b'.repeat(32),valid_for_seconds:60}
const contract={schema:1,accountKey:accountKey(gate),origin:'http://127.0.0.1:19876',lease:{id:'c'.repeat(32),data_servers:[{id:'database',token:'d'.repeat(64)},{id:'text-to-sql',token:'e'.repeat(64)}],detection:{version:1,token:'f'.repeat(64)}}}

test('first real runtime unknown, stale-account contract and late ready complete the same gate without manual retry',async()=>{
 let hostGate,raw,now=0,verify=0,retry=0,ready=0,mounts=0
 const mount=()=>{mounts++;return {ready:Promise.resolve(),dispose:async()=>{}}}
 const runtime=createLiveRuntime({readGate:async()=>hostGate,readContract:async()=>raw,mountMcp:mount,mountDetection:mount})
 const controller=createGateController({readGate:async()=>gate,verify:async()=>{verify++;return gate},readRuntime:async()=>runtime.snapshot(),retryRuntime:async()=>{retry++},now:()=>now,onState:()=>{},onReady:()=>{ready++}})
 try {
  await runtime.tick();assert.equal(runtime.snapshot().phase,'error');assert.equal(runtime.snapshot().retryable,true)
  await controller.tick();assert.equal(controller.state().phase,'checking');assert.equal(mounts,0)
  now=1000;hostGate=gate;raw={...contract,accountKey:accountKey({...gate,account_scope:'c'.repeat(64)})}
  await runtime.tick();await controller.tick();assert.equal(controller.state().phase,'checking');assert.equal(mounts,0,'the previous account contract must never mount')
  now=2000;raw=contract;await runtime.tick();await controller.tick()
  assert.equal(runtime.snapshot().phase,'ready');assert.equal(runtime.snapshot().retryable,false)
  assert.equal(controller.state().phase,'ready');assert.equal(ready,1);assert.equal(mounts,3)
  await controller.tick();assert.equal(ready,1);assert.equal(verify,0);assert.equal(retry,0)
 } finally {controller.dispose();await runtime.dispose()}
})

test('incomplete old-child teardown remains a hard gate failure rather than transient startup recovery',async()=>{
 let hostGate=gate
 const mount=()=>({ready:Promise.resolve(),dispose:async()=>({closeConfirmed:false})})
 const runtime=createLiveRuntime({readGate:async()=>hostGate,readContract:async()=>contract,mountMcp:mount,mountDetection:mount})
 const controller=createGateController({readGate:async()=>gate,verify:async()=>gate,readRuntime:async()=>runtime.snapshot(),onState:()=>{},onReady:()=>assert.fail('unsafe workspace must remain locked')})
 try {
  await runtime.tick();hostGate=undefined;await runtime.tick()
  assert.equal(runtime.snapshot().phase,'error');assert.equal(runtime.snapshot().retryable,false)
  await controller.tick();assert.equal(controller.state().phase,'error')
 } finally {controller.dispose();await runtime.dispose()}
})

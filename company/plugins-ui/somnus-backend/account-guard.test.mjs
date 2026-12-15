import test from 'node:test'
import assert from 'node:assert/strict'
import { createAccountGuard } from './account-guard.mjs'
const verified=(generation=0,account_scope='a')=>({authenticated:true,generation,account_scope:account_scope.repeat(64),instance_id:'c'.repeat(32)})
test('logout cancels active work; same-account re-login cannot continue the old turn',async()=>{
 let gate=verified(); let cancelled=0; const agent={id:'fresh',cancel:()=>cancelled++}
 const guard=createAccountGuard({readGate:async()=>gate,agents:()=>({list:()=>[agent]}),ownerFile:'unused',persist:false})
 guard.created({agent,source:'startup'}); let steps=0
 await guard.admit({agent,turn:1},async()=>++steps);assert.equal(cancelled,0)
 guard.changing(); assert.ok(cancelled>0)
 gate={authenticated:false}; await assert.rejects(guard.admit({agent,turn:1},async()=>++steps))
 guard.changed();gate=verified(2); await assert.rejects(guard.admit({agent,turn:1},async()=>++steps))
 await guard.admit({agent,turn:2},async()=>++steps); assert.equal(steps,2)
 gate=verified(3,'b'); await assert.rejects(guard.admit({agent,turn:3},async()=>++steps));assert.equal(steps,2)
})
test('unowned historical sessions are retained but cannot execute under a new identity',async()=>{
 const agent={id:'historical',cancel(){}};const guard=createAccountGuard({readGate:async()=>verified(),agents:()=>({list:()=>[]}),ownerFile:'unused',persist:false})
 guard.created({agent,source:'resume'});await assert.rejects(guard.admit({agent,turn:1},async()=>assert.fail('must not run')))
})
test('account mutation rejects a status read that started before the mutation',async()=>{
 let resolve;const agent={id:'fresh',cancel(){}};const guard=createAccountGuard({readGate:()=>new Promise(r=>resolve=r),agents:()=>({list:()=>[agent]}),ownerFile:'unused',persist:false})
 guard.created({agent,source:'startup'}); const pending=guard.admit({agent,turn:1},async()=>assert.fail('stale admission'))
 guard.changing();resolve(verified());await assert.rejects(pending)
})

test('slow poll and admission share one fresh read rather than cancelling a valid new turn',async()=>{let resolve,reads=0;const agent={id:'fresh',cancel(){assert.fail('valid turn cancelled')}};const guard=createAccountGuard({readGate:()=>{reads++;return new Promise(r=>resolve=r)},agents:()=>({list:()=>[agent]}),ownerFile:'unused',persist:false});guard.created({agent,source:'startup'});const poll=guard.inspect();const admitted=guard.admit({agent,turn:1},async()=>true);const more=guard.inspect();assert.equal(reads,1);resolve(verified());await Promise.all([poll,more]);assert.equal(await admitted,true)})
test('mutation replaces an old shared read and its late failure cannot override the new identity',async()=>{const pending=[];const agent={id:'fresh',cancel(){}};const guard=createAccountGuard({readGate:()=>new Promise((resolve,reject)=>pending.push({resolve,reject})),agents:()=>({list:()=>[agent]}),ownerFile:'unused',persist:false});guard.created({agent,source:'startup'});const old=guard.inspect();guard.changing();guard.changed();const fresh=guard.inspect();pending[1].resolve(verified(1));await fresh;pending[0].reject(new Error('old backend'));await old;const admitted=guard.admit({agent,turn:1},async()=>true);pending[2].resolve(verified(1));assert.equal(await admitted,true)})

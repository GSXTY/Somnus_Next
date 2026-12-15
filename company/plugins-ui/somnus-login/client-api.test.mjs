import test from 'node:test'
import assert from 'node:assert/strict'
import { apiPath, installClientApi, gateKey, accountChangingEvent, accountChangedEvent } from './src/client-api.mjs'
test('same-origin binary bridge preserves bytes and does not export backend credentials', async () => {
  const events = []; const calls = []; const bytes = Uint8Array.from([0, 255, 128, 1])
  const target = { location: { href: 'dsh-app://app/' }, Event,
    dispatchEvent: e => events.push(e.type),
    fetch: async (path, init) => { calls.push([path,init]); return new Response(bytes, {status:201}) } }
  const original = target.fetch; const remove = installClientApi(target)
  assert.equal(await target.somnusApi.origin(), 'dsh-app://app')
  const result = await target.somnusApi.request('/api/expert/runs', {method:'POST', body:bytes})
  assert.equal(result.status,201); assert.deepEqual(new Uint8Array(result.body),bytes)
  assert.deepEqual(calls[0][1].body,bytes); assert.equal(Object.keys(target.somnusApi).join(','),'origin,request')
  await target.fetch('/api/assistant/business-server/account/logout', {method:'POST'})
  assert.deepEqual(events,[accountChangingEvent,accountChangedEvent]); assert.equal(target.__somnusAccountMutations,0); remove(); assert.equal(target.fetch,original); assert.equal(target.somnusApi,undefined)
})
test('bridge rejects foreign and normalized traversal routes; gate identity notices same-user relogin', () => {
  for (const bad of ['https://evil/api/sql','//evil/api/sql','/api/sql/../assistant','/api/sql/../../secret','/api/sql\\evil','/api/sql#x','/api/sqlevil']) assert.throws(()=>apiPath(bad),bad)
  assert.equal(apiPath('/api/expert/runs/r/report?name=events.csv'),'/api/expert/runs/r/report?name=events.csv')
  const gate={authenticated:true,account_scope:'a'.repeat(64),generation:1,instance_id:'1'.repeat(32)}
  assert.notEqual(gateKey(gate),gateKey({...gate,generation:3})); assert.equal(gateKey({...gate,authenticated:false}),'')
})

test('opaque origins with another authority never trigger local account mutation events',async()=>{const events=[];const target={location:{href:'dsh-app://app/'},Event,dispatchEvent:event=>events.push(event.type),fetch:async()=>Response.json({})};const off=installClientApi(target);await target.fetch('dsh-app://foreign/api/desktop-login/logout',{method:'POST'});assert.deepEqual(events,[]);off()})
test('disposing an enclosed client layer stops its events and later cleanup does not restore an inactive bridge',async()=>{const events=[];const original=async()=>Response.json({});const target={location:{href:'dsh-app://app/'},Event,dispatchEvent:event=>events.push(event.type),fetch:original};const offA=installClientApi(target),offB=installClientApi(target);offA();await target.fetch('/api/desktop-login/logout',{method:'POST'});assert.deepEqual(events,[accountChangingEvent,accountChangedEvent]);offB();assert.equal(target.fetch,original);assert.equal(target.somnusApi,undefined)})
test('bridge requests pass through the current monitor and preserve content headers',async()=>{const target={location:{href:'dsh-app://app/'},Event,dispatchEvent(){},fetch:async()=>Response.json({error:'denied'},{status:403})};const off=installClientApi(target),original=target.fetch;let monitored=0;target.fetch=async(...args)=>{monitored++;return original(...args)};const response=await target.somnusApi.request('/api/sql/query');assert.equal(monitored,1);assert.equal(response.headers['content-type'],'application/json');off()})

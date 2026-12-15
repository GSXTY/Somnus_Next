import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire}from'node:module'
import{pathToFileURL}from'node:url'
import{mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync}from'node:fs'
import{join}from'node:path'
import{tmpdir}from'node:os'
import{createDeletionService}from'./core.mjs'
const require=createRequire(new URL('../../../dsh-desktop-next/package.json',import.meta.url))
const {Context}=await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href)
const {WorkspaceRegistry}=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-workspace')).href)
test('actual WorkspaceRegistry archive/unarchive and awaited Cordis event roll back a failed delete without serial deadlock',async()=>{
 const home=mkdtempSync(join(tmpdir(),'somnus-delete-rollback-')),id='session-rollback',directory=join(home,'sessions','workspace',id),log=join(directory,'session.v4.jsonl');mkdirSync(directory,{recursive:true});writeFileSync(log,'preserved history')
 const ctx=new Context();const registry=Object.create(WorkspaceRegistry.prototype)
 Object.defineProperty(registry,'ctx',{value:ctx})
 registry.state={initialized:true,workspaceIds:[],archivedSessionIds:[],pinnedSessionIds:[]}
 registry.global={set:async()=>{}}
 registry.operationTail=Promise.resolve();registry.recoverPendingMutation=async()=>{};registry.sessionKnown=async candidate=>candidate===id
 let fail=true
 const api={readGate:async()=>({authenticated:true,account_scope:'fixture',instance_id:'i',generation:1}),ownerFor:()=>undefined,archive:id=>registry.archiveSession(id,{stopActivity:true}),restore:id=>registry.unarchiveSession(id),stop:id=>ctx.parallel('workspace/session-stop',{sessionId:id}),waitIdle:async()=>{},activity:async()=>[],flush:async()=>{if(fail)throw new Error('fixture durability failure')},isArchived:id=>registry.archivedSessionIds.includes(id),isLoaded:()=>true,stat:async()=>({header:{id},location:{kind:'jsonl',path:log}})}
 const service=createDeletionService({home,api});ctx.on('workspace/session-unarchiving',({sessionId})=>service.cancel(sessionId))
 let timer
 try{
  writeFileSync(join(home,'somnus-session-delete-queue.json.pending'),'unrelated interrupted temporary file')
  await assert.rejects(Promise.race([service.request({sessionId:id,confirmed:true,allowLegacy:true}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('rollback deadlock')),500)})]),/fixture durability failure/)
  assert.equal(registry.archivedSessionIds.includes(id),false);assert.equal(service.isDeleted(id),false);assert.equal(readFileSync(log,'utf8'),'preserved history')
  fail=false;assert.equal((await service.request({sessionId:id,confirmed:true,allowLegacy:true})).deleted,true)
  await assert.rejects(registry.unarchiveSession(id),error=>error instanceof AggregateError&&error.errors.some(item=>item.code==='session_deleted'))
  assert.equal(existsSync(join(home,'somnus-session-delete-queue.json.pending')),true)
 }finally{clearTimeout(timer);await ctx.fiber.dispose();rmSync(home,{recursive:true,force:true})}
})

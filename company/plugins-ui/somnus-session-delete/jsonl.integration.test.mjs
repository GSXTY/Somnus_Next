import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire}from'node:module'
import {pathToFileURL}from'node:url'
import {mkdtempSync,mkdirSync,existsSync,rmSync,writeFileSync}from'node:fs'
import{join,resolve}from'node:path'
import{tmpdir}from'node:os'
import{createDeletionService}from'./core.mjs'
const require=createRequire(resolve('dsh-desktop-next/package.json'))
const {Context}=await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href)
const persistencePlugin=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session-persistence-jsonl')).href)
test('actual JSONL writer excludes cleanup; after release, held delete lease closes without recreating files',async()=>{
 const home=mkdtempSync(join(tmpdir(),'somnus-delete-jsonl-'));const ctx=new Context();const root=join(home,'sessions');const archived=new Set();const id='session-fixture-real'
 try{
  await ctx.plugin(persistencePlugin,{root}).await()
  const storage=ctx.sessionPersistence
  const writer=await storage.create({id,version:4,createdAt:Date.now(),isSeeded:false,delegationDepth:0,cwd:home})
  await writer.flush();const snapshot=await storage.stat(id);const directory=resolve(snapshot.location.path,'..')
  const api={readGate:async()=>({authenticated:true,account_scope:'fixture',instance_id:'i',generation:1}),ownerFor:()=>undefined,archive:async()=>archived.add(id),stop:async()=>{},waitIdle:async()=>{},activity:async()=>[],flush:async()=>writer.flush(),isArchived:()=>archived.has(id),isLoaded:()=>false,stat:id=>storage.stat(id),openWrite:id=>storage.open(id,'write')}
  const queued=await createDeletionService({home,api}).request({sessionId:id,confirmed:true,allowLegacy:true});assert.equal(queued.deleted,true)
  assert.equal((await createDeletionService({home,api}).purge({startupOnly:true})).deleted,0);assert.equal(existsSync(directory),true)
  await writer.close()
  mkdirSync(join(home,'attachments','v1'),{recursive:true});writeFileSync(join(home,'attachments','v1','shared-fixture'),'shared')
  const result=await createDeletionService({home,api}).purge({startupOnly:true})
  assert.equal(result.deleted,1);assert.equal(existsSync(directory),false);assert.equal(await storage.stat(id),undefined)
  assert.equal(existsSync(join(home,'attachments','v1','shared-fixture')),true)
 }finally{await ctx.fiber.dispose();rmSync(home,{recursive:true,force:true})}
})

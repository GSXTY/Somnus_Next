import test from 'node:test'
import assert from 'node:assert/strict'
import {runDevelopmentBuild,assertDevelopmentStopped} from './dev-build.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
const base={projectRoot:'D:/fixture/myapp',storageRoot:'D:/fixture/build',home:'D:/fixture/home'}
test('daily build checks running instance, ensures backend, then preserves the complete fast pipeline',()=>{const order=[];const result=runDevelopmentBuild({...base,checkRunning(){order.push('check')},ensure(){order.push('freeze');return{executable:'verified-backend.exe'}},run(command,args,options){order.push('pipeline');assert.match(args.join(' '),/corepack yarn fast:prepare:next|yarn fast:prepare:next/);assert.equal(options.env.SOMNUS_BACKEND_EXECUTABLE,'verified-backend.exe');return{status:0}}});assert.deepEqual(order,['check','freeze','pipeline']);assert.equal(result.executable,'verified-backend.exe')})
test('active instance or freeze failure never builds or starts old resources',()=>{let starts=0;assert.throws(()=>runDevelopmentBuild({...base,checkRunning(){throw new Error('still running')},ensure(){assert.fail('must not freeze')},run(){starts++;return{status:0}}}),/still running/);assert.throws(()=>runDevelopmentBuild({...base,checkRunning(){},ensure(){throw new Error('freeze failed')},run(){starts++;return{status:0}}}),/freeze failed/);assert.equal(starts,0)})
test('UI build pipeline failure propagates and has no fallback start',()=>{let calls=0;assert.throws(()=>runDevelopmentBuild({...base,checkRunning(){},ensure(){return{executable:'verified'}},run(){calls++;return{status:1}}}),/build or start failed/);assert.equal(calls,1)})


test('SourceBackend builds the same UI/runtime pipeline without freezing or leaking a stale executable',()=>{
 const previous=process.env.SOMNUS_BACKEND_EXECUTABLE;process.env.SOMNUS_BACKEND_EXECUTABLE='stale.exe'
 try{let calls=0;const value=runDevelopmentBuild({...base,sourceBackend:true,checkRunning(){},ensure(){assert.fail('source mode must not freeze')},run(command,args,options){calls++;assert.match(args.join(' '),/fast:prepare:next/);assert.equal(options.env.SOMNUS_BACKEND_EXECUTABLE,undefined);return{status:0}}});assert.equal(calls,1);assert.equal(value.sourceBackend,true)}
 finally{if(previous===undefined)delete process.env.SOMNUS_BACKEND_EXECUTABLE;else process.env.SOMNUS_BACKEND_EXECUTABLE=previous}
})


test('Windows refuses an active or uninspectable backend even before its ready record exists',{skip:process.platform!=='win32'},()=>{
 const home=mkdtempSync(join(tmpdir(),'somnus-preflight-missing-ready-'))
 try{let checks=0;const run=(command,args,options)=>{checks++;assert.equal(command,'powershell.exe');assert.ok(args.at(-1).includes('Get-Process -Name SomnusBackend'));assert.equal(options.timeout,5000);return{status:0,stdout:'running'}}
 assert.throws(()=>assertDevelopmentStopped({home,expectedExecutable:'D:/fixture/SomnusBackend.exe',run}),/still running/);assert.equal(checks,1)
 assert.throws(()=>assertDevelopmentStopped({home,expectedExecutable:'D:/fixture/SomnusBackend.exe',run:()=>({status:1,stdout:''})}),/Cannot confirm/)
 }finally{rmSync(home,{recursive:true,force:true})}
})

test('Windows permits a missing ready record only after confirming no owned backend',{skip:process.platform!=='win32'},()=>{
 const home=mkdtempSync(join(tmpdir(),'somnus-preflight-stopped-'))
 try{let calls=0;assertDevelopmentStopped({home,expectedExecutable:'D:/fixture/SomnusBackend.exe',run:()=>{calls++;return{status:0,stdout:''}}});assert.equal(calls,1)}
 finally{rmSync(home,{recursive:true,force:true})}
})

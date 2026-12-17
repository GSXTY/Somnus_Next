/** Native deadline regression against real isolated renderer event loops. */
import assert from 'node:assert/strict'
import { app, BrowserWindow } from 'electron'
import { NextRendererRecovery } from '../src/renderer-recovery.ts'
import { startupSurfaceBootstrap } from '../../company/startup-surface.mjs'
const windows=[]
const recoveries=[]
async function run(){
 let timer=setTimeout(()=>app.exit(1),45000)
 try {
  await app.whenReady()
  async function target(blocked){
   const window=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});windows.push(window)
   await window.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<!doctype html><body></body>'))
   await window.webContents.executeJavaScript(`(${startupSurfaceBootstrap.toString()})(globalThis).setBoot({phase:'activating-client'});true`)
   const records=[];let reloads=0,healthy=0
   const recovery=new NextRendererRecovery({available:()=>!window.isDestroyed(),reload:async()=>{reloads++},exhausted:()=>{},healthy:()=>healthy++,record:(event)=>records.push(event),probeStartup:async()=>window.webContents.executeJavaScript('globalThis.__SOMNUS_STARTUP_SURFACE__?.version===1')})
   recoveries.push(recovery);recovery.navigating('open');recovery.loaded();recovery.setStartupPhase('activating-client')
   if(blocked)void window.webContents.executeJavaScript('(()=>{const end=Date.now()+35000;while(Date.now()<end){};return true})()')
   else void window.webContents.executeJavaScript("new Promise(resolve=>setTimeout(()=>{globalThis.__SOMNUS_STARTUP_SURFACE__.setBoot({phase:'ready'});resolve(true)},35000))").then(()=>recovery.report('healthy'))
   return {records,get reloads(){return reloads},get healthy(){return healthy}}
  }
  const slow=await target(false),blocked=await target(true)
  await new Promise(resolve=>setTimeout(resolve,36500))
  assert.equal(slow.reloads,0);assert.equal(slow.healthy,1);assert.ok(slow.records.includes('renderer.startup.responsive-wait'))
  assert.equal(blocked.reloads,1);assert.equal(blocked.healthy,0)
  console.log(JSON.stringify({responsiveSlowClient:{reloads:slow.reloads,healthy:slow.healthy},blockedRenderer:{reloads:blocked.reloads,healthy:blocked.healthy}}))
  clearTimeout(timer);for(const recovery of recoveries)recovery.stop();for(const window of windows)window.destroy();app.exit(0)
 }catch(error){console.error(error);clearTimeout(timer);for(const recovery of recoveries)recovery.stop();for(const window of windows)window.destroy();app.exit(1)}
}
void run()

import test from 'node:test'
import assert from 'node:assert/strict'
import { startupSurfaceBootstrap } from '../../startup-surface.mjs'
function fixture() {
  const nodes = [], timers = new Map(); let nextTimer = 0, reloads = 0
  const node = tag => { const e = {tag, dataset:{},children:[],inert:false,attributes:{},append(...xs){for(const x of xs){this.children.push(x);x.parent=this}},setAttribute(k,v){this.attributes[k]=v},replaceChildren(...xs){this.children=xs},addEventListener(k,fn){this[k]=fn},remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this)}}; nodes.push(e);return e }
  const workspace=node('main');workspace.id='root'
  const doc={head:node('head'),body:node('body'),documentElement:node('html'),createElement:node,getElementById:id=>nodes.find(e=>e.id===id)}
  const failures=[]
  const win={document:doc,location:{reload(){reloads++}},console,setTimeout(fn,ms){const id=++nextTimer;timers.set(id,{fn,ms});return id},clearTimeout(id){timers.delete(id)},dshDesktopBoot:{failed:async(...args)=>failures.push(args)}}
  return {win,workspace,timers,failures,reloads:()=>reloads,surface:startupSurfaceBootstrap(win)}
}
test('boot and gate share one node; both readiness signals are required',()=>{
  const f=fixture(),s=f.surface,spinner=s.spinner;s.setBoot({phase:'activating-client'});const token=s.claimGate();s.setGate(token,{phase:'ready'});assert.equal(s.root.dataset.visible,'true');s.setBoot({phase:'ready'});assert.equal(s.root.dataset.visible,'false');assert.equal(f.workspace.inert,false);assert.equal(s.spinner,spinner);assert.equal(startupSurfaceBootstrap(f.win),s)
})
test('compatibility without gate can finish, but released non-ready ownership stays locked',()=>{
  const f=fixture(),s=f.surface;s.setBoot({phase:'ready'});assert.equal(s.root.dataset.visible,'false');const old=s.claimGate();s.releaseGate(old);assert.equal(s.root.dataset.visible,'true');assert.equal(f.workspace.inert,true);const current=s.claimGate();s.setGate(old,{phase:'ready'});s.releaseGate(old);assert.equal(s.root.dataset.visible,'true');s.setGate(current,{phase:'ready'});assert.equal(s.root.dataset.visible,'false')
})
test('boot error wins over gate readiness and late completion; retry is explicit',()=>{
  const f=fixture(),s=f.surface,t=s.claimGate();s.setBoot({phase:'error',message:'exact failure',retry:()=>f.win.location.reload()});s.setGate(t,{phase:'ready'});s.setBoot({phase:'ready'});assert.equal(s.root.dataset.phase,'error');assert.equal(s.root.dataset.visible,'true');assert.equal(f.reloads(),0);s.root.children[0].children[3].children[0].click();assert.equal(f.reloads(),1)
})
test('boot watchdog reports handled failure, while completed boot cannot time out during gate work',()=>{
  const f=fixture(),s=f.surface;s.setBoot({phase:'activating-client'});assert.equal([...f.timers.values()][0].ms,25000);[...f.timers.values()][0].fn();assert.equal(s.root.dataset.phase,'error');assert.deepEqual(f.failures[0][1],{handled:true,reason:'activation-timeout'});assert.equal(f.timers.size,0)
  const g=fixture();g.surface.setBoot({phase:'activating-client'});g.surface.claimGate();g.surface.setBoot({phase:'ready'});assert.equal(g.timers.size,0);assert.equal(g.surface.root.dataset.visible,'true')
})
test('dispose restores original inert state, clears watchdog and removes owned surface',()=>{
  const f=fixture();f.surface.setBoot({phase:'activating-client'});f.surface.dispose();f.surface.dispose();assert.equal(f.workspace.inert,false);assert.equal(f.timers.size,0);assert.equal(f.win.__SOMNUS_STARTUP_SURFACE__,undefined);assert.equal(f.win.document.documentElement.dataset.somnusStartupSurface,undefined)
})

test('waiting for Host never consumes the client activation deadline; a late normal readiness still succeeds',()=>{const f=fixture(),s=f.surface;s.setBoot({phase:'waiting-host',message:'waiting Host'});assert.equal([...f.timers.values()].filter(t=>t.ms===25000).length,0);const notice=[...f.timers].find(([,t])=>t.ms===60000);f.timers.delete(notice[0]);notice[1].fn();assert.equal(s.root.dataset.phase,'waiting-host');assert.equal(f.failures.length,0);s.setBoot({phase:'activating-client'});assert.equal([...f.timers.values()][0].ms,25000);const token=s.claimGate();s.setGate(token,{phase:'ready'});s.setBoot({phase:'ready'});assert.equal(s.root.dataset.visible,'false');assert.equal(f.timers.size,0);assert.equal(f.reloads(),0)})

test('native phase notices are monotonic and duplicate activation does not reset a deadline',()=>{const f=fixture(),seen=[];f.win.dshDesktopBoot.phase=phase=>{seen.push(phase);return Promise.resolve({accepted:true})};f.surface.setBoot({phase:'waiting-host'});f.surface.setBoot({phase:'activating-client'});const timer=[...f.timers.keys()][0];f.surface.setBoot({phase:'activating-client'});f.surface.setBoot({phase:'waiting-host'});assert.deepEqual(seen,['waiting-host','activating-client']);assert.equal([...f.timers.keys()][0],timer);assert.equal(f.surface.root.dataset.phase,'activating-client')})

test('only activation deadline failure recovers on real boot completion, still requiring current gate readiness',()=>{const f=fixture(),s=f.surface;s.setBoot({phase:'activating-client'});const old=s.claimGate();[...f.timers.values()][0].fn();s.releaseGate(old);const current=s.claimGate();s.setBoot({phase:'ready'});s.setGate(old,{phase:'ready'});assert.equal(s.root.dataset.visible,'true');s.setGate(current,{phase:'ready'});assert.equal(s.root.dataset.visible,'false');assert.equal(f.reloads(),0)});
test('real boot error following activation timeout stays sticky',()=>{const f=fixture(),s=f.surface;s.setBoot({phase:'activating-client'});[...f.timers.values()][0].fn();s.setBoot({phase:'error',message:'actual module failed'});s.setBoot({phase:'ready'});assert.equal(s.root.dataset.phase,'error');});

test('native snapshot is detached read-only boot status without account identity',()=>{const f=fixture(),s=f.surface;assert.deepEqual(s.snapshot(),{bootPhase:'waiting-host',activationTimeout:false});s.setBoot({phase:'activating-client'});[...f.timers.values()][0].fn();const snapshot=s.snapshot();assert.deepEqual(snapshot,{bootPhase:'error',activationTimeout:true});snapshot.bootPhase='ready';assert.equal(s.snapshot().bootPhase,'error');s.setBoot({phase:'error',message:'hard'});assert.deepEqual(s.snapshot(),{bootPhase:'error',activationTimeout:false});s.setBoot({phase:'ready'});assert.equal(s.snapshot().bootPhase,'error');});

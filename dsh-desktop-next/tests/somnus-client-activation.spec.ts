import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { describe, it, expect, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { Loader } from '@deepseek-ai/cordis-plugin-loader'
import { ClientModuleSystem } from '@deepseek-ai/dsh-client-modules/src/client/system.ts'
import { parseBootManifest } from '@deepseek-ai/dsh-client-modules/src/client/manifest.ts'
import { parse } from 'yaml'
const require = createRequire(import.meta.url)
const notification = '@deepseek-ai/dsh-client-ui-account-notifications'
const manager = '@deepseek-ai/dsh-client-ui-plugin-manager'
function packageFile(id: string, file: string) { return new URL(`../node_modules/${id}/${file}`, import.meta.url) }
function face(id: string) {
  let result: any
  runInNewContext(readFileSync(packageFile(id,'lib/client.js'),'utf8'), {
    window: { __ModuleLoader__: { load(registration: any) { result=registration } } },
  })
  return result
}
const modules = [face(notification),face(manager)]
const staticModules: any[] = [
  ...['react','react/jsx-runtime','react-dom','@deepseek-ai/dsh-client-store'].map(id=>({id,factory:()=>require(id)})),
  {id:'@deepseek-ai/dsh-client-ui-primitives/client',factory:()=>({})},
  {id:'@deepseek-ai/dsh-client-ui-slots/client',factory:()=>({resolveSlotLabel:()=>'',createNavigationStore:()=>({create:()=>({actions:{setView(){},setTab(){}}})})})},
  ...modules,
]
function setup(includeNotification: boolean) {
  const ids=includeNotification?[manager,notification]:[manager]
  const manifest=parseBootManifest({rev:'fixture',entries:ids.map(id=>({id,url:`/modules/${id}?rev=1`,rev:'1'})),batches:ids.map(id=>({phase:'application',url:`/modules/${id}?rev=1`,rev:'1',entries:[id]}))})
  const target:any={mode:'queue',pendingQueue:[],load(){},create(){}}
  const system=new ClientModuleSystem({manifest,registrationTarget:target,bootstrapModule:{id:'fixture-modules',exports:{}},staticModules})
  const ctx=new Context();const loader=new Loader(ctx);loader.internal=system as any
  const registered:any[]=[]
  const run=(setup:any)=>{const result=setup();if(result&&typeof result.next==='function')for(const ignored of result){};return()=>{}}
  const slots={inject(_key:string,setup:any){return run(setup)},register(options:any,component:any){registered.push({options,component});return()=>{}},entries(){return[]},getVersion(){return 0},subscribe(){return()=>{}}}
  const locale={register(){return()=>{}},bind:()=>()=>'',resolveText:()=>'',getSnapshot:()=>({active:'zh',revision:0}),subscribe:()=>()=>{}}
  const remote={pluginManager:{listBundles:async()=>({ok:true,value:[{name:'@local/somnus-tools',rows:[],enabled:true,installed:true}]}),listPlugins:async()=>({ok:true,value:[]})},pluginInventory:{list:async()=>({ok:true,value:{managementAvailable:true}})},pluginRegistryProbe:{},$on:()=>()=>{}}
  for(const [name,value] of Object.entries({slots,locale,remote,configForms:{describe:()=>({getSnapshot:()=>[],subscribe:()=>()=>{}}),get:()=>undefined},layout:{panelInfo:{getSnapshot:()=>({activePanelId:'plugins'}),subscribe:()=>()=>{}},selectPanel(){}},remoteAccess:{whenAccess(_name:string,setup:any){return run(setup)}},modules:system}))ctx.reflect.provide(name,value)
  for(const name of ['remote.pluginManager','remote.pluginInventory','remote.pluginRegistryProbe'])ctx.reflect.provide(name,{})
  return {ctx,loader,system,manifest,registered}
}
describe('Somnus client account composition',()=>{
 it('reproduces pending upstream notifications and clears it without enabling platform login',async()=>{
  const before=setup(true)
  try {
   await before.system.entries.start(before.loader,before.manifest)
   await before.system.entries.retry()
   expect(before.system.entries.state.getSnapshot().failures.some(row=>row.id===notification&&row.message.includes('waiting for activation'))).toBe(true)
  } finally { await before.ctx.fiber.dispose() }
  const patch=parse(readFileSync(new URL('../cordis.patch.yml',import.meta.url),'utf8'))
  expect(patch.find((row:any)=>row.id==='ui-settings-account')?.disabled).toBe(true)
  expect(patch.find((row:any)=>row.id==='ui-account-notifications')?.disabled).toBe(true)
  const after=setup(false)
  try {
   await after.system.entries.start(after.loader,after.manifest)
   await after.system.entries.retry()
   expect(after.system.entries.state.getSnapshot().failures).toEqual([])
   const panel=after.registered.find(row=>row.options.name==='main'&&row.options.key==='plugins')
   expect(panel).toBeDefined()
   const face=panel.options.inject()
   face.ensure()
   await vi.waitFor(()=>expect(face.hooks.pluginManager.getSnapshot().status).toBe('ready'))
   expect(face.hooks.pluginManager.getSnapshot().packages[0].name).toBe('@local/somnus-tools')
  } finally { await after.ctx.fiber.dispose() }
 })
})

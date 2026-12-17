import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync,writeFileSync,mkdirSync,mkdtempSync,copyFileSync,rmSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runDevelopmentBuild } from './dev-build.mjs'
const root=fileURLToPath(new URL('..',import.meta.url))
const scripts=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).scripts

test('prepare is build-only and the compatible fast entry delegates before one explicit launch',()=>{
 const prepare=scripts['fast:prepare:next']
 assert.doesNotMatch(prepare,/start\.mjs|fast:dev/)
 for(const step of ['scripts/build-plugins.mjs','scripts/brand-patches.mjs','scripts/build-workspace-if-changed.mjs dsh-community-market','workspace dsh-desktop-next build:dev','workspace dsh-desktop-next prepare:runtime'])assert.ok(prepare.includes(step),step)
 assert.equal(scripts['fast:dev:next'],'yarn fast:prepare:next && node dsh-desktop-next/scripts/start.mjs')
})

test('a simulated fresh dependency relink is patched by the actual brand script before compile and verification',()=>{
 const dir=mkdtempSync(join(tmpdir(),'somnus-prepare-brand-'))
 const conversation=join(dir,'dsh-desktop-next/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js')
 const boot=join(dir,'dsh-desktop-next/node_modules/@deepseek-ai/dsh-web-frontend/dist/assets/index-fixture.js')
 const vanillaConversation='"hero.headline":`探索未至之境`;"hero.headline":`Into the Unknown`;\n,headline===void 0&&(0,react_jsx_runtime.jsx)(`span`,{className:HeroShell_module_css_default.previewBadge,children:t(`hero.preview`)})'
 const vanillaBoot='await globalThis.__DSH_BOOT_READY__?.promise;const t=globalThis;qt.failed(e instanceof Error?e.message:String(e)).catch(console.error);this.page=new Qk(e)}async run(e);await ew(a,this.container)}catch(t){console.error(t),$e(he.wordmark,"HARNESS");$e(he.hint,"Loading plugins…")'
 for(const name of ['scripts','company','dsh-desktop-next/src/client/assets'])mkdirSync(join(dir,name),{recursive:true})
 for(const name of ['brand-patches.mjs','somnus-boot-patch.mjs'])copyFileSync(join(root,'scripts',name),join(dir,'scripts',name))
 copyFileSync(join(root,'company/startup-surface.mjs'),join(dir,'company/startup-surface.mjs'))
 writeFileSync(join(dir,'dsh-desktop-next/src/client/assets/somnus-mark.png'),'synthetic mark')
 mkdirSync(resolve(conversation,'..'),{recursive:true});mkdirSync(resolve(boot,'..'),{recursive:true})
 const relink=()=>{writeFileSync(conversation,vanillaConversation);writeFileSync(boot,vanillaBoot)}
 const brand=(check=false)=>spawnSync(process.execPath,[join(dir,'scripts/brand-patches.mjs'),...(check?['--check']:[])],{encoding:'utf8',windowsHide:true})
 try{
  relink();assert.equal(brand(true).status,1);assert.equal(brand().status,0);assert.equal(brand(true).status,0)
  const stages=[]
  runDevelopmentBuild({projectRoot:dir,storageRoot:join(dir,'storage'),home:join(dir,'home'),checkRunning(){},ensure:()=>({executable:'verified.exe'}),run(command,args){
   assert.match(args.join(' '),/fast:prepare:next/)
   for(const stage of scripts['fast:prepare:next'].split(' && ')){
    if(stage==='node scripts/build-plugins.mjs'){stages.push('install');relink();assert.equal(brand(true).status,1)}
    else if(stage==='node scripts/brand-patches.mjs'){stages.push('brand');const result=brand();assert.equal(result.status,0,result.stderr)}
    else{stages.push('compile');const result=brand(true);assert.equal(result.status,0,result.stderr)}
   }
   return{status:0}
  }})
  assert.deepEqual(stages,['install','brand','compile'])
 }finally{rmSync(dir,{recursive:true,force:true})}
})

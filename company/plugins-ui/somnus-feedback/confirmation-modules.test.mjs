/** Production client factories resolve UI exports through the actual module system. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { runInNewContext, runInThisContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
const project=fileURLToPath(new URL('../../../',import.meta.url))
const require=createRequire(join(project,'dsh-desktop-next/package.json'))
const esbuild=require('esbuild')
const modulesSource=require.resolve('@deepseek-ai/dsh-client-modules/src/client/system.ts')
const manifestSource=require.resolve('@deepseek-ai/dsh-client-modules/src/client/manifest.ts')
const compiled=await esbuild.build({stdin:{contents:`export{ClientModuleSystem}from ${JSON.stringify(modulesSource)};export{parseBootManifest}from ${JSON.stringify(manifestSource)};`,resolveDir:project,loader:'ts'},bundle:true,write:false,platform:'node',format:'cjs',packages:'external',nodePaths:[join(project,'dsh-desktop-next/node_modules')],logLevel:'silent'})
const codeModule={exports:{}}
runInThisContext('(function(require,module,exports){'+compiled.outputFiles[0].text+'})')(require,codeModule,codeModule.exports)
const {ClientModuleSystem,parseBootManifest}=codeModule.exports
function assertPrimitives(exports){assert.equal(typeof exports.Modal,'function');assert.ok(typeof exports.Button==='function'||exports.Button?.$$typeof===Symbol.for('react.forward_ref')&&typeof exports.Button.render==='function');const React=require('react');assert.equal(React.isValidElement(React.createElement(exports.Button,null,'fixture')),true)}
function registrations(file){const rows=[],window=new EventTarget();window.__ModuleLoader__={load:row=>rows.push(row)};const document=file.includes('dsh-client-ui-primitives')?Object.assign(new EventTarget(),{compatMode:'CSS1Compat',createElement:()=>({})}):undefined;runInNewContext(readFileSync(file,'utf8'),{window,document,console,setTimeout,clearTimeout,AbortController,AbortSignal,TextEncoder,TextDecoder,URL,Blob,Response,Headers});return rows}

test('production feedback and delete require the official browser UI module through ClientModuleSystem',async()=>{
 const primitive='@deepseek-ai/dsh-client-ui-primitives'
 const primitives=registrations(join(dirname(require.resolve(primitive)),'client.js'))
 const store=[require('@deepseek-ai/dsh-client-store')['__$dsh_client_module_manifest']]
 const output=mkdtempSync(join(tmpdir(),'somnus-confirmation-modules-'))
 let products
 try {
  products=['somnus-feedback','somnus-session-delete'].flatMap(directory=>{
   const out=join(output,directory)
   const built=spawnSync(process.execPath,[join(project,'company/build-plugin.mjs'),join(project,'company/plugins-ui',directory),'--out-dir',out],{cwd:project,encoding:'utf8',timeout:20000,windowsHide:true})
   assert.equal(built.status,0,built.error?.message||built.stderr||'Production plugin build failed')
   const file=join(out,'client.js')
   assert.equal(/require\(["']@deepseek-ai\/dsh-client-ui-primitives["']\)/.test(readFileSync(file,'utf8')),true,'Production build must externalize the browser UI module')
   return registrations(file)
  })
 }finally{rmSync(output,{recursive:true,force:true})}
 const resolutions=[]
 const staticModules=[...['react','react-dom','react/jsx-runtime'].map(id=>({id,factory:()=>require(id)})),...store,...primitives,...products.map(row=>({...row,factory:requireModule=>row.factory(Object.assign(specifier=>{const exports=requireModule(specifier);if(specifier===primitive){assertPrimitives(exports);resolutions.push(row.id)}return exports},requireModule))}))]
 const manifest=parseBootManifest({rev:'confirmation-production',entries:products.map(row=>({id:row.id,url:`/modules/${row.id}?rev=1`,rev:'1'})),batches:products.map(row=>({phase:'application',url:`/modules/${row.id}?rev=1`,rev:'1',entries:[row.id]}))})
 const registrationTarget={mode:'queue',pendingQueue:[],load(){}}
 const system=new ClientModuleSystem({manifest,registrationTarget,bootstrapModule:{id:'confirmation-module-smoke',exports:{}},staticModules})
 try{
  for(const row of products){const exports=await system.import(row.id);assert.equal(typeof exports.apply,'function');if(typeof exports.loadFeedbackPage==='function'){const lazy=await exports.loadFeedbackPage();assert.equal(typeof lazy.default,'function')}assert.equal(system.importError(row.id),undefined)}
  assert.deepEqual(new Set(resolutions),new Set(products.map(row=>row.id)))
  const ui=await system.import(primitive);assertPrimitives(ui)
 }finally{await system.dispose()}
})

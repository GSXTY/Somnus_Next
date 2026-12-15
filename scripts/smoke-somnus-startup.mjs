/** Explicit, isolated GUI smoke. Not part of the headless default gate. */
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { runBounded, projectRoot } from './test-somnus.mjs'
const require = createRequire(join(projectRoot,'dsh-desktop-next/package.json'))
const source = join(projectRoot,'company/plugins-ui/somnus-login/smoke')
const output = process.env.SOMNUS_SMOKE_OUTPUT || mkdtempSync(join(tmpdir(),'somnus-full-boot-'))
mkdirSync(output,{recursive:true})
await runBounded(process.execPath,[join(projectRoot,'scripts/brand-patches.mjs')],{label:'Product boot patch'})
await require('esbuild').build({entryPoints:[join(source,'renderer.jsx')],bundle:true,outfile:join(output,'renderer.js'),format:'iife',platform:'browser',jsx:'automatic',loader:{'.png':'dataurl'},plugins:[{name:'production-css-side-effects',setup(build){build.onLoad({filter:/\.css$/},args=>({loader:'js',contents:'const css='+JSON.stringify(readFileSync(args.path,'utf8'))+';if(typeof document!=="undefined"){const style=document.createElement("style");style.dataset.pluginCss='+JSON.stringify(args.path)+';style.textContent=css;document.head.append(style)}export default css;'}))}}],nodePaths:[join(projectRoot,'dsh-desktop-next/node_modules')]})
writeFileSync(join(output,'index.html'),readFileSync(join(source,'index.html')))
const themeDir=join(projectRoot,'dsh-desktop-next/node_modules/@deepseek-ai/dsh-client-ui-theme/src/styles')
writeFileSync(join(output,'actual-theme.css'),['base.css','design-platform.css','corner-shape.css','focus.css','gradient-shadow-text.css','scrollbar.css'].map(name=>readFileSync(join(themeDir,name),'utf8')).join('\n'))
console.log(`Startup smoke artifacts: ${output}`)
const assets = join(dirname(require.resolve('@deepseek-ai/dsh-web-frontend/dist/index.html')),'assets')
await runBounded(require('electron'),[join(source,'capture.cjs')],{timeoutMs:45000,label:'Isolated actual official boot + gate smoke',env:{...process.env,SOMNUS_SMOKE_OUTPUT:output,SOMNUS_SMOKE_WEB_ASSETS:assets}})

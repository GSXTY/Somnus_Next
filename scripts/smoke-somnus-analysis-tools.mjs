/** Explicit real SQL/deep component smoke with synthetic transport only. */
import {createRequire} from 'node:module'
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {runBounded,projectRoot} from './test-somnus.mjs'
const require=createRequire(join(projectRoot,'dsh-desktop-next/package.json')),out=process.env.SOMNUS_SMOKE_OUTPUT||mkdtempSync(join(tmpdir(),'somnus-tools-parity-'));mkdirSync(out,{recursive:true})
const source=join(projectRoot,'company/plugins-ui/tools/sql-query/smoke')
await require('esbuild').build({entryPoints:[join(source,'renderer.jsx')],bundle:true,outfile:join(out,'renderer.js'),platform:'browser',format:'iife',jsx:'automatic',plugins:[{name:'production-css-side-effects',setup(build){build.onLoad({filter:/\.css$/},args=>({loader:'js',contents:'const css='+JSON.stringify(readFileSync(args.path,'utf8'))+';if(typeof document!=="undefined"){const style=document.createElement("style");style.dataset.pluginCss='+JSON.stringify(args.path)+';style.textContent=css;document.head.append(style)}export default css;'}))}}],nodePaths:[join(projectRoot,'dsh-desktop-next/node_modules')]})
writeFileSync(join(out,'index.html'),'<!doctype html><meta charset="utf-8"><div id="root"></div><script src="renderer.js"></script>')
console.log('Tool parity artifacts: '+out)
await runBounded(require('electron'),[join(source,'capture.cjs')],{timeoutMs:45000,label:'Real SQL and deep-analysis parity smoke',env:{...process.env,SOMNUS_SMOKE_OUTPUT:out}})

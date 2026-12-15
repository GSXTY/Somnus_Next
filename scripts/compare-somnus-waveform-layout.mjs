/** Same synthetic CSV/packet and official theme; only the imported product source changes. */
import {createRequire} from 'node:module'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {runBounded,projectRoot} from './test-somnus.mjs'
const out=process.env.SOMNUS_WAVEFORM_OUTPUT;if(!out)throw Error('Set external SOMNUS_WAVEFORM_OUTPUT')
mkdirSync(out,{recursive:true});const require=createRequire(join(projectRoot,'dsh-desktop-next/package.json')),esbuild=require('esbuild')
const source=join(projectRoot,'company/plugins-ui/tools/waveform-detector/smoke'),renderer=join(source,'renderer.jsx'),baseline='D:/VVFLY/Somnus_Development/plugins-ui/tools/waveform-detector/src'
const themeDir=join(projectRoot,'dsh-desktop-next/node_modules/@deepseek-ai/dsh-client-ui-theme/src/styles'),theme=['base.css','design-platform.css','gradient-shadow-text.css'].map(file=>readFileSync(join(themeDir,file),'utf8')).join('\n')
for(const kind of ['old','new']){
 await esbuild.build({entryPoints:[renderer],bundle:true,outfile:join(out,'renderer-'+kind+'.js'),platform:'browser',format:'iife',jsx:'automatic',nodePaths:[join(projectRoot,'dsh-desktop-next/node_modules')],banner:{js:`{const s=document.createElement('style');s.textContent=${JSON.stringify(theme)};document.head.append(s)}`},plugins:kind==='old'?[{name:'old-product-source',setup(build){build.onResolve({filter:/^\.\.\/src\//},args=>{if(args.importer!==renderer)return;const name=args.path.slice('../src/'.length);return{path:join(baseline,/\.(css|ts|tsx)$/.test(name)?name:name+(['WaveformDetector'].includes(name)?'.tsx':'.ts'))}})}}]:[]})
 writeFileSync(join(out,'index-'+kind+'.html'),'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/renderer-'+kind+'.css"><style>html,body,#root{margin:0;width:100%;height:100%;font-size:14px}body{background:var(--dsw-alias-bg-base,#f5f8f6)}#root{overflow:hidden}</style><div id="root"></div><script src="/renderer-'+kind+'.js"></script>')
}
await runBounded(require('electron'),[join(source,'comparison.cjs')],{timeoutMs:60000,label:'Original/current waveform layout comparison',env:{...process.env,SOMNUS_WAVEFORM_OUTPUT:out}})

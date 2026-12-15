/** Real detection components, generated CSV/packet only; isolated offscreen Electron profile. */
import {createRequire} from 'node:module'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {runBounded,projectRoot} from './test-somnus.mjs'
const out=process.env.SOMNUS_WAVEFORM_OUTPUT;if(!out)throw Error('Set SOMNUS_WAVEFORM_OUTPUT to an external artifact directory')
mkdirSync(out,{recursive:true})
const require=createRequire(join(projectRoot,'dsh-desktop-next/package.json')),esbuild=require('esbuild')
const source=join(projectRoot,'company/plugins-ui/tools/waveform-detector/smoke'),themeDir=join(projectRoot,'dsh-desktop-next/node_modules/@deepseek-ai/dsh-client-ui-theme/src/styles')
const theme=['base.css','design-platform.css','gradient-shadow-text.css'].map(file=>readFileSync(join(themeDir,file),'utf8')).join('\n')
await esbuild.build({entryPoints:[join(source,'renderer.jsx')],bundle:true,outfile:join(out,'renderer.js'),platform:'browser',format:'iife',jsx:'automatic',nodePaths:[join(projectRoot,'dsh-desktop-next/node_modules')],banner:{js:`{const s=document.createElement('style');s.textContent=${JSON.stringify(theme)};document.head.append(s)}`}})
writeFileSync(join(out,'index.html'),'<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/renderer.css"><style>html,body,#root{margin:0;width:100%;height:100%;font-size:14px}body{background:var(--dsw-alias-bg-base,#f5f8f6)}#root{overflow:hidden}</style></head><body><div id="root"></div><script src="/renderer.js"></script></body></html>')
console.log('Waveform visual artifacts: '+out)
await runBounded(require('electron'),[join(source,process.env.SOMNUS_WAVEFORM_REGRESSION==='1'?'regression.cjs':'capture.cjs')],{timeoutMs:60000,label:'Synthetic waveform visual/interactions',env:{...process.env,SOMNUS_WAVEFORM_OUTPUT:out}})

import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {runInNewContext} from 'node:vm'
const require=createRequire(new URL('../../../dsh-desktop-next/package.json',import.meta.url)),React=require('react'),{renderToStaticMarkup}=require('react-dom/server')
const bundle=await require('esbuild').build({entryPoints:[new URL('../../page_design/frontend/src/shared/EmptyState.tsx',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1')],bundle:true,write:false,format:'cjs',platform:'node',jsx:'automatic',external:['react'],loader:{'.css':'text'},nodePaths:[new URL('../../../dsh-desktop-next/node_modules',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1')],logLevel:'silent'})
const module={exports:{}};runInNewContext(bundle.outputFiles[0].text,{module,exports:module.exports,require,console});const EmptyState=module.exports.EmptyState
test('shared error state retains a labelled persistent alert and an explicit retry action',()=>{const html=renderToStaticMarkup(React.createElement(EmptyState,{title:'合成错误',description:'请重试。',tone:'error'},React.createElement('button',{type:'button'},'重试')));assert.match(html,/role="alert"/);assert.match(html,/aria-label="合成错误"/);assert.match(html,/>重试<\/button>/);assert.match(html,/aria-hidden="true"/)})
test('loading is a status and normal empty states do not announce an error',()=>{const loading=renderToStaticMarkup(React.createElement(EmptyState,{title:'读取中',description:'请稍候',tone:'loading'})),empty=renderToStaticMarkup(React.createElement(EmptyState,{title:'暂无文档',description:'尚未导入'}));assert.match(loading,/role="status"/);assert.doesNotMatch(empty,/role="alert"/)})

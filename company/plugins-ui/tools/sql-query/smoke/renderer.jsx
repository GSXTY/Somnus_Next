import React from 'react'
import {createRoot} from 'react-dom/client'
import {apply as sql} from '../src/entry'
import {apply as deep} from '../../deep-analysis/src/entry'
const A='a'.repeat(64),B='b'.repeat(64),OLD='1'.repeat(32),NEW='2'.repeat(32)
window.fixture={requests:[],downloads:[],notifications:[],failAsk:false,holdCreate:false,releaseCreate:null}
window.somnusTaskAttention={watchAnalysis:async id=>{window.fixture.notifications.push(id)}}
const response=(value,status=200)=>Response.json(value,{status})
const task=id=>({id,status:'complete',question:'Synthetic report',file_id:'synthetic-file',created_at:1,updated_at:1,answer:'Synthetic analysis result',steps:[],artifacts:[{id:'report',name:'report.txt',mime:'text/plain',size:12,url:'/api/deep-analysis/artifacts/report'}]})
window.fetch=async(path,init={})=>{path=String(path);window.fixture.requests.push({path,method:init.method||'GET',body:typeof init.body==='string'?init.body:undefined});if(init.signal?.aborted)throw new DOMException('Aborted','AbortError');if(path==='/api/remote-data/status')return response({mode:'local',url:null});if(path==='/api/sql/schema')return response({database:'synthetic',driver:'sqlite',max_rows:100,tables:[{table:'synthetic_table',columns:[{name:'value',type:'INTEGER'}]}]});if(path==='/api/sql/ask'){if(window.fixture.failAsk)return response({error:'合成问题未能完成'},400);return response({sql:'SELECT 7 AS value',columns:['value'],rows:[[7]],truncated:false,elapsed_ms:2})}if(path==='/api/sql/query')return response({sql:JSON.parse(init.body).sql,columns:['value'],rows:[[8]],truncated:false,elapsed_ms:3});if(path==='/api/deep-analysis/status')return response({configured:true,execution_ready:true,model:'synthetic-model',docker_available:true,image_ready:true});if(path==='/api/deep-analysis/files')return response({file:{id:'synthetic-file',name:decodeURIComponent(new Headers(init.headers).get('X-Filename')),size:12,row_count:1,columns:['value'],sha256:'synthetic'}});if(path==='/api/deep-analysis/tasks'&&init.method==='POST'){if(window.fixture.holdCreate)return new Promise(resolve=>window.fixture.releaseCreate=()=>resolve(response({task:task(NEW)})));return response({task:task(NEW)})}if(path.startsWith('/api/deep-analysis/tasks?'))return response({tasks:[]});if(path.startsWith('/api/deep-analysis/tasks/'))return response({task:task(path.split('/').at(-1))});if(path.endsWith('sample.csv'))return new Response('value\n7\n');if(path.includes('/artifacts/'))return new Response('synthetic report');throw Error('Unexpected fixture request '+path)}
window.somnusApi={origin:async()=>location.origin,request:async(path,init)=>{const r=await window.fetch(path,init);return{status:r.status,headers:Object.fromEntries(r.headers),body:await r.arrayBuffer()}}}
HTMLAnchorElement.prototype.click=function(){window.fixture.downloads.push({download:this.download,href:this.href})}
const pages={};const effects=[]
const ctx={slots:{inject:(_name,fn)=>fn(),register:(options,component)=>{pages[options.key]=component;return()=>{}}},effect:fn=>{const dispose=fn();if(dispose)effects.push(dispose);return()=>{}},inject:(_deps,fn)=>fn({get:()=>({register:()=>()=>{}})})}
sql(ctx);deep(ctx)
const root=createRoot(document.getElementById('root'))
window.scope=scope=>{window.__somnusGateState={phase:'ready',accountKey:'fixture:'+scope,accountScope:scope};window.dispatchEvent(new CustomEvent('somnus:gate-state'))}
window.scope(A)
window.mountTool=name=>{const Component=pages[name==='sql'?'plugin-tool-sql':'plugin-tool-deep-analysis'];root.render(<Component/>)}
window.clearTool=()=>root.render(null)
window.setText=(selector,value)=>{const element=document.querySelector(selector);Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event('input',{bubbles:true}))}
window.chooseFile=name=>{const input=document.querySelector('input[type=file]'),data=new DataTransfer();data.items.add(new File(['value\n7\n'],name,{type:'text/csv'}));input.files=data.files;input.dispatchEvent(new Event('change',{bubbles:true}))}
window.A=A;window.B=B;window.OLD=OLD;window.NEW=NEW

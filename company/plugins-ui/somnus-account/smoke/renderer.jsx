import React from 'react'
import {createRoot} from 'react-dom/client'
import {AccountSection} from '../src/entry'
import css from '../src/native-account-settings.css'
import {installClientApi} from '../../somnus-login/src/client-api.mjs'
const style=document.createElement('style');style.textContent=css;document.head.append(style)
let actor='A',role='admin',generation=1,mode='normal',hold=false,release,version=0
const scopes={A:'a'.repeat(64),B:'b'.repeat(64)}
const user=()=>({id:'synthetic-'+actor,username:'synthetic-'+actor,display_name:'Synthetic '+actor,role,active:true})
const connection=()=>({url:'https://synthetic-'+actor.toLowerCase()+'.invalid',token_saved:true,auth_mode:'account',certificate_name:'fixture.pem',certificate_sha256:'fixture',data_routing_enabled:true,data_routing:{sql_enabled:true,code:'enabled'},account:{authenticated:true,needs_login:false,user:user(),expires_at:2000000000},last_test:null})
window.requests=[];window.passwordBodyValid=false
function publish(phase='ready'){window.__somnusGateState=phase==='ready'?{phase,accountScope:scopes[actor],accountKey:'fixture:'+actor+':'+generation}:{phase,accountChanged:true};window.dispatchEvent(new Event('somnus:gate-state'))}
publish()
window.fetch=async(path,init={})=>{
 const route=new URL(String(path),location.href).pathname;window.requests.push({route,method:init.method||'GET'})
 if(init.signal?.aborted)throw new DOMException('aborted','AbortError')
 if(route.endsWith('/account/me')&&hold){await new Promise(resolve=>release=resolve);if(init.signal?.aborted)throw new DOMException('aborted','AbortError')}
 if(route.endsWith('/save')&&init.method==='POST'){
  if(mode==='save-failure')return Response.json({error:{code:'invalid_request',message:'Synthetic save rejected'}},{status:400})
  if(mode==='save-unknown')return new Response('invalid-json',{status:200})
 }
 if(route.endsWith('/account/password')&&init.method==='POST'){const body=JSON.parse(init.body);window.passwordBodyValid=body.current_password==='old-fixture'&&body.new_password==='new-fixture';return Response.json({...connection(),account:{authenticated:false,needs_login:true}})}
 if(route.endsWith('/account/members'))return Response.json({members:[user(),{id:'private-A-member',username:'private-A-member',display_name:'Private A Member',role:'member',active:true}]})
 return Response.json(connection())
}
installClientApi(window)
window.addEventListener('somnus:account-changing',()=>publish('checking'))
window.addEventListener('somnus:account-changed',()=>{generation++;publish()})
const root=createRoot(document.getElementById('root'));const render=()=>root.render(<AccountSection key={version}/>)
render()
window.setup=async next=>{actor='A';role='admin';generation++;mode=next||'normal';hold=false;publish();version++;render();await new Promise(resolve=>setTimeout(resolve,80))}
window.revalidate=()=>{generation++;publish()}
window.loseVerification=()=>publish('login')
window.holdMe=()=>{hold=true;generation++;publish()}
window.releaseMe=nextRole=>{role=nextRole;hold=false;release?.()}
window.switchB=()=>{actor='B';role='member';generation++;publish()}
window.setInput=async(selector,value)=>{const element=document.querySelector(selector);if(!element)throw Error('Missing input '+selector);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,30))}
window.clickText=async text=>{const element=[...document.querySelectorAll('button')].find(button=>button.textContent.trim()===text);if(!element||element.disabled)throw Error('Button unavailable '+text);element.click();await new Promise(resolve=>setTimeout(resolve,30))}
window.read=()=>({heading:document.querySelector('.ac-identity h2')?.textContent,body:document.body.innerText,url:document.querySelector('[aria-label="业务服务器地址"]')?.value,loading:!![...document.querySelectorAll('.ant-tag')].find(tag=>tag.textContent==='正在验证'),members:document.body.innerText.includes('Private A Member'),memberTab:!!document.querySelector('#ac-tab-members'),saving:[...document.querySelectorAll('button')].some(button=>button.className.includes('loading')),secrets:[...document.querySelectorAll('input[type=password]')].map(input=>input.value),requests:window.requests,passwordBodyValid:window.passwordBodyValid})

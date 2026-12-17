import {apply as login} from '../src/entry.tsx'
// Record the first paint, not only the point where the product surface already exists.
window.__startupFrames=[]
const nodeIds=new WeakMap(),animationIds=new WeakMap();let nextNode=0,nextAnimation=0,lastFrame=''
function objectId(map,value,type){if(!map.has(value))map.set(value,type==='node'?++nextNode:++nextAnimation);return map.get(value)}
function frameProbe(){
 const visible=e=>{if(!e||!e.getBoundingClientRect().width)return false;for(let p=e;p;p=p.parentElement){const c=getComputedStyle(p);if(c.display==='none'||c.visibility==='hidden'||Number(c.opacity)===0)return false}return true}
 const animations=document.getAnimations().filter(a=>visible(a.effect?.target)).map(a=>({node:objectId(nodeIds,a.effect.target,'node'),animation:objectId(animationIds,a,'animation'),name:a.animationName,className:String(a.effect.target.className),official:Boolean(a.effect.target.closest('[data-dsh-boot]')),time:a.currentTime}))
 const surface=window.__SOMNUS_STARTUP_SURFACE__,record={at:performance.now(),phase:surface?.root.dataset.phase,visible:surface?.root.dataset.visible,animations}
 const signature=JSON.stringify({...record,at:0,animations:animations.map(a=>({...a,time:0}))})
 if(signature!==lastFrame){window.__startupFrames.push(record);lastFrame=signature}
 requestAnimationFrame(frameProbe)
}
requestAnimationFrame(frameProbe)
// Advance the product watchdog and elapsed clock; fetch/React scheduling stays real.
const realSetTimeout=window.setTimeout.bind(window),realClearTimeout=window.clearTimeout.bind(window),activationTimers=new Map();let timerId=-1,virtualNow=0;
const realNow=Date.now.bind(Date);Date.now=()=>realNow()+virtualNow;
window.setTimeout=(fn,ms,...args)=>{if(ms===25000){const id=timerId--;activationTimers.set(id,{fn:()=>fn(...args),due:virtualNow+ms});return id}return realSetTimeout(fn,ms,...args)};
window.clearTimeout=id=>{if(activationTimers.has(id))activationTimers.delete(id);else realClearTimeout(id)};
window.advanceStartupClock=ms=>{virtualNow+=ms;for(const[id,t]of [...activationTimers])if(t.due<=virtualNow){activationTimers.delete(id);t.fn()}return activationTimers.size};
const A='a'.repeat(64),I='1'.repeat(32)
let mode='verifying', authenticated=false, mounts=0, disposers=[]
const fail=new URL(location.href).searchParams.has('fail')&&!sessionStorage.getItem('retry-ok')
let releaseBoot
window.nativePhases=[];window.dshDesktopBoot={phase:async phase=>{window.nativePhases.push(phase);return {accepted:true}},ready:()=>new Promise(resolve=>releaseBoot=resolve),failed:async(message,options)=>{window.bridgeFailures.push({message,options})}}
window.bridgeFailures=[]
window.__DSH_BOOT_READY__=Promise.withResolvers()
window.__ModuleLoader__={create(){return {manifest:{plugins:[]},prefetch:async()=>{},importError:()=>undefined,dispose:async()=>{},entries:{async start(loader){if(new URL(location.href).searchParams.has('hung'))await new Promise(resolve=>window.releaseActivation=resolve);if(fail)throw Error('Synthetic official plugin failure with details');const fiber=loader.ctx.plugin({name:'synthetic-ui-and-real-login',apply(ctx){ctx.reflect.provide('uiRenderer',{mount(target){mounts++;target.replaceChildren(Object.assign(document.createElement('button'),{id:'workspace-button',textContent:'Workspace'}));return()=>{}}});if(!new URL(location.href).searchParams.has('compat'))login(ctx)}});await fiber.await()}}}}}
const response=data=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}})
window.fetch=async(url,init)=>{if(init?.signal?.aborted)throw new DOMException('Aborted','AbortError');const p=String(url);if(p.includes('/business-server/status'))return response({url:'https://synthetic.example',auth_mode:'account',recent_accounts:[],account:{saved:false,authenticated:false}});if(p.includes('/runtime/status')&&mode==='transient')return response({phase:'error',accountKey:'',reason:'status-unavailable',retryable:true});if(p.includes('/runtime/status'))return response({phase:mode==='connecting'?'connecting':mode==='error'?'error':'ready',accountKey:`${I}:1:${A}`});if(p.includes('/runtime/retry')){window.runtimeRetryCalls=(window.runtimeRetryCalls||0)+1;mode='ready';return response({accepted:true})}if(p.includes('/verify')){if(mode!=='login')authenticated=true;return response(gate())}return response(gate())}
function gate(){return authenticated?{authenticated:true,instance_id:I,generation:1,account_scope:A,valid_for_seconds:200}:mode==='verifying'?{authenticated:false,verifying:true,reason:'login_required'}:{authenticated:false,reason:'login_required'}}
window.bootRelease=()=>releaseBoot({injections:[],streamBaseUrl:'somnus-test://app'})
window.mode=async next=>{mode=next;if(['ready','connecting','error','transient'].includes(next))authenticated=true;if(next==='login')authenticated=false;window.dispatchEvent(new CustomEvent('somnus:account-changed'));await new Promise(r=>setTimeout(r,150))}
window.metrics=()=>{const s=window.__SOMNUS_STARTUP_SURFACE__,form=document.querySelector('form[aria-label="Somnus 账号登录"]');return {surface:document.querySelectorAll('#somnus-startup-surface').length,visible:s?.root.dataset.visible,phase:s?.root.dataset.phase,spinner:s?.spinner===window.initialSpinner,animation:s?.spinner.getAnimations()[0]===window.initialAnimation,time:s?.spinner.getAnimations()[0]?.currentTime,officialVisible:[...document.querySelectorAll('[data-dsh-boot]')].some(e=>getComputedStyle(e).visibility!=='hidden'),workspaceInert:document.getElementById('root').inert,mounts,formVisible:!!form&&getComputedStyle(form).visibility==='visible'&&form.getBoundingClientRect().width>0,message:document.querySelector('.somnus-startup-message')?.textContent,failures:window.bridgeFailures,activationTimers:activationTimers.size,nativePhases:window.nativePhases}}
window.remember=()=>{const s=window.__SOMNUS_STARTUP_SURFACE__;window.initialSpinner=s.spinner;window.initialAnimation=s.spinner.getAnimations()[0]}





window.chromeMetrics=()=>{const s=window.__SOMNUS_STARTUP_SURFACE__,c=getComputedStyle(s.spinner),r=s.spinner.getBoundingClientRect(),title=s.root.querySelector('.somnus-startup-title').getBoundingClientRect();return{width:s.spinner.offsetWidth,height:s.spinner.offsetHeight,radius:c.borderRadius,corner:c.cornerShape,flex:c.flexShrink,globalCornerToken:getComputedStyle(document.documentElement).getPropertyValue('--dsw-corner-shape').trim(),background:getComputedStyle(s.root).backgroundColor,titleY:title.top,centerX:r.x+r.width/2,centerY:r.y+r.height/2,animationSame:s.spinner.getAnimations()[0]===window.initialAnimation,nodeSame:s.spinner===window.initialSpinner}}
window.injectActualTheme=()=>new Promise((resolve,reject)=>{const link=document.createElement('link');link.rel='stylesheet';link.href='/actual-theme.css';link.onload=resolve;link.onerror=reject;document.head.append(link)})

window.finishTransientRuntime=()=>{mode='ready';authenticated=true}

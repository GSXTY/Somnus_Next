import React from 'react'
import {createRoot} from 'react-dom/client'
import {ServerAppFeedback} from '../../../page_design/frontend/src/feedback/ServerAppFeedback'
import {updateFeedbackFilters} from '../../../page_design/frontend/src/feedback/feedbackNavigation'
import '../../../page_design/frontend/src/feedback/feedback.css'
window.__somnusGateState={phase:'ready',accountKey:'fixture:A',accountScope:'a'.repeat(64)}
const scope='a'.repeat(64),scopeInfo={from:'2026-11-01',timezone:'Asia/Shanghai'}
window.fixture={total:125,requests:[],pending:[],holdOffset:null,denied:false,downloads:[]}
const row=(index,q)=>({id:'row-'+index,source_id:String(index+1),review_version:0,source:{userid:String(index<2?1:index),source_hash:'hash',content_preview:(q?'FILTERED ':'')+(index<2?'=formula, "quoted"\nsecond line':'Synthetic feedback '+index),create_time:'2026-12-15 08:00:00',update_time:null,attachment_count:0},analysis:{state:'ready',source_hash:'hash',summary:'Synthetic summary '+index,method:index===0?'human_review':'model'},presentation:{version:1,language:'zh',duplicate:index<2?{key:'duplicate-1',count:2}:null}})
const page=(offset,limit,q)=>({schema_version:1,viewer_scope:scope,scope:scopeInfo,total:fixture.total,offset,limit,items:Array.from({length:Math.max(0,Math.min(limit,fixture.total-offset))},(_,i)=>row(offset+i,q))})
window.fetch=async(path,init={})=>{
 const url=new URL(String(path),'https://fixture.invalid'),offset=Number(url.searchParams.get('offset')||0),limit=Number(url.searchParams.get('limit')||20),q=url.searchParams.get('q')||''
 fixture.requests.push({path:String(path),offset,limit,q,method:init.method||'GET',signal:init.signal})
 if(fixture.denied)return Response.json({error:{code:'forbidden'}},{status:403})
 if(url.pathname.endsWith('/overview')){const n=fixture.total;return Response.json({schema_version:1,viewer_scope:scope,scope:scopeInfo,counts:{total:n,ready:n,queued:0,processing:0,failed:0,needs_review:0,stale:0,missing_userid:0},coverage:{classified:n,total:n},service:{sync:{state:'ready'},worker:{state:'ready'},ai:{state:'ready'}},module_counts:[{module:'unknown',count:n}],problem_type_counts:[{problem_type:'unknown',count:n}],trend:[]})}
 if(url.pathname.endsWith('/items')){const value=page(offset,limit,q);if(fixture.holdOffset===offset)return new Promise(resolve=>fixture.pending.push(()=>resolve(Response.json(value))));return Response.json(value)}
 if(url.pathname.endsWith('/user-context')){const uids=JSON.parse(init.body).uids;return Response.json({schema_version:1,viewer_scope:scope,as_of:1,complete:true,truncated:false,items:uids.map(uid=>({schema_version:1,uid,source_kind:'business_server_readonly',state:'forbidden',as_of:1,account:{state:'forbidden',account_language:null},contacts:{state:'forbidden',can_view:false,email_masked:null,phone_masked:null,email:'SECRET CONTACT'},devices:{state:'forbidden',complete:false,relation:'unverified_binding',items:[{product_id:'secret',product_code:null,product_type:null,model:'SECRET MODEL',firmware:'SECRET FW',bound_at:null}]}}))})}
 throw Error('Unexpected synthetic request '+path)
}
const create=URL.createObjectURL.bind(URL);URL.createObjectURL=blob=>{window.lastBlob=blob;return create(blob)}
HTMLAnchorElement.prototype.click=function(){fixture.downloads.push({name:this.download,url:this.href});void window.lastBlob.text().then(text=>window.csvText=text)}
window.patchFilters=patch=>updateFeedbackFilters({...patch,source_group:'mobile_app'})
window.patchFilters({range:'all'})
createRoot(document.getElementById('root')).render(<ServerAppFeedback initialPage="issues"/>)
window.changeValue=(selector,value)=>{const e=document.querySelector(selector),proto=e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,value);e.dispatchEvent(new Event(e instanceof HTMLSelectElement?'change':'input',{bubbles:true}))}

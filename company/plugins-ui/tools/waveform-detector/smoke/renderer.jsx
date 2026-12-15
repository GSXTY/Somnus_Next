import React from 'react'
import {createRoot} from 'react-dom/client'
import {AccountReadyBoundary} from '../../../somnus-login/src/AccountReadyBoundary'
import '../../../../page_design/frontend/src/shared/somnus-ui.css'
import '../src/waveform-detector.css'
import '../src/reviewed-events.css'
import {WaveformDetector,WaveformDetectorBoundary} from '../src/WaveformDetector'
import {parseDataset} from '../src/signal'
import {writeSession,clearSessionData} from '../src/cache'
import {attachWorkspaceTask} from '../src/detectorRun'
const scope='a'.repeat(64),ref='view_'+'c'.repeat(64)
window.__somnusGateState={phase:'ready',accountKey:'visual-synthetic-only',accountScope:scope}
sessionStorage.setItem('somnus-account-scope',scope)
const rows=['时间,气压1,气压2,气压3,控制压力,治疗压,流量,漏气量,F1,F2,F3']
for(let i=0;i<=1200;i++){const t=i/20,stamp=new Date(Date.UTC(2026,0,1,22,0,0)+i*50).toISOString().replace('T',' ').replace('Z',''),wave=Math.sin(t*1.6),flow=wave*(t>=12&&t<24?.12:1)*32;rows.push([stamp,100500+wave*40,100350+wave*25,100000,500,500,flow,8+Math.sin(t/8),wave*2,wave*3,wave*4].join(','))}
const csv=rows.join('\n'),file=new File([csv],'synthetic-waveform.csv',{type:'text/csv'})
const packet={features:[],pulses:[],markers:[],peak_cycles:[],decision_evidence_version:1,decision_evidence_note:'合成视觉验收记录，仅用于核对界面；不是实际检测结果。',reviewed_events:[{candidate_id:'SYN-01',type:'reduced',start_s:12,end_s:24,duration_s:12,reason:'合成事件用于核对波形定位、证据与导出控件。'},{candidate_id:'SYN-02',type:'near_absent',start_s:40,end_s:52,duration_s:12,reason:'第二条合成事件用于核对导航。'}],device_events:[{event_id:'GAP-01',type:'data_gap',start_s:32,end_s:34,duration_s:2}],decision_evidence:[{candidate_id:'SYN-01',published_candidate_id:'SYN-01',source_candidate_id:'SYN-01',stage:'review',status:'accepted',verification:{evidence:{remaining_fractions:[.1,.12]},verification_code:'synthetic_only'}}]}
const requests=[];let mode='empty',generation=0
window.somnusApi={origin:async()=>location.origin,request:async(path,init={})=>{requests.push({path,method:init.method||'GET',at:performance.now(),bytes:init.body?.byteLength});if(init.method==='POST'){if(mode!=='loaded')throw Error('Fixture forbids real detection submissions');return{status:200,body:new TextEncoder().encode(JSON.stringify({id:'synthetic-filter-run',status:'running'})).buffer}}let body={};let status=200;if(path==='/api/expert/runs/synthetic-filter-run')body={id:'synthetic-filter-run',status:window.finishSynthetic?'done':'running',stage:'reading',elapsed:1};else if(mode==='error'){status=503;body={error:{message:'合成故障：暂时无法读取任务，请重试。'}}}else if(path.endsWith('/tasks'))body={items:mode==='empty'?[]:[{report_ref:ref,name:file.name,bytes:file.size,mode:'light',status:'done'}]};else if(path.endsWith('/analysis'))body=packet;else if(path.includes('/report?'))return{status:200,body:new TextEncoder().encode('candidate_id,type,start_s,end_s\nSYN-01,reduced,12,24').buffer};else if(path.endsWith('/csv'))return{status:200,body:await file.arrayBuffer()};else body={report_ref:ref,name:file.name,bytes:file.size,mode:'light',status:'done'};return{status,body:new TextEncoder().encode(JSON.stringify(body)).buffer}}}
const root=createRoot(document.getElementById('root'))
window.renderFixture=next=>{mode=next;generation++;clearSessionData();if(mode==='results'||mode==='loaded'){const dataset=parseDataset(csv,file.name).dataset;writeSession({file,dataset,visible:dataset.groups.flat(),viewport:{from:0,to:60},cutoff:1,mode:'light'});if(mode==='results')attachWorkspaceTask(file,{report_ref:ref,name:file.name,bytes:file.size,mode:'light',status:'done'},packet)}root.render(<AccountReadyBoundary><WaveformDetectorBoundary key={generation}><WaveformDetector/></WaveformDetectorBoundary></AccountReadyBoundary>)}
window.fixtureRequests=()=>requests
window.unmountFixture=()=>root.render(null)
window.remountFixture=()=>root.render(<AccountReadyBoundary><WaveformDetectorBoundary key={generation}><WaveformDetector/></WaveformDetectorBoundary></AccountReadyBoundary>)
window.switchFixtureAccount=()=>{window.__somnusGateState={phase:'checking',accountScope:scope,accountChanged:true};window.dispatchEvent(new Event('somnus:gate-state'));window.dispatchEvent(new Event('somnus:account-changing'));mode='empty';sessionStorage.setItem('somnus-account-scope','b'.repeat(64));window.__somnusGateState={phase:'ready',accountKey:'visual-account-b',accountScope:'b'.repeat(64)};window.dispatchEvent(new Event('somnus:gate-state'))}

window.renderFixture('empty')

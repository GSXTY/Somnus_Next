import {useEffect,useRef,useState} from 'react';
import type {AppFeedbackSync,FeedbackSourceGroup,Overview} from './feedbackApi';
import {feedbackApi,feedbackErrorMessage,sourceGroupLabels} from './feedbackApi';
const stateLabels:Record<AppFeedbackSync['state'],string>={not_configured:'App 来源未配置',never_synced:'等待首次同步',running:'App 反馈同步中',success:'App 反馈已同步',failed:'App 反馈同步未完成'};
function stamp(value:number|null|undefined){return typeof value==='number'&&Number.isFinite(value)?new Date(value*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'暂无';}
export function syncFailureLabel(code:string|null|undefined){return ({source_session_expired:'数据库会话已过期，请重新登录后重试。',source_forbidden:'当前账号没有读取数据库反馈的权限。',source_query_rejected:'数据库拒绝了反馈查询，请检查查询权限。',source_unavailable:'数据库服务暂不可用，请稍后重试。',source_read_failed:'暂时无法连接数据库，已保留上次同步的数据。'} as Record<string,string>)[code||'']||'同步未完成，已保留上次数据。';}
export function FeedbackSyncStatus({sync,loading=false,canManage=false,local=false,onUpdated}:{sync?:AppFeedbackSync;loading?:boolean;dateBasis?:'created'|'feedback';canManage?:boolean;local?:boolean;onUpdated?():void}) {
 const [current,setCurrent]=useState(sync),[busy,setBusy]=useState(false),[error,setError]=useState(''),[uncertain,setUncertain]=useState(false);
 const control=useRef<AbortController>(),alive=useRef(true),epoch=useRef(0),submitting=useRef(false);
 useEffect(()=>{setCurrent(sync);},[sync]);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;epoch.current++;control.current?.abort();};},[]);
 const supported=current?.supported===true,allowed=supported&&sync?.supported===true&&sync.can_sync===true&&current?.can_sync===true;
 useEffect(()=>{if(!allowed||current?.state!=='running')return;const controller=new AbortController();let pending=false;const timer=setInterval(()=>{if(pending)return;pending=true;void feedbackApi.appSyncStatus(controller.signal).then(value=>{if(!controller.signal.aborted){setCurrent(value.sync);if(value.sync.state!=='running')onUpdated?.();}}).catch(failure=>{if(!controller.signal.aborted)setError(feedbackErrorMessage(failure));}).finally(()=>{pending=false;});},4000);return()=>{clearInterval(timer);controller.abort();};},[allowed,current?.state,onUpdated]);

 async function run(){if(!allowed||busy||submitting.current||current?.state==='running')return;submitting.current=true;const intent=++epoch.current;control.current?.abort();const controller=new AbortController();control.current=controller;setBusy(true);setError('');const active=()=>alive.current&&!controller.signal.aborted&&intent===epoch.current;try{const result=uncertain?await feedbackApi.appSyncStatus(controller.signal):await feedbackApi.syncApp(controller.signal);if(active()){setCurrent(result.sync);setUncertain(false);onUpdated?.();}}catch(failure){if(active()){setUncertain(true);try{const confirmed=await feedbackApi.appSyncStatus(controller.signal);if(active()){setCurrent(confirmed.sync);setUncertain(false);setError(confirmed.sync.state==='running'?'':feedbackErrorMessage(failure));onUpdated?.();}}catch{if(active())setError('同步状态暂未确认，请重新读取状态。');}}}finally{submitting.current=false;if(alive.current&&intent===epoch.current)setBusy(false);}}

 return <section className={'fb-app-sync fb-sync-compact'+(current?.state==='failed'?' is-failed':'')} aria-label="App 同步管理"><div className="fb-sync-line"><strong>{local&&!supported?'本地测试 · App 同步未启用':loading?'读取同步状态…':current?stateLabels[current.state]||'同步状态暂不可用':'App 同步状态暂不可用'}</strong>{supported&&<span>上次成功 {stamp(current?.last_success_at)}{current?.backfill_pending?' · 历史数据回填中':''}</span>}{allowed&&<button type="button" className="fb-button" disabled={busy||current?.state==='running'} onClick={()=>void run()}>{busy||current?.state==='running'?'同步中…':uncertain?'重新读取状态':error||current?.state==='failed'?'重试同步':'立即同步'}</button>}</div>{local&&supported&&<details><summary>同步说明</summary><p className="fb-sync-message">测试版打开并登录期间约每15分钟同步数据库反馈，并自动调用统一 AI 整理新增反馈；关闭后暂停。失败项保留，支持手动重试。</p></details>}{error&&<p className="fb-error" role="alert">{error}</p>}{current?.state==='failed'&&!error&&<p className="fb-sync-message">{syncFailureLabel(current.error_code)}</p>}</section>;
}
export function sourceGroupCounts(sources:Overview['sources']):{source_group:FeedbackSourceGroup;count:number|undefined}[] {
  if(!Array.isArray(sources))return[{source_group:'mobile_app',count:undefined},{source_group:'manual',count:undefined}];
  return [{source_group:'mobile_app',count:sources.filter(row=>row.source==='mobile_app').reduce((n,row)=>n+row.count,0)},
    {source_group:'manual',count:sources.filter(row=>row.source==='manual'||row.source==='chat_import').reduce((n,row)=>n+row.count,0)}];
}
export function FeedbackSourceDistribution({overview,onFilter}:{overview:Overview;onFilter(group:FeedbackSourceGroup):void}) {
  return <section className="fb-card fb-source-overview"><header><h2>反馈来源</h2><small>当前筛选范围的 Somnus 记录</small></header>
    <div className="fb-source-cards">{sourceGroupCounts(overview.sources).map(row=><button key={row.source_group} disabled={row.count===undefined} onClick={()=>onFilter(row.source_group)}><span>{sourceGroupLabels[row.source_group]}</span><strong>{row.count??'—'}</strong></button>)}</div>
    <p className="fb-muted">App反馈来自服务器自动同步；人工反馈包括原有文本 / 聊天导入。数量按已进入 Somnus 的记录计数，不能仅凭 0 条判断同步成功。</p>
  </section>;
}

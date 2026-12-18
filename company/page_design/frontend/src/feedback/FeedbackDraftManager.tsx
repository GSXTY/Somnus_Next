import {validateFeedbackDraftList} from './feedbackDraftList.mjs';
import {useEffect,useRef,useState} from 'react';
import {feedbackApi,feedbackErrorMessage} from './feedbackApi';
import {openExcelFeedbackBatch,openChatFeedbackDraft} from './feedbackNavigation';
import {useActionConfirmation} from '../shared/ActionConfirmation';
type Summary={kind:'chat'|'excel';id:string;version:number;status:string;title?:string;source:{filename?:string};total:number;counts:Record<string,number>;updated_at:number|null};
type Packet={draft_scope:string;items:Summary[];total:number;offset:number;limit:number};
const stamp=(value:number|null|undefined)=>{
 if(typeof value!=='number'||value<=0)return '';
 return new Date(value<1e12?value*1000:value).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
};
export function FeedbackDraftManager({scope,revision=0}:{scope:string;revision?:number}){
 const[view,setView]=useState<'active'|'history'>('active'),[offset,setOffset]=useState(0),[retry,setRetry]=useState(0),[packet,setPacket]=useState<Packet>(),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const epoch=useRef(0),control=useRef<AbortController>();
 const[busy,setBusy]=useState('');
 const confirm=useActionConfirmation(scope);
 useEffect(()=>{let ready=(window as any).__somnusGateState?.phase==='ready';const changed=()=>{const next=(window as any).__somnusGateState?.phase==='ready';if(!next){epoch.current++;control.current?.abort();setPacket(undefined);setLoading(false);}else if(!ready)setRetry(n=>n+1);ready=next;};window.addEventListener('somnus:gate-state',changed);return()=>window.removeEventListener('somnus:gate-state',changed);},[]);
 useEffect(()=>{const token=++epoch.current,abort=new AbortController();control.current=abort;setPacket(undefined);setError('');if(!scope){setLoading(false);return;}setLoading(true);void feedbackApi.feedbackDrafts({offset,limit:20,view},abort.signal).then((value:Packet)=>{if(abort.signal.aborted||token!==epoch.current)return;validateFeedbackDraftList(value,scope);if(offset>0&&offset>=value.total){setOffset(Math.max(0,Math.ceil(value.total/20)-1)*20);return;}setPacket(value);}).catch(failure=>{if(!abort.signal.aborted&&token===epoch.current)setError(feedbackErrorMessage(failure));}).finally(()=>{if(!abort.signal.aborted&&token===epoch.current)setLoading(false);});return()=>{epoch.current++;abort.abort();};},[scope,view,offset,retry,revision]);
 const current=Math.floor(offset/20)+1,pages=Math.max(1,Math.ceil((packet?.total||0)/20));
 /** Unsubmitted drafts can be dropped even when the batch already has committed feedback. */
 function discardable(row:Summary){return row.kind==='excel'&&view==='active'&&!(row.counts?.unknown>0)&&!(row.counts?.submitting>0)&&((row.counts?.prepared||0)+(row.counts?.rejected||0))>0}
 async function discard(row:Summary){
  if(busy)return;
  const pending=(row.counts?.prepared||0)+(row.counts?.rejected||0);
  await confirm({title:'丢弃未提交草稿',description:`将删除「${row.title||row.source.filename||'表格反馈批次'}」中 ${pending} 条尚未提交的草稿；已提交的 ${row.counts?.committed||0} 条反馈保持不变。原 Excel 文件不受影响。此操作不可撤销。`,confirmLabel:'丢弃草稿',danger:true,action:async({signal,isCurrent})=>{
   if(!isCurrent())return;
   setBusy(row.id);
   try{
    const result=await feedbackApi.discardExcelBatch(row.id,scope,signal);
    if(result.discarded!==true||result.batch_ref!==row.id)throw Error('草稿丢弃结果未确认，请刷新后核对。');
   }finally{if(isCurrent()){setBusy('');setRetry(n=>n+1);}}
  }}).catch(failure=>{if(failure&&failure.name!=='AbortError')setError(feedbackErrorMessage(failure));});
 }
 return <section className="fb-draft-manager" aria-label="本机账号草稿管理">
  <header className="fb-draft-head">
   <div><h2>草稿管理</h2><p className="fb-muted">保存在本机、仅当前账号可查看的会话单条草稿与表格批次。人工审核并明确确认后才成为正式反馈。</p></div>
   <button className="fb-button" disabled={loading||!scope} onClick={()=>setRetry(n=>n+1)}>刷新草稿</button>
  </header>
  <div className="fb-draft-tabs" role="tablist" aria-label="草稿状态">
   <button role="tab" aria-selected={view==='active'} aria-pressed={view==='active'} onClick={()=>{setView('active');setOffset(0);}}>待审核 / 待核对</button>
   <button role="tab" aria-selected={view==='history'} aria-pressed={view==='history'} onClick={()=>{setView('history');setOffset(0);}}>已提交历史</button>
   {packet&&<span className="fb-draft-count">共 {packet.total} 份</span>}
  </div>
  {!scope?<p className="fb-notice">正在确认当前账号，请稍后查看草稿。</p>:loading?<p className="fb-draft-state" role="status">正在读取本机草稿…</p>:error?<div role="alert" className="fb-error fb-draft-error"><p>{error}</p><button className="fb-button" onClick={()=>setRetry(n=>n+1)}>重新读取草稿</button></div>:packet&&!packet.items.length?<div className="fb-draft-empty"><strong>{view==='history'?'暂无已提交草稿记录':'暂无待审核草稿'}</strong><p>{view==='history'?'成功提交的反馈记录会显示在这里。':'Agent 保存单条或表格反馈草稿后会显示在这里。'}</p></div>:<ul className="fb-draft-list">{packet?.items.map(row=>{
    const pending=(row.counts?.prepared||0)+(row.counts?.rejected||0);
    return <li className="fb-draft-item" key={row.kind+':'+row.id}>
     <div className="fb-draft-main">
      <span className="fb-draft-kind" data-kind={row.kind}>{row.kind==='chat'?'单条':'表格'}</span>
      <div className="fb-draft-title">
       <strong>{row.title||(row.kind==='chat'?'未命名单条反馈':'未命名表格批次')}</strong>
       <p>{row.kind==='chat'?(row.status==='committed'?'会话单条反馈':'会话单条草稿'):row.source.filename||'表格反馈批次'}</p>
      </div>
     </div>
     <div className="fb-draft-status">
      {(row.counts?.committed||0)>0&&<span className="fb-chip fb-chip-ok">已提交 {row.counts.committed}</span>}
      {pending>0&&<span className="fb-chip fb-chip-wait">待审核 {pending}</span>}
      {(row.counts?.submitting||0)>0&&<span className="fb-chip fb-chip-info">正在提交 {row.counts.submitting}</span>}
      {(row.counts?.unknown||0)>0&&<span className="fb-chip fb-chip-warn">待核对 {row.counts.unknown}</span>}
      <span className="fb-draft-total">{row.total} 条</span><span className="fb-draft-time">{stamp(row.updated_at)||'时间未记录'}</span>
     </div>
     <div className="fb-draft-actions">
      <button className="fb-button" aria-label={'打开草稿 '+(row.kind==='chat'?'会话反馈':row.source.filename||'表格反馈')} onClick={()=>row.kind==='chat'?openChatFeedbackDraft(row.id):openExcelFeedbackBatch(row.id)}>{view==='history'?'查看记录':'打开审核'}</button>
      {discardable(row)&&<button className="fb-button fb-caution" disabled={busy===row.id} aria-label={'丢弃草稿 '+(row.title||row.source.filename||'表格反馈批次')} onClick={()=>void discard(row)}>{busy===row.id?'丢弃中…':'丢弃'}</button>}
     </div>
    </li>;
   })}</ul>}
  {packet&&packet.total>20&&<footer className="fb-pagination"><span>第 {current} / {pages} 页</span><button className="fb-button" disabled={loading||offset===0} onClick={()=>setOffset(n=>Math.max(0,n-20))}>上一页</button><button className="fb-button" disabled={loading||current>=pages} onClick={()=>setOffset(n=>n+20)}>下一页</button></footer>}
 </section>;
}

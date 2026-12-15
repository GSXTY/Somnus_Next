import {FeedbackWorkflowDialog} from './FeedbackWorkflowDialog';
import {useEffect,useRef,useState} from 'react';
import {classificationResultState} from './AppFeedbackClassificationTags';
import {AppServerError,appServerErrorText,moduleLabels,problemTypeLabels,serverAppFeedbackApi,serverServiceReason,
 type AppServerItem,type ClassificationReview} from './serverAppFeedbackApi';

export function classificationActions(item:AppServerItem,scope:string){
 const {state,job_version,attempts,review_state}=item.analysis;
 const manage=item.can_manage_classification===true&&/^[a-f0-9]{64}$/.test(scope)&&scope===item.viewer_scope&&/^[a-f0-9]{64}$/.test(item.source.source_hash||'');
 const probe=manage&&item.can_probe_queued_classification===true&&state==='queued'&&attempts===0;
 const retry=manage&&Number.isSafeInteger(job_version)&&Number.isSafeInteger(attempts)&&review_state!=='reviewed'
  &&(probe||((state==='failed'||state==='needs_review')&&attempts!==undefined&&attempts<2));
 return {manage,probe,retry,review:manage&&state!=='processing'};
}
type Props={item:AppServerItem;scope:string;onItem:(item:AppServerItem)=>void;onChanged:()=>void;onIdentityLost:()=>void;
 onBusy:(busy:boolean)=>void;onDirty:(dirty:boolean)=>void};
const scopeError=(error:unknown)=>error instanceof AppServerError&&(['settings_changed','not_authenticated','session_expired','desktop_login_required','unauthorized','forbidden'].includes(error.code)||[401,403].includes(error.status||0));
function initialReview(item:AppServerItem):ClassificationReview{
 const a=classificationResultState(item.analysis,item.source.source_hash)==='ready'?item.analysis:undefined;
 return {module:a?.module||'unknown',problem_type:a?.problem_type||'unknown',title:a?.title||'',summary:a?.summary||''};
}
export function ServerAppClassificationReview({item,scope,onItem,onChanged,onBusy,onDirty,onIdentityLost}:Props){
 const actions=classificationActions(item,scope);
 const [mode,setMode]=useState<'review'|'retry'|null>(null),[draft,setDraft]=useState(()=>initialReview(item));
 const [busy,setBusy]=useState(false),[needsRead,setNeedsRead]=useState(false),[message,setMessage]=useState('');
 const controller=useRef<AbortController|null>(null),base=useRef(item),firstField=useRef<HTMLSelectElement>(null),confirm=useRef<HTMLButtonElement>(null);
 useEffect(()=>()=>{controller.current?.abort();onBusy(false);onDirty(false);},[scope,item.id,onBusy,onDirty]);
 useEffect(()=>{if(mode==='review')firstField.current?.focus();if(mode==='retry')confirm.current?.focus();},[mode]);
 function open(next:'retry'|'review'){base.current=item;setDraft(initialReview(item));setMessage('');setMode(next);}
 const reviewDirty=mode==='review'&&JSON.stringify(draft)!==JSON.stringify(initialReview(base.current));
 useEffect(()=>{onDirty(reviewDirty);return()=>onDirty(false);},[reviewDirty,onDirty]);
 function edit<K extends keyof ClassificationReview>(field:K,value:ClassificationReview[K]){setDraft({...draft,[field]:value});}
 function cancel(){setMode(null);onDirty(false);setMessage('');}
 async function readBack(signal:AbortSignal){
  const current=await serverAppFeedbackApi.item(item.id,signal);
  signal.throwIfAborted();
  if(current.viewer_scope!==scope)throw new AppServerError('settings_changed','Viewer changed',409);
  onItem(current);return current;
 }
 function lock(){if(controller.current)return;const value=new AbortController();controller.current=value;setBusy(true);onBusy(true);return value;}
 function unlock(value:AbortController){if(!value.signal.aborted){controller.current=null;setBusy(false);onBusy(false);}}
 async function reload(){
  const request=lock();if(!request)return;
  try{await readBack(request.signal);setNeedsRead(false);cancel();setMessage('已读取最新分类。');onChanged();}
  catch(error){if(!request.signal.aborted){if(scopeError(error))onIdentityLost();else setMessage(appServerErrorText(error));}}
  finally{unlock(request);}
 }
 async function submit(){
  if(needsRead||!mode||!actions.manage)return;
  const snapshot=base.current;
  if(mode==='review'&&(!actions.review||!draft.title.trim()||!draft.summary.trim()))return;
  if(mode==='retry'&&!actions.retry)return;
  const request=lock();if(!request)return;
  let acknowledged=false;
  try{
   if(mode==='retry')await serverAppFeedbackApi.retry(item.id,scope,{expected_source_hash:snapshot.source.source_hash!,expected_job_version:snapshot.analysis.job_version!,acknowledge_possible_charge:true},request.signal);
   else await serverAppFeedbackApi.review(item.id,scope,{...draft,title:draft.title.trim(),summary:draft.summary.trim(),expected_source_hash:snapshot.source.source_hash!,expected_review_version:snapshot.review_version},request.signal);
   request.signal.throwIfAborted();acknowledged=true;onChanged();onDirty(false);setMode(null);
   await readBack(request.signal);
   setMessage(mode==='retry'?'已提交分类请求。':'已保存人工分类。');
  }catch(error){
   if(request.signal.aborted)return;
   if(scopeError(error)){onIdentityLost();return;}
   if(error instanceof AppServerError&&error.code==='invalid_review'){setMessage('请检查分类、标题和摘要后重新保存。');return;}
   setNeedsRead(true);
   const conflict=error instanceof AppServerError&&error.status===409;
   setMessage(conflict?'反馈或分类已经变化，请读取最新记录后再处理。':acknowledged?'服务器已接收，最新分类读取失败，请刷新核对。':'暂未确认提交结果，请读取最新记录核对。');
  }finally{unlock(request);}
 }
 if(!actions.manage)return null;
 return <section className="fb-detail-section fb-classification-review" aria-label="分类管理">
  <header><h3>分类管理</h3></header>
  {item.analysis.error_code&&<p className="fb-error">{serverServiceReason({error_code:item.analysis.error_code},'AI 服务')}</p>}
  {item.analysis.state==='processing'&&<p className="fb-muted">服务器正在分类，完成后可复核结果。</p>}
  {!mode&&!needsRead&&<div className="fb-inline">
   {actions.review&&<button type="button" className="fb-button" onClick={()=>open('review')}>人工复核分类</button>}
   {actions.retry&&<button type="button" className="fb-button" onClick={()=>open('retry')}>{actions.probe?'用这条验证分类':'重试 AI 分类'}</button>}
   {(item.analysis.state==='queued'||item.analysis.state==='processing')&&<button type="button" className="fb-button" disabled={busy} onClick={()=>void reload()}>刷新分类状态</button>}
  </div>}
  {mode==='review'&&<FeedbackWorkflowDialog title="复核分类结果" reference={item.source_id} busy={busy} dirty={reviewDirty} onClose={cancel} footer={close=><><button type="button" className="fb-button" disabled={busy} onClick={close}>取消</button><button type="submit" form={'classification-review-'+item.id} className="fb-button primary" disabled={busy||needsRead||!draft.title.trim()||!draft.summary.trim()}>保存复核结果</button></>}><form id={'classification-review-'+item.id} className="fb-classification-form" onSubmit={event=>{event.preventDefault();void submit();}}>
   <fieldset disabled={busy||needsRead}><legend>人工复核分类</legend>
    <div className="fb-inline"><label className="fb-field">涉及功能<select ref={firstField} value={draft.module} onChange={e=>edit('module',e.target.value as ClassificationReview['module'])}>
     {Object.entries(moduleLabels).filter(([key])=>key!=='unclassified').map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
     <label className="fb-field">问题性质<select value={draft.problem_type} onChange={e=>edit('problem_type',e.target.value as ClassificationReview['problem_type'])}>
     {Object.entries(problemTypeLabels).filter(([key])=>key!=='unclassified').map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label></div>
    <label className="fb-field">分类标题<input required maxLength={120} value={draft.title} onChange={e=>edit('title',e.target.value)}/></label>
    <label className="fb-field">问题摘要<textarea required maxLength={1200} rows={3} value={draft.summary} onChange={e=>edit('summary',e.target.value)}/></label>
</fieldset></form></FeedbackWorkflowDialog>}
  {mode==='retry'&&!needsRead&&<FeedbackWorkflowDialog title="重试分类" reference={item.source_id} busy={busy} onClose={cancel} footer={close=><><button type="button" className="fb-button" disabled={busy} onClick={close}>取消</button><button ref={confirm} type="button" className="fb-button primary" disabled={busy} onClick={()=>void submit()}>确认重试</button></>}><p>此操作将请求服务器重新分类，原始反馈内容保持不变。</p></FeedbackWorkflowDialog>}
  {(busy||message)&&<p role="status">{busy?'正在处理…':message}</p>}
  {needsRead&&<button type="button" className="fb-button" disabled={busy} onClick={()=>void reload()}>{mode==='review'?'放弃本次草稿并读取最新分类':'读取最新分类'}</button>}
 </section>;
}

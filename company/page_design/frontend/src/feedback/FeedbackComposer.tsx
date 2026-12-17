import {FeedbackOptionsNotice} from './FeedbackOptionsNotice';
import {feedbackChoiceValidation} from './feedbackOptionsState.mjs';
import {useActionConfirmation} from '../shared/ActionConfirmation';
import { useEffect, useRef, useState } from 'react';
import {seedChatFeedbackSession,applyAuthoritativeChatSnapshot,chatFeedbackSubmission,validateChatFeedbackDraft} from './feedbackChatDraft';
import type {ChatFeedbackDraft} from './feedbackApi';
import {FeedbackDialogFocus} from './FeedbackDialogFocus';
import {useFeedbackDraft} from './useFeedbackDraft';
import {draftBytes,FEEDBACK_DRAFT_LIMIT} from './feedbackDraftStorage';
import {packCreateDraft,restoreCreateDraft,type CreateSession} from './feedbackCreateDraft';
import { categoryLabels,businessIssueTypes, FeedbackError, feedbackApi, feedbackErrorMessage, type Assignee, type Category, type NewIssue, type Priority,type StructuredFeedback,type FeedbackOptions,type IssueStatus,statusOptions } from './feedbackApi';
import { feedbackIntentId, IMAGE_LIMIT, newUploadAttempt, submitWithImages, validateScreenshot, type DraftImage, type UploadAttempt } from './feedbackImages';
import {FeedbackTrackerFields,emptyStructuredFeedback,sharedPreviewFromDescription,prepareFeedbackSubmission} from './FeedbackTrackerFields';
type Fields = Omit<NewIssue,'client_id'>;
type Session=CreateSession;
export function manualWorkflowCreationSnapshot(body:Fields):Fields{const {notes,resolution,assignee_id,status,reason,resolved_at,closed_at,...sourceOnly}=body;return sourceOnly;}
export function feedbackRejectionEditable(code:string,issueId?:string){return !issueId&&['invalid_request','invalid_feedback_option','forbidden','request_too_large'].includes(code);}
export function recoverFeedbackDraft(session:Session){if(session.attempt.issueId)return false;session.snapshot=undefined;session.attempt=newUploadAttempt();session.reviewed=false;session.editableRejection=false;return true;}
let retained: Session|undefined;
function release(session: Session) { for(const image of session.images)URL.revokeObjectURL(image.url); }
function obtain(owner: string,chatDraft?:ChatFeedbackDraft) {
  if(retained?.owner!==owner) { if(retained)release(retained);retained=undefined; }
  if(!retained&&chatDraft)retained=seedChatFeedbackSession(owner,chatDraft);
  if(retained&&chatDraft)applyAuthoritativeChatSnapshot(retained,chatDraft);
  return retained ||= {owner,fields:{title:'',summary:'',category:'other',product:'',source:'manual',raw_text:'',priority:'P2',assignee_id:null},images:[],attempt:newUploadAttempt(),reviewed:false,tracker:emptyStructuredFeedback(),notes:'',resolution:'',previewReady:false};
}
export function FeedbackComposer({owner,people,onClose,onDone,structuredSupported=false,workflowSupported=false,handlingWorkflowSupported=false,options,optionsLoading=false,optionsError='',canManageOptions=false,onManageOptions,onRefreshOptions,draftScope='',reporterName=owner,chatDraft:initialChatDraft}:{chatDraft?:ChatFeedbackDraft;owner:string;people:Assignee[];onClose():void;onDone(id:string):Promise<void>;structuredSupported?:boolean;workflowSupported?:boolean;handlingWorkflowSupported?:boolean;options?:FeedbackOptions;optionsLoading?:boolean;optionsError?:string;canManageOptions?:boolean;onManageOptions?():void;draftScope?:string;onRefreshOptions?():Promise<void>;reporterName?:string}) {
  const [chatDraft,setChatDraft]=useState(initialChatDraft),[chatRefreshFailed,setChatRefreshFailed]=useState(false);
  const [session]=useState(()=>obtain(owner+(chatDraft?':'+chatDraft.draft_ref:''),chatDraft));const [,redraw]=useState(0);const [busy,setBusy]=useState(false),[error,setError]=useState(''),[drag,setDrag]=useState(false),[zoom,setZoom]=useState<DraftImage>(),[editableRejection,setEditableRejection]=useState(session.editableRejection===true);
  const confirm=useActionConfirmation(draftScope+':'+owner);
  const completeMode=true;
  const legacyProcessingDraft=handlingWorkflowSupported&&!session.attempt.issueId&&Boolean(session.notes||session.resolution||session.fields.assignee_id||session.fields.reason||session.fields.resolved_at||session.fields.closed_at||session.fields.status&&session.fields.status!=='new');
  const input=useRef<HTMLInputElement>(null),alive=useRef(true),queue=useRef(Promise.resolve()),submitting=useRef(false);
  const revision=useRef(0),serverDiscarded=useRef(false);
  const refresh=()=>{revision.current++;if(alive.current)redraw(value=>value+1);};
  const persistence=useFeedbackDraft({scope:draftScope,key:chatDraft?'ai-'+chatDraft.draft_ref:'create',value:packCreateDraft(session),discardDescription:chatDraft?'丢弃这份尚未提交的 AI 反馈草稿？本机未提交正文和截图将移除，不会创建反馈；可回到会话重新整理。已提交内容不会撤销。':undefined,beforeDiscard:chatDraft?async(signal)=>{if(serverDiscarded.current)return;try{await feedbackApi.discardChatDraft(chatDraft.draft_ref,draftScope,signal);if(!alive.current)throw Error('页面已关闭');serverDiscarded.current=true;}catch(failure){try{if(!signal?.aborted)await refreshChatConfirmation(signal,true);}catch{}throw failure;}}:undefined,empty:!session.tracker.description&&!session.images.length&&!session.snapshot&&!session.notes&&!session.resolution&&!session.fields.product&&!session.tracker.user_uid&&!session.tracker.customer_name&&!session.tracker.customer_tier&&!session.tracker.firmware_version&&!session.tracker.module&&!session.tracker.issue_type,onRestore:async(value,isCurrent)=>{if(chatDraft&&(value.attempt?.clientId!==chatDraft.client_id||value.fields?.ai_draft_ref!==chatDraft.draft_ref||value.fields?.expected_draft_scope!==chatDraft.draft_scope))throw Error('保存的草稿来源不一致，请重新打开');if(chatDraft?.status==='committed'&&(value.attempt?.issueId&&value.attempt.issueId!==chatDraft.issue_id||!value.snapshot))throw Error('截图续传草稿不匹配，请在反馈详情中查看已有结果');await restoreCreateDraft(session,value,isCurrent);if(isCurrent()){if(chatDraft){applyAuthoritativeChatSnapshot(session,chatDraft);if(chatDraft.status==='committed')session.attempt.issueId=chatDraft.issue_id;}setEditableRejection(session.editableRejection===true);refresh();}},onDiscard:()=>{for(const image of session.images)URL.revokeObjectURL(image.url);Object.assign(session,{fields:{title:'',summary:'',category:'other',product:'',source:'manual',raw_text:'',priority:'P2',assignee_id:null},images:[],attempt:newUploadAttempt(),snapshot:undefined,tracker:emptyStructuredFeedback(),notes:'',resolution:'',editableRejection:false,withdrawnBlocked:false});if(chatDraft){if(retained===session)retained=undefined;onClose();return;}setEditableRejection(false);refresh();}});
  const addState=useRef({blocked:persistence.blocked,scope:draftScope});addState.current={blocked:persistence.blocked,scope:draftScope};
  const locked=Boolean(session.snapshot);const draft=session.fields;
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  function field<K extends keyof Fields>(key:K,value:Fields[K]){if(locked||persistence.blocked)return;session.fields={...session.fields,[key]:value};session.reviewed=false;refresh();}
  function add(files:File[]){
    queue.current=queue.current.catch(()=>{}).then(async()=>{
      for(const file of files){
        const gateOwner=(window as any).__somnusGateState?.accountKey;
        if(!alive.current||session.snapshot||persistence.blocked)return;
        if(session.images.length>=IMAGE_LIMIT){setError('最多添加10张截图，请先移除部分图片。');break;}
        try{
          await validateScreenshot(file);if(!alive.current||session.snapshot||persistence.blocked)return;
          const url=URL.createObjectURL(file),image=new Image();
          const valid=await new Promise<boolean>(resolve=>{image.onload=()=>resolve(image.naturalWidth>0&&image.naturalHeight>0&&image.naturalWidth<=8192&&image.naturalHeight<=8192&&image.naturalWidth*image.naturalHeight<=12000000);image.onerror=()=>resolve(false);image.src=url;});
          if(!alive.current||session.snapshot||!valid){URL.revokeObjectURL(url);if(!valid&&alive.current)setError('无法解码所选图片，请选择有效截图。');continue;}
          if(draftBytes(packCreateDraft(session))+file.size>FEEDBACK_DRAFT_LIMIT&&!await confirm({title:'草稿超过保存上限',description:'添加后草稿将超过 30 MiB，无法保存以供重启恢复。取消会保留现有草稿，也可稍后移除截图。',confirmLabel:'仍然添加'})){URL.revokeObjectURL(url);continue;}
          if(!alive.current||session.snapshot||addState.current.blocked||addState.current.scope!==draftScope||(window as any).__somnusGateState&&((window as any).__somnusGateState.phase!=='ready'||(window as any).__somnusGateState.accountKey!==gateOwner)){URL.revokeObjectURL(url);return;}
          session.images.push({id:feedbackIntentId(),file,url});setError('');refresh();
        }catch(failure){if(alive.current)setError(feedbackErrorMessage(failure));}
      }
    });
  }
  const addRef=useRef(add);addRef.current=add;
  useEffect(()=>{
    const paste=(event:ClipboardEvent)=>{
      if(session.snapshot||submitting.current)return;
      const files=Array.from(event.clipboardData?.items||[]).filter(item=>item.kind==='file'&&item.type.startsWith('image/')).map(item=>item.getAsFile()).filter((file):file is File=>Boolean(file));
      if(files.length){event.preventDefault();addRef.current(files);}
    };
    document.addEventListener('paste',paste);return()=>document.removeEventListener('paste',paste);
  },[session]);
  function remove(index:number){if(locked)return;URL.revokeObjectURL(session.images[index].url);session.images.splice(index,1);refresh();}
  function move(index:number,delta:number){if(locked)return;const next=index+delta;if(next<0||next>=session.images.length)return;[session.images[index],session.images[next]]=[session.images[next],session.images[index]];refresh();}
  async function refreshChatConfirmation(signal?:AbortSignal,handled=false){if(!chatDraft)return;const latest=await feedbackApi.chatDraft(chatDraft.draft_ref,signal,handled);if(!alive.current)return;validateChatFeedbackDraft(latest,draftScope);if(latest.draft_ref!==chatDraft.draft_ref||latest.client_id!==chatDraft.client_id)throw Error('草稿提交身份已变化，请重新打开');setChatDraft(latest);applyAuthoritativeChatSnapshot(session,latest);if(latest.status!=='prepared')session.editableRejection=false;setEditableRejection(session.editableRejection===true);if(latest.status==='committed'&&latest.issue_id){session.attempt.issueId=latest.issue_id;session.editableRejection=false;setEditableRejection(false);}setChatRefreshFailed(false);refresh();}
  async function submit(){
    if(chatRefreshFailed){setError('请先重新读取提交状态，当前内容已保留');return;}
    if(chatDraft?.status==='committed'&&!session.attempt.issueId){setError('这份草稿已提交，请恢复原截图续传草稿或查看已有反馈');return;}
    if(session.withdrawnBlocked){setError('反馈已撤回，请在问题列表恢复后检查状态，再继续同一草稿。');return;}
    if(persistence.blocked){setError('请先恢复或丢弃已有草稿。');return;}
    if(submitting.current)return;submitting.current=true;setBusy(true);await queue.current;
    const reject=(message:string)=>{setError(message);setBusy(false);submitting.current=false;};
    if(!alive.current){submitting.current=false;return;}
    const hadSnapshot=Boolean(session.snapshot);let requestStarted=false;
    if(!session.snapshot){
      try{const choiceError=feedbackChoiceValidation(options,draft.product,session.tracker);if(choiceError)throw Error(choiceError);if(new TextEncoder().encode(draft.raw_text).length>256*1024)throw Error('原始聊天文本超过256KiB，请缩短后提交。');session.snapshot=prepareFeedbackSubmission(draft,session.tracker,{complete:completeMode,supported:structuredSupported&&workflowSupported,reviewed:true,previewReady:true,notes:session.notes,resolution:session.resolution});if(handlingWorkflowSupported){session.snapshot=manualWorkflowCreationSnapshot(session.snapshot);}if(chatDraft){validateChatFeedbackDraft(chatDraft,draftScope);session.snapshot=chatFeedbackSubmission(session.snapshot,chatDraft);session.attempt.clientId=chatDraft.client_id;}}
      catch(failure){reject(feedbackErrorMessage(failure));return;}
    }

    setBusy(true);setError('');refresh();
    try{
      await persistence.flush(packCreateDraft(session));
      requestStarted=true;
      const id=await submitWithImages(session.attempt,session.snapshot,session.images,{create:feedbackApi.create,upload:(id,image)=>feedbackApi.upload(id,image),active:()=>alive.current},async()=>{refresh();await persistence.flush(packCreateDraft(session));});
      if(!alive.current)return;
      try { await persistence.clear();await onDone(id);release(session);if(retained===session)retained=undefined; } catch { if(alive.current)setError('反馈和截图已保存，但页面刷新失败。请从问题列表查看 '+id+'，不要重复提交。'); }
    }catch(failure){if(!requestStarted&&!hadSnapshot&&!session.attempt.issueId){session.snapshot=undefined;refresh();}if(alive.current){setError(feedbackErrorMessage(failure));if(failure instanceof FeedbackError&&failure.code==='issue_withdrawn')session.withdrawnBlocked=true;session.editableRejection=failure instanceof FeedbackError&&feedbackRejectionEditable(failure.code,session.attempt.issueId);setEditableRejection(session.editableRejection);if(chatDraft&&requestStarted){try{await refreshChatConfirmation();await persistence.flush(packCreateDraft(session));}catch{if(alive.current){setChatRefreshFailed(true);setError('暂时无法确认提交状态，内容已锁定保留。请重新读取后继续，避免重复提交。');}}}}}
    finally{submitting.current=false;if(alive.current)setBusy(false);}
  }
  return <div className="fb-overlay fb-compose-overlay" role="presentation"><button type="button" tabIndex={-1} className="fb-backdrop" aria-label="收起新建反馈" onClick={onClose}/><section className="fb-drawer fb-drawer-create" role="dialog" aria-modal="true" aria-labelledby="feedback-create-title" tabIndex={-1}>
    <FeedbackDialogFocus onClose={onClose}/><header className="fb-drawer-head"><h2 id="feedback-create-title">新增反馈</h2><button type="button" data-dialog-initial-focus className="fb-close" aria-label="关闭新增反馈，保留草稿" onClick={onClose}>×</button></header>
    <div className="fb-drawer-body">
      {chatDraft&&<section className="fb-notice"><strong>AI 整理的反馈草稿</strong><p>请核对并编辑，点击提交后才会进入反馈列表。聊天图片不会自动附加，可在下方添加截图。</p>{chatDraft.warnings?.map((warning,index)=><p key={index}>{warning}</p>)}<details><summary>核对会话原文</summary><pre className="fb-source-text">{chatDraft.draft.raw_text}</pre></details></section>}
      {persistence.notice}
      {(!structuredSupported||!workflowSupported)&&<p className="fb-notice">当前服务尚未支持选项校验，请升级后保存。本次输入会保留。</p>}
      {structuredSupported&&workflowSupported&&!locked&&<FeedbackOptionsNotice options={options} loading={optionsLoading} error={optionsError} canManage={canManageOptions} disabled={busy||persistence.blocked} onRetry={onRefreshOptions} onManage={onManageOptions}/>}
      {completeMode&&<FeedbackTrackerFields options={options} value={session.tracker} reporter={reporterName} product={draft.product} notes={session.notes} resolution={session.resolution} disabled={busy||locked||persistence.blocked} onChange={value=>{session.tracker=value;session.reviewed=false;session.previewReady=false;refresh();}} onProduct={value=>field('product',value)} onNotes={value=>{session.notes=value;session.reviewed=false;refresh();}} onResolution={value=>{session.resolution=value;session.reviewed=false;refresh();}} onGenerate={()=>{session.fields={...session.fields,...sharedPreviewFromDescription(session.tracker.description,draft.product)};session.previewReady=true;session.reviewed=false;refresh();}}/>}

      {chatRefreshFailed&&<button type="button" className="fb-button" disabled={busy} onClick={async()=>{setBusy(true);try{await refreshChatConfirmation();await persistence.flush(packCreateDraft(session));setError('');}catch{if(alive.current)setError('仍无法读取提交状态，请稍后重试；当前内容已保留');}finally{if(alive.current)setBusy(false);}}}>重新读取提交状态</button>}
      {error&&<p className="fb-error" role="alert">{error}</p>}
      {session.attempt.issueId&&<p className="fb-notice" role="status">反馈已保存，{session.images.length-session.attempt.uploadedIds.size} 张截图待确认上传。继续重试将使用同一反馈与截图编号，不会重复新建。</p>}
      {session.withdrawnBlocked&&<p className="fb-notice">反馈已撤回，上传已暂停。请先从已撤回列表恢复；<button type="button" className="fb-button" disabled={busy} onClick={async()=>{if(!session.attempt.issueId)return;try{const result=await feedbackApi.issue(session.attempt.issueId);if(!alive.current)return;session.withdrawnBlocked=result.issue.withdrawn===true;setError(session.withdrawnBlocked?'反馈仍已撤回，请先恢复。':'');refresh();}catch(failure){if(alive.current)setError(feedbackErrorMessage(failure));}}}>检查是否已恢复</button></p>}
      {locked&&!session.attempt.issueId&&<p className="fb-notice">已固定本次提交快照。若请求中断，重试仍使用原提交编号；请勿另起重复记录。</p>}
      {editableRejection&&!chatRefreshFailed&&<button type="button" className="fb-button" disabled={busy} onClick={async()=>{if(!recoverFeedbackDraft(session))return;if(chatDraft)session.attempt.clientId=chatDraft.client_id;setEditableRejection(false);setError('');refresh();if(onRefreshOptions){setBusy(true);try{await onRefreshOptions();}catch(failure){if(alive.current){session.editableRejection=true;setEditableRejection(true);setError(feedbackErrorMessage(failure));}}finally{if(alive.current)setBusy(false);}}}}>刷新选项并继续编辑（保留描述和截图）</button>}
      {locked&&!chatDraft&&<button type="button" className="fb-button" disabled={busy} onClick={async()=>{await confirm({title:'结束本次提交',description:'仅结束本机草稿。服务器已保存的反馈、已上传截图和可能在途的请求不会撤销；请先在列表核对，避免重复提交。',confirmLabel:'结束本次提交',action:async({signal,isCurrent})=>{await persistence.clear({signal,errorHandled:true});if(!isCurrent())return;release(session);if(retained===session)retained=undefined;onClose();}});}}>结束本次提交，保留已保存内容</button>}
      {handlingWorkflowSupported&&<section className="fb-form-section"><h3>优先级</h3><label className="fb-field">优先级<select value={draft.priority} disabled={busy||locked||persistence.blocked} onChange={e=>field('priority',e.target.value as Priority)}>{['P0','P1','P2','P3'].map(value=><option key={value}>{value}</option>)}</select></label><small>由提交者选择，默认 P2 普通；提交后由负责人或管理员调整。</small></section>}
      {handlingWorkflowSupported?<section className="fb-form-section"><h3>处理方式</h3><p className="fb-muted">新反馈登记为“待处理”。保存后可在列表中直接调整处理状态和负责人。</p>{legacyProcessingDraft&&<div className="fb-notice"><p>旧草稿包含处理状态或结果。内容已保留；请先复制所需资料，保存反馈后通过处理面板继续。</p>{session.notes&&<p className="fb-text">旧跟进草稿：{session.notes}</p>}{session.resolution&&<p className="fb-text">旧解决草稿：{session.resolution}</p>}{session.fields.reason&&<p className="fb-text">旧原因草稿：{session.fields.reason}</p>}<p>旧状态：{session.fields.status||'待处理'} · 原负责人：{session.fields.assignee_id||'未分配'}</p>{!locked&&<button type="button" className="fb-button" onClick={()=>{session.notes='';session.resolution='';const {status,reason,resolved_at,closed_at,assignee_id,...sourceFields}=session.fields;session.fields=sourceFields;refresh();}}>仅清除草稿处理字段，保留原文与截图</button>}</div>}</section>:<>      <section className="fb-form-section"><h3>处理信息</h3>      <div className="fb-form-row"><label className="fb-field">优先级<select value={draft.priority} disabled={busy||locked||persistence.blocked} onChange={e=>field('priority',e.target.value as Priority)}>{['P0','P1','P2','P3'].map(value=><option key={value}>{value}</option>)}</select></label><label className="fb-field">负责人<select value={draft.assignee_id||''} disabled={busy||locked||persistence.blocked} onChange={e=>field('assignee_id',e.target.value||null)}><option value="">待分配</option>{people.map(person=><option key={person.id} value={person.id}>{person.display_name||person.username}</option>)}</select></label></div>
      {completeMode&&<div className="fb-form-row"><label className="fb-field">初始处理状态<select value={draft.status||'new'} disabled={busy||locked||persistence.blocked} onChange={e=>field('status',e.target.value as IssueStatus)}>{statusOptions(true).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><small>已解决不推断历史解决日期；关闭与解决分开统计。</small></div>}
      {completeMode&&(draft.status==='resolved'||draft.status==='closed')&&<label className="fb-field">{draft.status==='resolved'?'实际解决日期':'实际关闭日期'}（可留空，未知不推断）<input type="date" disabled={busy||locked||persistence.blocked} value={(()=>{const stamp=draft.status==='resolved'?draft.resolved_at:draft.closed_at;return stamp?new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date(stamp*1000)):'';})()} onChange={e=>field(draft.status==='resolved'?'resolved_at':'closed_at',e.target.value?Date.parse(e.target.value+'T00:00:00+08:00')/1000:null)}/><small>按北京时间记录已确认日期；留空不会用录入日期补齐。</small></label>}
      {completeMode&&(draft.status==='deferred'||draft.status==='closed')&&<label className="fb-field">状态原因（团队可见，必填）<textarea rows={2} maxLength={1000} value={draft.reason||''} disabled={busy||locked||persistence.blocked} onChange={e=>field('reason',e.target.value)}/></label>}
<div className="fb-form-row"><label className="fb-field">处理备注<textarea rows={2} maxLength={4000} value={session.notes} disabled={busy||locked||persistence.blocked} onChange={e=>{session.notes=e.target.value;refresh();}}/></label><label className="fb-field">解决方案<textarea rows={2} maxLength={4000} value={session.resolution} disabled={busy||locked||persistence.blocked} onChange={e=>{session.resolution=e.target.value;refresh();}}/></label></div></section>
</>}
      <section className="fb-form-section fb-screenshot-section"><header><h3>截图</h3><span>{session.images.length}/10</span></header>
      <div className={'fb-upload'+(drag?' is-over':'')} tabIndex={0} onDragOver={event=>{event.preventDefault();if(!locked)setDrag(true);}} onDragLeave={()=>setDrag(false)} onDrop={event=>{event.preventDefault();setDrag(false);if(!locked)add(Array.from(event.dataTransfer.files));}}>
        <p>粘贴或拖入截图，也可选择文件。</p>
        <button type="button" className="fb-button" disabled={busy||locked||persistence.blocked} onClick={()=>input.current?.click()}>＋ 选择图片</button><small>PNG / JPEG / WebP · 最多10张 · 每张≤5MiB · 提交前只在本机预览</small>
        <input ref={input} type="file" hidden multiple accept="image/png,image/jpeg,image/webp" aria-label="选择反馈截图" onChange={event=>{const files=Array.from(event.target.files||[]);event.target.value='';if(!locked)add(files);}}/>
      </div>
      {!!session.images.length&&<><p className="fb-muted">已添加 {session.images.length}/10 张 · 点击放大，上传将按当前顺序进行</p><div className="fb-thumbnails">{session.images.map((image,index)=><article key={image.id}><button type="button" className="fb-thumb-image" onClick={()=>setZoom(image)}><img src={image.url} alt={'第'+(index+1)+'张截图本机预览'}/></button><p title={image.file.name}>{index+1}. {image.file.name}</p><footer><small>{Math.ceil(image.file.size/1024)}KiB {session.attempt.uploadedIds.has(image.id)?'· 已确认上传':''}</small><span><button type="button" disabled={locked||index===0} aria-label="上移截图" onClick={()=>move(index,-1)}>↑</button><button type="button" disabled={locked||index===session.images.length-1} aria-label="下移截图" onClick={()=>move(index,1)}>↓</button><button type="button" disabled={locked} aria-label="移除截图" onClick={()=>remove(index)}>×</button></span></footer></article>)}</div></>}
      </section>

      {locked&&<p className="fb-muted">提交快照已锁定，不能修改字段或图片顺序。收起窗口仅保留本次草稿，不会撤销已保存的服务器反馈；重新打开新建可继续重试。</p>}
    </div><footer className="fb-drawer-foot">{!locked&&<button type="button" className="fb-link" disabled={busy||persistence.blocked} onClick={()=>{void persistence.discard();}}>丢弃草稿</button>}<small>{busy?'处理中，关闭后可继续':''}</small><div><button type="button" className="fb-button" onClick={onClose}>收起</button><button type="button" className="fb-button primary" disabled={busy||legacyProcessingDraft||chatRefreshFailed||persistence.blocked||session.withdrawnBlocked||(!locked&&completeMode&&(!structuredSupported||!workflowSupported||optionsLoading||Boolean(feedbackChoiceValidation(options,draft.product,session.tracker))))} onClick={()=>void submit()}>{completeMode&&(!structuredSupported||!workflowSupported)?'服务待升级，完整字段暂不能提交':busy?'正在提交…':session.withdrawnBlocked?'已撤回，上传暂停':session.attempt.issueId?'继续上传截图':locked?'重试本次提交':'确认提交反馈'}</button></div></footer>
  </section>{zoom&&<div className="fb-lightbox" role="dialog" aria-modal="true" tabIndex={-1} aria-label="本机截图放大预览"><FeedbackDialogFocus onClose={()=>setZoom(undefined)}/><button type="button" aria-label="关闭截图" onClick={()=>setZoom(undefined)}>×</button><img src={zoom.url} alt="本机截图预览"/><p>反馈截图 · 团队共享</p></div>}</div>;
}

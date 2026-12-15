import {useEffect,useRef,useState} from 'react';
import {categoryLabels,feedbackApi,feedbackErrorMessage,type AiDraft,type AiDraftResult,type AiStatus} from './feedbackApi';
import type {DraftImage} from './feedbackImages';

export const AI_IMAGE_BYTES=2*1024*1024;
export function defaultAiImages(images:DraftImage[]){return images.filter(image=>image.file.size<=AI_IMAGE_BYTES).slice(0,4).map(image=>image.id);}
export async function aiImagePayload(images:DraftImage[],signal:AbortSignal){
 if(images.length>4)throw Error('AI整理最多选择4张图片');
 return Promise.all(images.map(async image=>{
  if(image.file.size>AI_IMAGE_BYTES||!['image/png','image/jpeg','image/webp'].includes(image.file.type))throw Error('AI图片须为PNG/JPEG/WebP，单张不超过2MiB');
  signal.throwIfAborted();const bytes=new Uint8Array(await image.file.arrayBuffer());signal.throwIfAborted();
  let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return {mime:image.file.type,data_base64:btoa(binary)};
 }));
}
export function checkedAiResult(value:AiDraftResult):AiDraftResult{
 const draft=value?.draft;
 if(!draft||typeof draft.title!=='string'||!draft.title.trim()||draft.title.length>120||typeof draft.summary!=='string'||!draft.summary.trim()||draft.summary.length>1200||typeof draft.product!=='string'||draft.product.length>80||!['product','bug','service','feature','other'].includes(draft.category)||!value.profile||typeof value.profile.label!=='string'||!Array.isArray(value.warnings)||!value.warnings.every(item=>typeof item==='string'))throw Error('AI返回的草稿格式不完整，请重试或手动填写');
 return value;
}
export function FeedbackAiDraft({owner,revision,images,rawText,title,product,disabled,isCurrent,onApply}:{owner:string;revision:number;images:DraftImage[];rawText:string;title:string;product:string;disabled:boolean;isCurrent(revision:number):boolean;onApply(draft:AiDraft):void}){
 const [statusRecord,setStatusRecord]=useState<{owner:string;value:AiStatus}>(),[statusError,setStatusError]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[resultRecord,setResultRecord]=useState<{owner:string;revision:number;value:AiDraftResult}>(),[selected,setSelected]=useState<string[]>(()=>defaultAiImages(images)),[choice,setChoice]=useState('');
 const status=statusRecord?.owner===owner?statusRecord.value:undefined;
 const result=resultRecord?.owner===owner&&resultRecord.revision===revision?resultRecord.value:undefined;
 const setResult=(value:AiDraftResult|undefined)=>setResultRecord(value?{owner,revision,value}:undefined);
 const setStatus=(value:AiStatus|undefined)=>setStatusRecord(value?{owner,value}:undefined);
 const ownerRef=useRef(owner),statusEpoch=useRef(0),statusControl=useRef<AbortController>();ownerRef.current=owner;
 const active=useRef(true),epoch=useRef(0),control=useRef<AbortController>(),timer=useRef<ReturnType<typeof setTimeout>>(),manualSelection=useRef(false);
 const imageKey=images.map(image=>image.id).join('|');
 function invalidate(){epoch.current++;control.current?.abort();clearTimeout(timer.current);setBusy(false);setResult(undefined);}
 useEffect(()=>{active.current=true;return()=>{active.current=false;epoch.current++;statusEpoch.current++;statusControl.current?.abort();control.current?.abort();clearTimeout(timer.current);};},[]);
 useEffect(()=>{invalidate();setError('');if(!manualSelection.current)setSelected(status?.active_profile?.vision===false?[]:defaultAiImages(images));else setSelected(current=>current.filter(id=>images.some(image=>image.id===id)));},[owner,revision,imageKey,disabled,status?.active_profile?.vision]);
 useEffect(()=>{setStatus(undefined);setStatusError('');void reloadStatus();return()=>{statusEpoch.current++;statusControl.current?.abort();};},[owner]);
 async function reloadStatus(){const token=++statusEpoch.current,abort=new AbortController();statusControl.current?.abort();statusControl.current=abort;setStatusError('');try{const value=await feedbackApi.aiStatus(abort.signal);if(active.current&&ownerRef.current===owner&&statusEpoch.current===token&&!abort.signal.aborted){setStatus(value);setChoice(value.active_profile?.id||'');}}catch(failure){if(active.current&&ownerRef.current===owner&&statusEpoch.current===token&&!abort.signal.aborted)setStatusError(feedbackErrorMessage(failure));}}
 async function switchProfile(){statusEpoch.current++;statusControl.current?.abort();invalidate();setError('');const token=++epoch.current,abort=new AbortController();control.current=abort;setBusy(true);try{const value=await feedbackApi.aiProfile(choice,abort.signal);if(active.current&&ownerRef.current===owner&&epoch.current===token){setStatus(value);if(!value.active_profile?.vision)setSelected([]);}}catch(failure){if(active.current&&ownerRef.current===owner&&epoch.current===token)setError(feedbackErrorMessage(failure));}finally{if(active.current&&ownerRef.current===owner&&epoch.current===token)setBusy(false);}}
 async function generate(){
  invalidate();setError('');if(!status?.enabled||!status.active_profile){setError('服务器未配置可用AI，请继续手动填写或联系管理员');return;}
  if(rawText.length>100000){setError('AI整理文本不能超过100000个字符，请缩短后重试');return;}
  const chosen=images.filter(image=>selected.includes(image.id));
  if(chosen.length&&!status.active_profile.vision){setError('当前模型不支持图片，请选择仅文本或联系管理员切换模型');return;}
  if(!rawText.trim()&&!chosen.length){setError('请先填写原文或选择图片；标题仅用于提供上下文');return;}
  const token=++epoch.current,abort=new AbortController();control.current=abort;setBusy(true);
  timer.current=setTimeout(()=>{if(active.current&&ownerRef.current===owner&&epoch.current===token){invalidate();setError('AI整理超时，未自动重试；可手动再次整理');}},150000);
  try{const encoded=await aiImagePayload(chosen,abort.signal);if(!isCurrent(revision))return;const value=checkedAiResult(await feedbackApi.aiDraft({raw_text:rawText,title,product,images:encoded},abort.signal));if(active.current&&ownerRef.current===owner&&epoch.current===token&&!abort.signal.aborted&&!disabled&&isCurrent(revision))setResult(value);}
  catch(failure){if(active.current&&ownerRef.current===owner&&epoch.current===token&&!abort.signal.aborted)setError(feedbackErrorMessage(failure));}
  finally{if(active.current&&ownerRef.current===owner&&epoch.current===token){clearTimeout(timer.current);setBusy(false);}}
 }
 return <section className="fb-ai" aria-label="AI整理草稿"><header><div><h3>AI整理草稿</h3><p>可选功能，手动填写始终可用。</p></div><span>{status?.enabled?status.active_profile?.label||'暂不可用':'未启用'}</span></header>
  <p className="fb-ai-disclosure">点击“AI整理”会将本次原文、标题、产品及勾选图片发送到公司服务器，再交由所选模型服务商处理。不会自动发布反馈；请勿发送不必要的敏感信息。</p>
  {statusError&&<p className="fb-error" role="alert">AI暂不可用：{statusError} <button className="fb-button" disabled={busy} onClick={()=>void reloadStatus()}>重新检查</button></p>}
  {status&&!status.enabled&&<p className="fb-muted">服务器尚未配置可用AI，可继续手动填写。</p>}
  {images.length>0&&<fieldset disabled={busy||disabled||!status?.active_profile?.vision}><legend>本次发送的图片（最多4张，每张≤2MiB）</legend>{images.map((image,index)=><label className="fb-ai-image-choice" key={image.id}><input type="checkbox" checked={selected.includes(image.id)} disabled={image.file.size>AI_IMAGE_BYTES||(!selected.includes(image.id)&&selected.length>=4)} onChange={event=>{invalidate();manualSelection.current=true;setSelected(current=>event.target.checked?[...current,image.id]:current.filter(id=>id!==image.id));}}/><span>第{index+1}张 · {image.file.name}</span><small>{image.file.size>AI_IMAGE_BYTES?'超过AI单图限制，未发送':selected.includes(image.id)?'已选':'未选'}</small></label>)}</fieldset>}
  {!!images.length&&<p className="fb-muted">本次选择{selected.length}/{images.length}张；未勾选图片不会发送。{!status?.active_profile?.vision?'当前模型不支持图片。':''} <button type="button" className="fb-link" disabled={busy||disabled} onClick={()=>{invalidate();manualSelection.current=true;setSelected([]);}}>仅使用文本</button></p>}
  {status&&status.profiles.length>0&&<details><summary>管理员：团队AI模型</summary><p className="fb-muted">切换将影响全体成员的后续整理请求。</p><label className="fb-field">统一模型<select value={choice} disabled={busy||disabled} onChange={event=>{invalidate();setChoice(event.target.value);}}><option value="" disabled>选择模型</option>{status.profiles.map(profile=><option key={profile.id} value={profile.id}>{profile.label} · {profile.model}{profile.vision?' · 支持图片':''}</option>)}</select></label><button className="fb-button" disabled={busy||disabled||!choice||choice===status.active_profile?.id} onClick={()=>void switchProfile()}>设为团队模型</button></details>}
  {error&&<p className="fb-error" role="alert">{error}</p>}
  <div className="fb-ai-actions"><button className="fb-button" disabled={busy||disabled||!status?.enabled} onClick={()=>void generate()}>{busy?'正在整理…':'AI整理'}</button>{busy&&<button className="fb-button" onClick={()=>{invalidate();setError('已取消本次整理；已发送的请求可能仍由服务商处理，返回结果不会应用。');}}>取消整理</button>}</div>
  {result&&<section className="fb-ai-result" aria-label="AI草稿审阅"><h4>待审阅草稿</h4><p className="fb-muted">{result.profile.label} · {result.profile.model} · AI内容需人工核对</p><dl><dt>标题</dt><dd>{result.draft.title}</dd><dt>公开摘要</dt><dd>{result.draft.summary}</dd><dt>产品 / 分类</dt><dd>{result.draft.product||'未指定'} / {categoryLabels[result.draft.category]}</dd></dl>{result.warnings.map((warning,index)=><p className="fb-notice" key={index}>{warning}</p>)}<div className="fb-ai-actions"><button className="fb-button primary" disabled={disabled} onClick={()=>{if(isCurrent(revision))onApply(result.draft);invalidate();}}>应用到表单</button><button className="fb-button" onClick={()=>invalidate()}>放弃草稿</button></div><p className="fb-muted">应用仅更新标题、摘要、产品与分类；之后仍需审核公开内容并手动提交。</p></section>}
 </section>;
}

import {AppFeedbackPresentationTags,feedbackSourceText,hasCurrentChineseSummary} from './appFeedbackPresentation';

import {useAppUserContexts,contextualFeedbackItem,userContextReadMessage} from './useAppUserContexts';
import {AppFeedbackUserContextCards} from './AppFeedbackUserContext';
import {FeedbackDetailRail} from './FeedbackDetailRail';
import {FeedbackDirectHandling} from './FeedbackDirectHandling';
import type {HandlingActor} from './appHandlingTypes';
import {FeedbackWorkflowDialog} from './FeedbackWorkflowDialog';
import {ServerAppClassificationReview} from './ServerAppClassificationReview';
import {AppFeedbackClassificationTags,classificationResultState} from './AppFeedbackClassificationTags';
import {workflowAvailable} from './appHandlingTypes';
import {FeedbackDetailSummary} from './FeedbackDetailSummary';
import {AppHandlingPanel} from './AppHandlingPanel';
import {useEffect,useRef,useState} from 'react';
import {FeedbackDialogFocus} from './FeedbackDialogFocus';
import {AppServerError,analysisStateLabels,appServerErrorText,moduleLabels,problemTypeLabels,serverAppFeedbackApi,type AppServerItem,type AppServerAttachment} from './serverAppFeedbackApi';
export function serverAppTime(value?:string|number|null){
 if(value===null||value===undefined||value==='')return '时间未知';
 if(typeof value==='string'&&!/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)){
  const match=/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/.exec(value);
  if(!match)return '时间未知';
  const [,y,m,d,h,minute]=match,date=new Date(Date.UTC(+y,+m-1,+d));
  if(date.getUTCFullYear()!==+y||date.getUTCMonth()!==+m-1||date.getUTCDate()!==+d||h!==undefined&&(+h>23||+minute>59))return '时间未知';
  return `${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}`+(h===undefined?'（时间未知）':` ${h.padStart(2,'0')}:${minute}`);
 }
 const date=new Date(typeof value==='number'?value*1000:value);if(!Number.isFinite(date.getTime()))return '时间未知';
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date),part=(type:string)=>parts.find(p=>p.type===type)?.value||'';
 return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}
export function serverAppDate(value?:string|number|null){
 if(value===null||value===undefined||value==='')return '\u65e5\u671f\u672a\u77e5';
 if(typeof value==='string'&&!/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)){
  const match=/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(value);
  if(!match)return '\u65e5\u671f\u672a\u77e5';
  const [,y,m,d]=match,date=new Date(Date.UTC(+y,+m-1,+d));
  return date.getUTCFullYear()===+y&&date.getUTCMonth()===+m-1&&date.getUTCDate()===+d?`${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}`:'\u65e5\u671f\u672a\u77e5';
 }
 const date=new Date(typeof value==='number'?value*1000:value);
 if(!Number.isFinite(date.getTime()))return '\u65e5\u671f\u672a\u77e5';
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
 const part=(type:string)=>parts.find(p=>p.type===type)?.value||'';
 return `${part('year')}-${part('month')}-${part('day')}`;
}
type ImageState=AppServerAttachment&{url?:string;error?:string};
export function ServerAppOriginal({item,observedRevision}:{item:AppServerItem;observedRevision?:string}){return <section className="fb-detail-section fb-detail-description"><header><h3>用户原始反馈</h3><span className="fb-muted">完整原文</span></header>{typeof item.source.content==='string'?<p className="fb-text fb-server-original">{feedbackSourceText(item.source.content)}</p>:<p className="fb-error">服务器未返回完整原文，不能以 AI 摘要代替。</p>}<AppFeedbackPresentationTags item={item}/><AppFeedbackClassificationTags analysis={item.analysis} sourceHash={item.source.source_hash} observedRevision={observedRevision}/></section>;}

export function ServerAppAnalysis({item,sourceRevision}:{item:AppServerItem;sourceRevision?:string}){
 const a=item.analysis,sourceText=item.source.content||'',evidence=a.evidence?.filter(part=>typeof part.text==='string'&&part.text.length>0&&sourceText.includes(part.text))||[],state=classificationResultState(a,item.source.source_hash,sourceRevision),verified=state==='ready',revisionMismatch=state==='stale',human=verified&&a.method==='human_review';
 return <details className="fb-detail-section fb-server-analysis"><summary aria-label={human?'人工复核结果，可展开或收起':'分类说明与 AI 摘要，可展开或收起'}><strong>{human?'人工复核结果':'分类说明与 AI 摘要'}</strong><span className={'fb-pill '+state}>{state==='unverified'?'待核验':analysisStateLabels[state]}</span><span className="fb-server-analysis-toggle" aria-hidden="true"><span className="fb-when-closed">展开</span><span className="fb-when-open">收起</span><i/></span></summary><div className="fb-server-analysis-body">{hasCurrentChineseSummary(item,sourceRevision)&&<p className="fb-muted">服务器已将摘要译为中文，原始分析保留。</p>}<p className="fb-muted">以下为服务器分析结果，与用户原文分开保存。</p>{verified&&a.method==='reused'&&<p className="fb-muted">沿用同文分析，本次未重新调用模型。</p>}{revisionMismatch&&<p className="fb-error">原反馈版本已变化，需要重新分析或复核。</p>}
 {verified&&a.title&&<><h4>{a.method==='human_review'?'复核标题':hasCurrentChineseSummary(item,sourceRevision)?'AI 中文标题':'AI 标题'}</h4><p className="fb-text">{a.title}</p></>}{verified&&a.summary&&<><h4>{a.method==='human_review'?'复核摘要':hasCurrentChineseSummary(item,sourceRevision)?'AI 中文摘要':'AI 摘要'}</h4><p className="fb-text">{a.summary}</p></>}
 {verified&&(a.module||a.problem_type)&&<dl className="fb-detail-meta"><div><dt>涉及功能</dt><dd>{moduleLabels[a.module||'unknown']}</dd></div><div><dt>问题性质</dt><dd>{problemTypeLabels[a.problem_type||'unknown']}</dd></div></dl>}
 {state==='unverified'&&<p className="fb-muted">服务器尚未核验原文与分类结果的版本。</p>}{(!verified||(!a.title&&!a.summary))&&state!=='unverified'&&!revisionMismatch&&<p className="fb-muted">{a.state==='failed'?'本条分析未成功，原始反馈仍可正常查看。':a.state==='queued'?'等待服务器分析。':a.state==='processing'?'服务器正在分析。':'暂无可展示的有效分析内容。'}</p>}
 <h4>原文依据</h4>{verified&&evidence.length?<div className="fb-server-evidence">{evidence.map((part,index)=><blockquote key={index}>{part.text}</blockquote>)}</div>:<p className="fb-muted">{revisionMismatch?'原文版本不一致，暂不展示旧版本证据。':'服务器尚未提供可定位到当前原文的证据片段。'}</p>}
 <dl className="fb-detail-meta"><div><dt>分析时间</dt><dd>{serverAppTime(a.generated_at)}</dd></div><div><dt>复核状态</dt><dd>{['approved','reviewed'].includes(a.review_state||'')?'已复核':a.review_state==='rejected'?'已退回':'未复核'}</dd></div></dl>
 <details><summary>分析记录</summary><p className="fb-muted">结果编号：{a.result_id||'尚未生成'}</p><p className="fb-muted">来源版本：{a.source_hash||'未提供'}</p>{a.method&&<p className="fb-muted">分析方法：{({server_ai:'服务器 AI 分析',human_review:'人工复核',reused:'沿用同文分析'} as Record<string,string>)[a.method]||'服务器处理'}</p>}{a.origin_result_id&&<p className="fb-muted">原分析记录：{a.origin_result_id}</p>}</details></div></details>;
}
export function ServerAppFeedbackDetail({id,onClose,viewerScope='unavailable',onChanged}:{id:string;onClose():void;viewerScope?:string;onChanged?():void}){
 const closePrompt=useRef<HTMLDivElement>(null);
 const [footerTarget,setFooterTarget]=useState<HTMLDivElement|null>(null),[handlingBusy,setHandlingBusy]=useState(false),[handlingDirty,setDirty]=useState(false),[reviewDirty,setReviewDirty]=useState(false),[reviewBusy,setReviewBusy]=useState(false),[revisionReload,setRevisionReload]=useState(0),[contextRefresh,setContextRefresh]=useState(0),[closing,setClosing]=useState(false);
 useEffect(()=>{if(closing){closePrompt.current?.focus();closePrompt.current?.scrollIntoView({block:'nearest'});}},[closing]);
 const dirty=handlingDirty||reviewDirty,busy=handlingBusy||reviewBusy;
 const close=()=>{if(busy)return;if(dirty)setClosing(true);else onClose();};
 useEffect(()=>{const guard=(event:BeforeUnloadEvent)=>{if(dirty){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',guard);return()=>window.removeEventListener('beforeunload',guard);},[dirty]);
 const [people,setPeople]=useState<HandlingActor[]|undefined>(),[peopleError,setPeopleError]=useState('');
 const [item,setItem]=useState<AppServerItem>(),[error,setError]=useState(''),[images,setImages]=useState<ImageState[]>([]),[loading,setLoading]=useState(true),[imageLoading,setImageLoading]=useState(false),[imageError,setImageError]=useState(''),[revision,setRevision]=useState<string>(),[zoom,setZoom]=useState<ImageState>();
 const contexts=useAppUserContexts(item?[item]:undefined,item?.viewer_scope&&item.viewer_scope===viewerScope?viewerScope:'',JSON.stringify(['detail',id,viewerScope,revisionReload,contextRefresh]),revisionReload,()=>onClose());
 useEffect(()=>{setPeople(undefined);setPeopleError('');if(item?.direct_workflow_version!==1)return;const control=new AbortController();void serverAppFeedbackApi.assignees(control.signal).then(value=>{if(!control.signal.aborted)setPeople(value.items.filter(person=>person.active===true));}).catch(error=>{if(control.signal.aborted)return;if(error instanceof AppServerError&&([401,403].includes(error.status||0)||['settings_changed','session_expired','not_authenticated'].includes(error.code)))onClose();else setPeopleError('负责人名单暂未读取。');});return()=>control.abort();},[item?.id,item?.viewer_scope,item?.direct_workflow_version]);
 useEffect(()=>{if(item?.viewer_scope&&viewerScope!=='unavailable'&&item.viewer_scope!==viewerScope)onClose();},[item?.viewer_scope,viewerScope]);
 useEffect(()=>{const control=new AbortController(),urls:string[]=[];setItem(undefined);setImages([]);setZoom(undefined);setError('');setImageError('');setRevision(undefined);setLoading(true);
 void serverAppFeedbackApi.item(id,control.signal).then(value=>{if(!control.signal.aborted&&value.id===id)setItem(value);}).catch(failure=>{if(!control.signal.aborted)setError(appServerErrorText(failure));}).finally(()=>{if(!control.signal.aborted)setLoading(false);});
 void serverAppFeedbackApi.raw(id,control.signal).then(value=>{if(!control.signal.aborted&&value.id===id&&typeof value.source_revision==='string')setRevision(value.source_revision);}).catch(()=>{});
 setImageLoading(true);void serverAppFeedbackApi.attachments(id,control.signal).then(async metadata=>{if(control.signal.aborted||metadata.id!==id)return;setImages(metadata.items);const loaded=await Promise.all(metadata.items.map(async image=>{if(image.state!=='available')return image;try{const blob=await serverAppFeedbackApi.image(id,image.id,control.signal);if(control.signal.aborted)return image;const url=URL.createObjectURL(blob);urls.push(url);return {...image,url};}catch(failure){return {...image,error:appServerErrorText(failure)};}}));if(!control.signal.aborted)setImages(loaded);}).catch(failure=>{if(!control.signal.aborted)setImageError(appServerErrorText(failure));}).finally(()=>{if(!control.signal.aborted)setImageLoading(false);});
 return()=>{control.abort();urls.forEach(url=>URL.revokeObjectURL(url));};},[id,viewerScope,revisionReload]);
 return <div className="fb-overlay fb-detail-overlay"><button type="button" tabIndex={-1} className="fb-backdrop" aria-label="关闭反馈详情" onClick={close}/><section className="fb-drawer fb-drawer-detail fb-unified-detail" role="dialog" aria-modal="true" aria-labelledby="server-app-detail-title" tabIndex={-1}><FeedbackDialogFocus onClose={close}/><header className="fb-drawer-head"><div><h2 id="server-app-detail-title">App 原始反馈</h2><span className="fb-dialog-subtitle">#{item?.source_id||id}</span></div><button type="button" className="fb-close" disabled={busy} data-dialog-initial-focus aria-label="关闭反馈详情" onClick={close}>×</button></header><div className="fb-drawer-body"><div className="fb-detail-layout"><div className="fb-detail-main">{closing&&<FeedbackWorkflowDialog title="未保存的修改" onClose={()=>setClosing(false)} footer={<><button type="button" data-dialog-initial-focus className="fb-button" onClick={()=>setClosing(false)}>继续编辑</button><button type="button" className="fb-button" onClick={onClose}>保留草稿并关闭</button></>}><p>内容尚未保存。可继续编辑，或保留草稿后关闭。</p></FeedbackWorkflowDialog>}
 {loading&&<p role="status">正在读取服务器原始反馈…</p>}{error&&<p className="fb-error" role="alert">{error}</p>}{item&&<><ServerAppOriginal item={item} observedRevision={revision}/><ServerAppAnalysis item={item} sourceRevision={revision}/>
 {item.source.attachment_count===0&&!imageLoading&&!imageError?<p className="fb-empty-image-line">未附截图</p>:<> <section className="fb-detail-section fb-detail-images"><header><h3>原始截图 <span>{item.source.attachment_count}</span></h3></header>{imageLoading&&<p role="status" className="fb-muted">正在读取原始截图…</p>}{imageError&&<p className="fb-error">{imageError}</p>}{!imageLoading&&!imageError&&!images.length&&<p className="fb-muted">{item.source.attachment_count>0?'原反馈包含截图，但服务器尚未返回可查看的图片。':'原反馈未提供截图。'}</p>}<div className="fb-thumbnails">{images.map(image=><article key={image.id}>{image.url?<button type="button" className="fb-thumb-image" onClick={()=>setZoom(image)}><img src={image.url} alt={image.name||'用户反馈原图'}/></button>:<div className="fb-server-image-unavailable"><strong>{image.name||'原始截图'}</strong><p>{image.error||'原截图暂不可用，等待服务器接通图片资源。'}</p></div>}<p>{image.name}</p></article>)}</div></section></>}<AppFeedbackUserContextCards item={contextualFeedbackItem(item,contexts)} readMessage={userContextReadMessage(item,contexts)} readState={contexts} onRetry={()=>setContextRefresh(value=>value+1)}/><AppHandlingPanel readOnlyPresentation key={viewerScope+':'+item.id} item={item} scopeKey={viewerScope} footerTarget={footerTarget} onBusy={setHandlingBusy} onDirty={setDirty} onIdentityLost={onClose} onItem={value=>{setItem(value);onChanged?.();}}/>
 <ServerAppClassificationReview key={viewerScope+':'+item.id} item={item} scope={viewerScope} onIdentityLost={onClose} onChanged={()=>onChanged?.()} onBusy={setReviewBusy} onDirty={setReviewDirty} onItem={current=>{
  if(current.source.source_hash!==item.source.source_hash){setRevisionReload(n=>n+1);return;}setItem(current);
 }}/></>}
</div>{item&&<FeedbackDetailRail source="App 反馈" reference={item.source_id} metadata={<dl className="fb-detail-meta"><div><dt>反馈时间</dt><dd>{serverAppTime(item.source.create_time)}</dd></div><div><dt>UID</dt><dd>{item.source.userid||'—'}</dd></div><div><dt>原记录更新</dt><dd>{serverAppTime(item.source.update_time)}</dd></div><div><dt>来源</dt><dd>手机 App</dd></div></dl>}><FeedbackDirectHandling key={viewerScope+':rail:'+item.id} item={item} context={item} showProgressSummary={false} scopeKey={viewerScope} people={people} peopleError={peopleError} onBusy={setHandlingBusy} onLatest={value=>{setItem(value);onChanged?.();}} onRefresh={()=>onChanged?.()} onIdentityLost={onClose}/><FeedbackDirectHandling key={viewerScope+':rail-priority:'+item.id} mode="priority" item={item} context={item} scopeKey={viewerScope} onBusy={setHandlingBusy} onLatest={value=>{setItem(value);onChanged?.();}} onRefresh={()=>onChanged?.()} onIdentityLost={onClose}/></FeedbackDetailRail>}</div> </div><footer className="fb-drawer-foot fb-unified-detail-footer"><div ref={setFooterTarget} className="fb-footer-command-slot"/><button type="button" className="fb-button" disabled={busy} onClick={close}>关闭</button></footer></section>{zoom?.url&&<div className="fb-lightbox" role="dialog" aria-modal="true" aria-label="原始截图预览"><FeedbackDialogFocus onClose={()=>setZoom(undefined)}/><button type="button" data-dialog-initial-focus onClick={()=>setZoom(undefined)}>关闭原图</button><img src={zoom.url} alt={zoom.name||'用户反馈原图'}/></div>}</div>;
}

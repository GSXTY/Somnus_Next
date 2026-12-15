import {useEffect,useRef,useState} from 'react';
import {feedbackApi,FeedbackError,feedbackErrorMessage,type Issue,type IssueFilters} from './feedbackApi';
export function eligibleAppAi(issue:Issue,retry=false){return issue.source==='mobile_app'&&!issue.withdrawn&&issue.app_review?.state!=='organized'&&Number.isSafeInteger(issue.version)&&Number(issue.version)>0&&(retry?issue.app_ai?.state==='failed'&&issue.app_ai.can_retry===true:!issue.app_ai||issue.app_ai.state==='not_attempted'||issue.app_ai.state==='stale'&&issue.app_ai.can_retry===true);}

export function FeedbackAppAiActions({filters,selected=[],canManage,supported=false,canRun=false,onUpdated}:{filters:IssueFilters;selected?:Issue[];canManage:boolean;supported?:boolean;canRun?:boolean;onUpdated():void}){
 const [phase,setPhase]=useState<'idle'|'preparing'|'running'|'uncertain'|'done'|'error'>('idle'),[results,setResults]=useState<Issue[]>([]),[error,setError]=useState(''),[retried,setRetried]=useState(false);
 const alive=useRef(true),lock=useRef(false),control=useRef<AbortController>(),batch=useRef<Issue[]>([]);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;control.current?.abort();};},[]);
 if(!canManage)return null;
 const busy=phase==='preparing'||phase==='running';
 async function reconcile(signal:AbortSignal){const items=await Promise.all(batch.current.map(async item=>{const result=(await feedbackApi.issue(item.id,signal)).issue;if(result.id!==item.id||result.source!=='mobile_app')throw new FeedbackError('invalid_response','整理状态与所选记录不一致');return result;}));if(!alive.current||signal.aborted)return;batch.current=items;setResults(items);setPhase(items.some(item=>item.app_ai?.state==='pending')?'uncertain':'done');onUpdated();}
 async function run(retry=false){if(lock.current||busy||!supported||!canRun)return;lock.current=true;control.current?.abort();const controller=new AbortController();control.current=controller;setError('');try{
  if(phase==='uncertain'){setPhase('preparing');await reconcile(controller.signal);return;}
  setPhase('preparing');const candidates=retry?results:selected.length?selected:(await feedbackApi.issues({...filters,source_group:'mobile_app',source:'',status:'',status_group:'',q:'',sort:'feedback_date_desc'},0,controller.signal)).items;
  if(!alive.current||controller.signal.aborted)return;
  const pending=candidates.filter(item=>item.source==='mobile_app'&&item.app_ai?.state==='pending');
  if(pending.length){batch.current=pending.slice(0,5);setResults(batch.current);setPhase('uncertain');return;}
  const chosen=candidates.filter(item=>eligibleAppAi(item,retry)).slice(0,5);
  if(!chosen.length){setResults(candidates.filter(item=>item.source==='mobile_app'&&item.app_ai?.state==='failed').slice(0,5));setPhase('done');setError(retry?'当前没有可重试的记录。':'当前没有可 AI 整理的记录；人工整理内容保持不变。');return;}
  batch.current=chosen;setResults(chosen);if(retry)setRetried(true);setPhase('running');
  try{const response=await feedbackApi.analyzeApp(chosen.map(item=>({id:item.id,expected_version:item.version!})),retry,controller.signal);if(!alive.current||controller.signal.aborted)return;if(!Array.isArray(response.items)||response.items.length!==chosen.length||new Set(response.items.map(item=>item.id)).size!==chosen.length||response.items.some(item=>item.source!=='mobile_app'||!chosen.some(old=>old.id===item.id)))throw new FeedbackError('invalid_response','整理结果与所选记录不一致');batch.current=response.items;setResults(response.items);setPhase(response.items.some(item=>item.app_ai?.state==='pending')?'uncertain':'done');onUpdated();}
  catch(failure){if(!alive.current||controller.signal.aborted)return;setError(feedbackErrorMessage(failure));setPhase('uncertain');try{await reconcile(controller.signal);}catch{if(alive.current&&!controller.signal.aborted){setError('整理结果暂未确认，请读取状态后再操作。');setPhase('uncertain');}}}
 }catch(failure){if(alive.current&&!controller.signal.aborted){setError(feedbackErrorMessage(failure));setPhase(batch.current.length?'uncertain':'error');}}finally{lock.current=false;}}
 const done=results.filter(item=>item.app_ai?.state==='ready').length,failed=results.filter(item=>item.app_ai?.state==='failed').length,confirm=results.filter(item=>item.app_ai?.state==='ready'&&!item.issue_type).length;
 const retryable=!retried&&results.some(item=>eligibleAppAi(item,true));
 return <section className="fb-app-ai-actions" aria-label="App AI 整理"><div className="fb-app-ai-main"><div><strong>AI 分类与归纳</strong><small>{selected.length?`已选 ${selected.length} 条，本批最多 5 条`:'按当前范围读取，单批最多 5 条'}</small></div><button type="button" className="fb-button primary" disabled={busy||!supported||!canRun} onClick={()=>void run()}>{phase==='preparing'?'读取记录中…':phase==='running'?`正在整理 ${batch.current.length} 条…`:phase==='uncertain'?'读取整理状态':'AI 整理'}</button></div>{!supported||!canRun?<p className="fb-muted">当前服务尚未启用 App AI 整理</p>:null}{results.length>0&&phase!=='running'&&<div className="fb-app-ai-result" role="status"><span>{phase==='uncertain'?'已有整理请求，等待结果':`AI 整理完成 ${done} 条 · 失败 ${failed} 条${confirm?' · 类型待确认 '+confirm+' 条':''}`}</span>{retryable&&phase==='done'&&<button type="button" className="fb-button" onClick={()=>void run(true)}>重试失败项</button>}</div>}{error&&<p className="fb-error" role="alert">{error}</p>}</section>;
}

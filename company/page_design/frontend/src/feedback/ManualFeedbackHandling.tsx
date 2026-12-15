import {FeedbackDirectHandling} from './FeedbackDirectHandling';
import type {HandlingActor} from './appHandlingTypes';
import {AppInlineHandling} from './AppInlineHandling';
import type {AppWorkflowContext} from './appHandlingTypes';
import {handlingLabels,priorityLabels,handlingActorName,validHandlingRecord,type HandlingMutationResult} from './appHandlingTypes';
import {useEffect,useState} from 'react';
import {AppHandlingPanel,type HandlingSubject,type HandlingPanelTransport} from './AppHandlingPanel';
import {feedbackApi,FeedbackError,type Issue} from './feedbackApi';
import {AppServerError} from './serverAppFeedbackApi';
async function manualCall<T>(fn:()=>Promise<T>){try{return await fn();}catch(error){if(error instanceof FeedbackError)throw new AppServerError(error.code,error.message,error.status);throw error;}}
function checkedMutation(value:HandlingMutationResult,operation:string){if(value.workflow_version!==1||value.receipt?.operation_id!==operation||typeof value.receipt?.event_id!=='string'||!validHandlingRecord(value.handling))throw new AppServerError('invalid_response','处理结果未确认');return value;}
export const manualHandlingTransport:HandlingPanelTransport<HandlingSubject>={
 item:async id=>{const value=await manualCall(()=>feedbackApi.handlingState(id));if(value.workflow_version!==1||value.handling_supported!==true||!validHandlingRecord(value.handling)||!/^([a-f0-9]{64})$/.test(value.source?.source_hash||''))throw new AppServerError('invalid_response','处理记录格式不完整');return {...value,id};},
 handling:async(id,body)=>checkedMutation(await manualCall(()=>feedbackApi.handling(id,body)),body.operation_id),
 handlingEvents:(id,offset,signal)=>manualCall(()=>feedbackApi.handlingEvents(id,offset,signal)),
 handlingOperation:async(id,operation)=>checkedMutation(await manualCall(()=>feedbackApi.handlingOperation(id,operation)),operation),
 assignees:async signal=>({workflow_version:1,items:(await manualCall(()=>feedbackApi.assignees(signal))).items.filter(actor=>actor.active===true)}),
};
export function manualHandlingSubject(issue:Issue):HandlingSubject{return {lifecycle_version:issue.lifecycle_version,direct_workflow_version:issue.direct_workflow_version,id:issue.id,workflow_version:issue.workflow_version,handling_supported:issue.handling_supported,current_actor:issue.current_actor,viewer_scope:issue.viewer_scope,source:{source_hash:issue.source_hash},handling:issue.handling};}
export function ManualFeedbackHandling({issue,draftScope,onReload,onDirty,onIdentityLost,footerTarget,onBusy}:{footerTarget?:HTMLElement|null;onBusy?(busy:boolean):void;issue:Issue;draftScope:string;onReload?():Promise<unknown>;onDirty(dirty:boolean):void;onIdentityLost():void}){
 const [subject,setSubject]=useState(()=>manualHandlingSubject(issue)),[refreshError,setRefreshError]=useState('');
 async function refreshParent(){try{await onReload?.();setRefreshError('');}catch(error){if(error instanceof FeedbackError&&[401,403].includes(error.status||0)){onIdentityLost();return;}setRefreshError('处理已保存，原文与列表暂未刷新，请重新读取。');}}
 useEffect(()=>{setSubject(manualHandlingSubject(issue));},[issue.id,issue.version,issue.handling,issue.source_hash]);
 return <><AppHandlingPanel readOnlyPresentation actionsDisabled={issue.deleted===true} item={subject} scopeKey={draftScope} sourceNamespace="manual" limits={{note:2000,resolution:2000,reason:1000}} transport={manualHandlingTransport} footerTarget={footerTarget} onBusy={onBusy} onDirty={onDirty} onIdentityLost={onIdentityLost} onItem={value=>{setSubject(value);void refreshParent();}}/>{refreshError&&<p className="fb-notice" role="status">{refreshError}<button type="button" className="fb-link" onClick={()=>void refreshParent()}>重新读取</button></p>}</>;
}

export function mergeManualHandlingRow(current:Issue,next:Issue,baseHash:string):Issue{
 if(current.id!==next.id||(current.version??0)>(next.version??0))return current;
 if(current.source_hash!==baseHash&&current.source_hash!==next.source_hash)return current;
 return {...current,handling:next.handling,source_hash:next.source_hash,status:next.status,priority:next.priority,assignee:next.assignee,version:next.version,resolution:next.resolution,resolved_at:next.resolved_at,closed_at:next.closed_at};
}
export function ManualFeedbackInline({issue,context,scopeKey,onLatest,onRefresh,onConfirmed,onIdentityLost,onDetails}:{issue:Issue;context:AppWorkflowContext;scopeKey:string;onLatest(issue:Issue,baseHash:string,scope:string):void;onRefresh():void;onConfirmed(message:string):void;onIdentityLost(error:unknown):void;onDetails():void}){
 const subject:HandlingSubject&{source_id?:string}={...manualHandlingSubject(issue),source_id:issue.legacy_source?.source_id||issue.id.slice(0,8)};
 return <AppInlineHandling key={'manual:'+scopeKey+':'+issue.id} item={subject} context={context} sourceNamespace="manual" scopeKey={scopeKey} limits={{note:2000,resolution:2000}} transport={manualHandlingTransport} onLatest={(next,baseHash)=>{const h=next.handling!;onLatest({...issue,source_hash:next.source.source_hash,handling:h,status:h.status,priority:h.priority,assignee:h.assignee,version:h.version,resolution:h.resolution,resolved_at:h.resolved_at,closed_at:h.closed_at},baseHash,scopeKey);}} onRefresh={onRefresh} onConfirmed={onConfirmed} onIdentityLost={onIdentityLost} onDetails={onDetails}/>;
}

export function ManualFeedbackDirect({issue,context,scopeKey,people,peopleError,mode='processing',showProgressSummary=true,deletionInfo,onDeletionConfirmed,onBusy,onLatest,onRefresh,onMessage,onIdentityLost}:{issue:Issue;context:AppWorkflowContext;scopeKey:string;people?:HandlingActor[];peopleError?:string;mode?:'processing'|'priority'|'result'|'progress'|'deletion';deletionInfo?:import('./FeedbackDirectHandling').ManualDeletionInfo;onDeletionConfirmed?(deleted:boolean):void;showProgressSummary?:boolean;onBusy?(busy:boolean):void;onLatest(issue:Issue,baseHash:string,scope:string):void;onRefresh():void;onMessage(message:string):void;onIdentityLost(error:unknown):void}){
 const subject=manualHandlingSubject(issue);
 if(issue.deleted&&mode!=='deletion'){if(mode==='priority')return <span>{issue.priority?issue.priority+' '+priorityLabels[issue.priority]:'—'}</span>;if(mode==='result')return issue.resolution?<div className="fb-preserved-result"><b>处理结果</b><p className="fb-text">{issue.resolution}</p></div>:null;return <div><span className={'fb-pill fb-handling-'+issue.status}>{handlingLabels[issue.status]}</span><small>{handlingActorName(issue.assignee)}</small><span className="fb-pill">已删除</span></div>;}
 return <FeedbackDirectHandling key={'manual:direct:'+scopeKey+':'+issue.id+':'+mode} item={subject} context={context} sourceNamespace="manual" showProgressSummary={showProgressSummary} deletionInfo={deletionInfo} onDeletionConfirmed={onDeletionConfirmed} onBusy={onBusy} mode={mode} scopeKey={scopeKey} people={people} peopleError={peopleError} transport={manualHandlingTransport} onLatest={(next,baseHash)=>{const h=next.handling!;onLatest({...issue,source_hash:next.source.source_hash,handling:h,status:h.status,priority:h.priority,assignee:h.assignee,version:h.version,resolution:h.resolution,resolved_at:h.resolved_at,closed_at:h.closed_at},baseHash,scopeKey);}} onRefresh={onRefresh} onMessage={onMessage} onIdentityLost={onIdentityLost}/>;
}

import { useSyncExternalStore } from 'react';
import type { IssueFilters,FeedbackSourceGroup } from './feedbackApi';
export type FeedbackPage = 'dashboard' | 'issues';
let navigate: ((page: FeedbackPage) => void) | undefined;
const sourcePreference='somnus-feedback-source-v1';
function savedSource():FeedbackSourceGroup{try{return typeof window!=='undefined'&&window.localStorage?.getItem(sourcePreference)==='mobile_app'?'mobile_app':'manual';}catch{return 'manual';}}
let filters: Partial<IssueFilters> = {source_group:savedSource()};
const sourceFilters:Partial<Record<FeedbackSourceGroup,Partial<IssueFilters>>>={};
const listeners = new Set<() => void>();
export function installFeedbackNavigation(callback: (page: FeedbackPage) => void) {
  navigate = callback;
  return () => { if (navigate===callback) navigate=undefined; };
}
export function openFeedbackIssues(patch: Partial<IssueFilters>) {
  updateFeedbackFilters(patch);
  navigate?.('issues');
}
/** Aggregates do not apply detail-only search/status filters. Clear them on drill-through. */
export function feedbackDetailDrillFilters(patch:Partial<IssueFilters>):Partial<IssueFilters>{
  return {q:'',week:'',view:'all',status:'',status_group:'',priority:'',assignee_id:'',...patch};
}
export function updateFeedbackFilters(patch: Partial<IssueFilters>) {
  const current=filters.source_group==='mobile_app'?'mobile_app':'manual',next=patch.source_group==='mobile_app'?'mobile_app':patch.source_group==='manual'?'manual':current;
  if(next!==current){sourceFilters[current]={...filters};filters={...(sourceFilters[next]||{}),source_group:next};try{if(typeof window!=='undefined')window.localStorage?.setItem(sourcePreference,next);}catch{}}
  filters = { ...filters, ...patch,source_group:next,source:'' };
  if(next==='mobile_app'){filters.date_basis='feedback';if(filters.view==='deleted')filters.view='all';}
  for (const notify of listeners) notify();
}
export function useFeedbackFilters() {
  return useSyncExternalStore(notify=>{listeners.add(notify);return()=>{listeners.delete(notify);};},()=>filters,()=>filters);
}

let pendingIssue:{id:string;nonce:number}|undefined;
let issueNonce=0;
const issueListeners=new Set<()=>void>();
/** Keep drill-through on the detail page without adding identifiers to filters. */
export function openFeedbackIssue(id:string){
  if(typeof id!=='string'||!id.trim()||id.length>128)return;
  pendingIssue={id,nonce:++issueNonce};
  for(const notify of issueListeners)notify();
  navigate?.('issues');
}
export function clearFeedbackIssueHandoff(expected:{id:string;nonce:number}){
  if(pendingIssue!==expected)return;
  pendingIssue=undefined;
  for(const notify of issueListeners)notify();
}
export function useFeedbackIssueHandoff(){return useSyncExternalStore(notify=>{issueListeners.add(notify);return()=>{issueListeners.delete(notify);};},()=>pendingIssue,()=>undefined);}

let pendingChatDraft:{ref:string;nonce:number}|undefined;
const chatListeners=new Set<()=>void>();
export function openChatFeedbackDraft(ref:string){if(!/^fd_[a-f0-9]{64}$/.test(ref))throw Error('反馈草稿引用无效');updateFeedbackFilters({source_group:'manual'});pendingChatDraft={ref,nonce:(pendingChatDraft?.nonce||0)+1};for(const notify of chatListeners)notify();navigate?.('issues');}
export function clearChatFeedbackHandoff(expected:{ref:string;nonce:number}){if(pendingChatDraft!==expected)return;pendingChatDraft=undefined;for(const notify of chatListeners)notify();}
export function useChatFeedbackHandoff(){return useSyncExternalStore(notify=>{chatListeners.add(notify);return()=>{chatListeners.delete(notify);};},()=>pendingChatDraft,()=>undefined);}

/** Clear only transient navigation between verified accounts; server records and stored preferences remain intact. */
export function resetFeedbackAccountState() {
  filters={source_group:savedSource()};
  for(const key of Object.keys(sourceFilters))delete sourceFilters[key as FeedbackSourceGroup];
  pendingIssue=undefined;pendingChatDraft=undefined;pendingExcelBatch=undefined;
  for(const notify of listeners)notify();
  for(const notify of issueListeners)notify();
  for(const notify of chatListeners)notify();
  for(const notify of batchListeners)notify();
}

let pendingExcelBatch:{ref:string;nonce:number}|undefined;
let batchNonce=0;const batchListeners=new Set<()=>void>();
export function openExcelFeedbackBatch(ref:string){if(!/^fbx_[a-f0-9]{64}$/.test(ref))throw Error('表格反馈批次引用无效');updateFeedbackFilters({source_group:'manual'});pendingExcelBatch={ref,nonce:++batchNonce};for(const notify of batchListeners)notify();navigate?.('issues');}
export function clearExcelFeedbackHandoff(expected:{ref:string;nonce:number}){if(pendingExcelBatch!==expected)return;pendingExcelBatch=undefined;for(const notify of batchListeners)notify();}
export function useExcelFeedbackHandoff(){return useSyncExternalStore(notify=>{batchListeners.add(notify);return()=>{batchListeners.delete(notify);};},()=>pendingExcelBatch,()=>undefined);}

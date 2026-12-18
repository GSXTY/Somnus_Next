import {validFeedbackOptionsPacket} from './feedbackOptionsState.mjs';
import type {AppWorkflowContext,AppHandlingRecord,AppHandlingSummary,HandlingMutation,HandlingMutationResult,HandlingEventPage} from './appHandlingTypes';
import { nativeFetch } from '../shared/nativeFetch.mjs';
import type { MobileSourceRecord } from './mobileFeedbackSource';
export type FeedbackSource = 'manual'|'chat_import'|'mobile_app';
export type FeedbackSourceGroup = 'manual'|'mobile_app';
export const sourceGroupLabels:Record<FeedbackSourceGroup,string>={manual:'人工反馈',mobile_app:'App反馈'};
export const sourceLabels:Record<FeedbackSource,string>={manual:'Somnus 手动提交',chat_import:'文本 / 聊天导入',mobile_app:'手机 App'};
export type Category = 'auto' | 'product' | 'bug' | 'service' | 'feature' | 'other';
export type IssueStatus = 'new' | 'in_progress' | 'resolved'|'deferred'|'closed';
export const businessIssueTypes=['产品Bug','呼吸舒适度','湿化与配件','使用咨询','功能需求','数据排查','其他'] as const;
export type StructuredFeedback={feedback_date:string;firmware_version:string;issue_type:string;user_uid:string;customer_name:string;customer_tier:string;channel:string;description:string;module?:string};
export type AppOrganize={expected_version:number;title:string;summary:string;product:string;structured?:{issue_type?:string;module?:string;firmware_version?:string}};
export type FeedbackEdit={expected_version?:number;structured?:Partial<StructuredFeedback>;title?:string;summary?:string;product?:string;notes?:string;resolution?:string};
export type Assignee = { active?:boolean;id: string; username: string; display_name: string };
export type Priority = 'P0'|'P1'|'P2'|'P3';
export type Issue = AppWorkflowContext & {deletion_version?:1;deleted?:boolean;deleted_at?:number|null;deleted_by?:Assignee|null;can_delete?:boolean;can_restore?:boolean;source_hash?:string;handling?:AppHandlingRecord;version?:number;private_description_preview?:string;private_customer?:{user_uid:string;customer_name:string;customer_tier:string};legacy_source?:{reporter_label:string;assignee_label:string;source_id:string;completion_provenance?:string;recorded_resolved_at?:string}; id: string; title: string; summary: string; category: Category; product: string; source: FeedbackSource; status: IssueStatus;
  external_ref?:{table:'user_feedback';id:string};
  app_ai?:{state:'pending'|'ready'|'failed'|'stale'|'not_attempted';error_code:string|null;priority_suggestion:Priority|null;theme:string|null;can_retry?:boolean};
  app_userid?:string|null;app_review?:{state:'pending'|'organized';source_updated:boolean};can_organize?:boolean;
  author_kind?:'user'|'system';
  app_content_preview?:string;
  processing_text_truncated?:boolean;
  module?:string;feedback_date?:string|null;firmware_version?:string;issue_type?:string;notes?:string;resolution?:string;status_reason?:string;closed_at?:number|null;can_edit_details?:boolean;can_update_processing?:boolean;
  author: { id: string; username: string; display_name: string }; created_at: number; updated_at: number;
  can_view_raw: boolean; can_update_status: boolean; classification: 'rules'|'manual';
  priority?: Priority; assignee?: Assignee|null; archived?: boolean; resolved_at?: number|null;
  has_raw?: boolean; attachment_count?: number; can_manage?: boolean;
  withdrawn?: boolean; withdrawn_at?: number|null; can_withdraw?: boolean };
export type RawFeedback = { id: string; raw_text: string; source_name: string; source: string; raw_bytes: number; source_record?:MobileSourceRecord;structured?:StructuredFeedback };
export type AppFeedbackAnalysis={ai_counts?:{total:number;ready:number;failed:number;pending:number;stale:number;unprocessed:number};known_product_count?:number;unknown_product_count?:number;organized_type_counts?:{issue_type:string;count:number}[];organized_missing_type_count?:number;sync_from?:string;organized_categories?:{category:string;count:number}[];date_basis:'feedback_date';known_users:number;known_userid_records?:number;missing_userid_count:number;pending_organization:number;organized:number;unknown_date_count:number;unknown_date_scope?:'matching_filters_without_date_range';top_users:{userid:string;count:number}[];status_counts:Overview['counts'];priority_counts:{priority:Priority;count:number}[]};
export type Overview = AppWorkflowContext & {deletion_version?:1;deletion_supported?:boolean;can_view_deleted?:boolean;handling?:Omit<AppHandlingSummary,'top_pending'>&{top_pending:Issue[]};app_ai?:{supported:boolean;enabled:boolean;can_analyze:boolean;can_retry_failed?:boolean;status?:'ready'|'not_enabled'|'failed'|'pending';error_code?:string|null;next_retry_at?:number|null};source_scoping_supported?:boolean;app_analysis?:AppFeedbackAnalysis;source_group?:FeedbackSourceGroup;weekly_supported?:boolean;local_weekly_preview_supported?:boolean;local_weekly_date_basis?:'feedback_date';local_weekly_unknown_date_count?:number;chat_feedback_drafts_supported?:boolean;draft_scope?:string;version_conflicts_supported?:boolean;dictionary_options_enforced?:boolean;recent7_count?:number;recent14_trend?:{date:string;count:number}[];data_source?:{kind:string;label:string;production_writes:boolean};legacy_reporters?:{reporter_label:string;count:number;counts?:Record<string,number>}[]; enabled: boolean; counts: { total: number; new: number; in_progress: number; resolved: number;deferred?:number;closed?:number; high_priority_open?: number; unassigned?: number };
  categories: {category: string; count: number}[]; products: {product: string; count: number}[]; latest_weekly_report_id: string|null;
  schema_version?: number; current_user?: Assignee & {role: string; active: boolean};
  app_sync?:AppFeedbackSync;sources?:{source:FeedbackSource;count:number}[];
  issue_type_other_count?:number;module_other_count?:number;manual_workflow_supported?:boolean;modules?:{module:string;count:number}[];structured_feedback_supported?:boolean;firmwares?:{firmware_version:string;count:number}[];issue_types?:{issue_type:string;count:number}[];reporters?:{reporter:Assignee;count:number;counts?:{total:number;new:number;in_progress:number;resolved:number;deferred:number;closed:number}}[];
  workflow?:{active_count:number;deferred_count:number;closed_count:number;closure_rate:number|null;resolution_rate:number|null;average_resolution_days:number|null;resolution_sample_count:number};unknown_feedback_date_count?:number;date_basis?:'created'|'feedback';top_uids?:{namespace:'manual_uid'|'app_userid';uid:string;count:number}[];
  priorities?: {priority: Priority; count: number}[]; assignees?: {assignee: Assignee|null; count: number}[];
  trend?: {date: string; count: number; resolved: number}[]; trend_bucket?: 'day'|'week'|'month'|'year' };
export type WeeklyAiStatus = 'ready'|'pending'|'failed'|'not_enabled'|'empty'|'stale';
export type WeeklyNarrativeItem = {text:string;source_issue_ids:string[]};
export type WeeklyAnalysis = {version:1;date_basis:"created_at";snapshot_at:number;incoming:{current:number;previous:number;delta:number;product_other_count:number;products:{product:string;count:number;share:number}[];sources:{source:string;count:number}[];priorities:{priority:string;count:number}[];status_counts:Record<string,number>;app_imports?:{first_synced:number;original_in_period:number;original_outside_period:number;original_unknown:number;pending_organization:number}};resolution_flow:{count:number|null;basis:string;source_issue_ids:string[];unknown_count:number;source_ids_truncated?:boolean;reason:string};backlog:{total:number;high_priority:number;older_7_days:number;older_30_days:number;counts:Record<string,number>;source_issue_ids:string[];truncated:boolean};issues_total?:number;issues_truncated?:boolean;issues?:{id:string;title:string;summary:string;product:string;category:string;status:string;priority:string;notes?:string;resolution?:string}[]};
export type WeeklyAi = {status:WeeklyAiStatus;method:'model-v1';generated_at:number;profile:AiProfile|null;source_issue_ids:string[];
  coverage:{total_issue_count:number;included_issue_count:number;truncated:boolean};
  summary:null|{overview:string;highlights:{text:string;source_issue_ids:string[]}[];recommendations:{text:string;source_issue_ids:string[]}[];themes?:WeeklyNarrativeItem[];outcomes?:WeeklyNarrativeItem[];actions?:WeeklyNarrativeItem[]}};
export type WeeklyMeta = {local_preview?:boolean;local_weekly_date_basis?:'feedback_date';local_weekly_unknown_date_count?:number; id: string; week_start: string; week_end: string; generated_at: number; issue_count: number; method: string; model_status: string; filtered_withdrawn?: boolean; projection?: string; ai_status?:WeeklyAiStatus };
export type WeeklyReport = WeeklyMeta & { rebuild?:{reason:"legacy_format_replacement";rebuilt_at:number;previous_generated_at:number;source_scope:"current_visible"}; counts: Overview['counts']; categories: Overview['categories']; products: Overview['products'];
  questions_truncated?: boolean; question_group_count?: number; questions: {title: string; summary: string; category: string; product: string; count: number; source_issue_ids: string[]}[];
  summary_text: string; source_issue_ids: string[]; source_issue_count: number; source_ids_truncated: boolean; ai?:WeeklyAi;analysis?:WeeklyAnalysis };
export type Page<T> = {items: T[]; total: number; offset: number; limit: number};
export type AppFeedbackSync = {supported?:boolean;can_sync?:boolean;state:'not_configured'|'never_synced'|'running'|'success'|'failed';last_success_at:number|null;last_attempt_at:number|null;error_code:string|null;backfill_pending:boolean};
export type FeedbackOptions={product_models:string[];firmware_versions:string[];issue_types:string[];modules:string[];customer_tiers:string[]};
export type FeedbackSort='feedback_date_desc'|'feedback_date_asc'|'priority_asc'|'updated_at_desc';
export type BulkAction='assign'|'priority'|'status'|'archive';
export type BulkRequest={client_id:string;ids:string[];expected_versions?:Record<string,number>;action:BulkAction;changes:{assignee_id?:string|null;priority?:Priority;status?:IssueStatus;reason?:string;archived?:boolean}};
export type BulkResult={results:{id:string;ok:boolean;error_code?:string}[];succeeded:number;failed:number;replayed:boolean};
export type CommonFilters = {q?:string;status?:string;status_group?:'active'|'finished'|'';assignee_id?:string;priority?:string;handling_status?:string;followed?:string;backlog?:string;analysis_module?:string;analysis_type?:string;state?:string;app_ai_state?:'ready'|'failed'|'pending'|'stale'|'unprocessed'|'';app_review_state?:'organized'|'pending'|'';app_userid?:string;reporter_label?:string;module?:string;range?: string; date_from?: string; date_to?: string; product?: string; category?: string; source?:FeedbackSource|'';source_group?:FeedbackSourceGroup|'';date_basis?:'created'|'feedback';firmware_version?:string;issue_type?:string;reporter_id?:string;user_uid?:string;customer_tier?:string};
export type IssueFilters = CommonFilters & {status: string; category: string; q: string; week: string; view?: string; priority?: string; assignee_id?: string;status_group?:'active'|'finished'|'';sort?:FeedbackSort|''};
export type NewIssue = {ai_draft_ref?:string;expected_draft_scope?:string;status?:IssueStatus;reason?:string;resolved_at?:number|null;closed_at?:number|null;client_id: string; title: string; summary: string; category: Category; product: string; source: 'manual'|'chat_import'; raw_text: string; source_name?: string;priority?: Priority; assignee_id?: string|null;structured?:StructuredFeedback;share_description?:boolean;notes?:string;resolution?:string};
export type ChatFeedbackDraft={draft_ref:string;draft_scope:string;client_id:string;status:'prepared'|'submitting'|'committed';issue_id?:string;draft:{description:string;raw_text:string;product?:string;feedback_date?:string;firmware_version?:string;issue_type?:string;module?:string;user_uid?:string;customer_name?:string;customer_tier?:string};warnings:string[];frozen_payload?:NewIssue};
export type ExcelFeedbackItem={item_id:string;client_id:string;status:'prepared'|'submitting'|'unknown'|'committed'|'rejected';draft:ChatFeedbackDraft['draft']&{title?:string;summary?:string;category?:Category};source:{sheet:string;row:number;cells?:unknown};original_cells?:unknown;issues:{field:string;code:string;cell?:unknown}[];issue_id?:string;error?:string|{code?:string;message?:string}};
export type ExcelFeedbackBatch={batch_ref:string;batch_scope:string;version:number;status:string;requires_confirmation:true;source:{filename:string;sha256:string};items:ExcelFeedbackItem[]};
const root = '/api/assistant/team-feedback';
export type Attachment = {id: string; mime: string; bytes: number; width: number; height: number; created_at: number; position: number};
export class FeedbackError extends Error { constructor(public code: string, message: string,public status?:number) { super(message); } }
export async function feedbackTransport<T>(operation:(signal:AbortSignal)=>Promise<T>,signal?:AbortSignal,timeoutMs=45000):Promise<T>{
  signal?.throwIfAborted();
  const control=new AbortController();let timedOut=false;
  const abort=()=>control.abort(signal?.reason);
  signal?.addEventListener('abort',abort,{once:true});
  let rejectAbort:(reason?:unknown)=>void=()=>{};
  const interrupted=new Promise<never>((_,reject)=>{rejectAbort=reject;});
  const stop=()=>rejectAbort(timedOut?new FeedbackError('request_timeout','请求超时，请检查连接后重试。'):control.signal.reason||new DOMException('已取消请求','AbortError'));
  control.signal.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(()=>{timedOut=true;control.abort();},timeoutMs);
  try{return await Promise.race([operation(control.signal),interrupted]);}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);control.signal.removeEventListener('abort',stop);}
}
export async function readFeedbackBytes(response:Response,maxBytes:number,signal?:AbortSignal):Promise<Uint8Array>{
  if(Number(response.headers?.get('content-length'))>maxBytes)throw new FeedbackError('invalid_response','服务返回内容过大，请缩小查询范围后重试。');
  const reader=response.body?.getReader();
  if(!reader){const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.byteLength>maxBytes)throw new FeedbackError('invalid_response','服务返回内容过大，请缩小查询范围后重试。');return bytes;}
  const chunks:Uint8Array[]=[];let size=0;
  const cancel=()=>{void reader.cancel().catch(()=>{});};signal?.addEventListener('abort',cancel,{once:true});
  try{
    for(;;){signal?.throwIfAborted();const result=await reader.read();signal?.throwIfAborted();if(result.done)break;size+=result.value.byteLength;if(size>maxBytes){cancel();throw new FeedbackError('invalid_response','服务返回内容过大，请缩小查询范围后重试。');}chunks.push(result.value);}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}return bytes;
  }finally{signal?.removeEventListener('abort',cancel);reader.releaseLock();}
}
// A proxy or an expired upstream may return HTML instead of the gateway packet.
// Keep that transport failure out of user-facing forms and preserve write intent.
export async function readFeedbackPacket<T>(response:Response,signal?:AbortSignal,maxResponseBytes=2*1024*1024):Promise<T>{
  const fallback=response.status===401?'not_authenticated':response.status===413?'request_too_large':response.status===429?'rate_limited':'feedback_unavailable';
  let packet:unknown;
  try{
    if(Number(response.headers?.get('content-length'))>maxResponseBytes)throw new FeedbackError('invalid_response','服务返回内容过大，请缩小查询范围后重试。');
    if(response.body?.getReader){
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await readFeedbackBytes(response,maxResponseBytes,signal));
      packet=JSON.parse(text);
    }else if(typeof response.text==='function'){
      const text=await response.text();if(text.length>maxResponseBytes||new TextEncoder().encode(text).byteLength>maxResponseBytes)throw new FeedbackError('invalid_response','服务返回内容过大，请缩小查询范围后重试。');
      packet=JSON.parse(text);
    }else packet=await response.json();
  }catch(failure){
    signal?.throwIfAborted();
    if(failure instanceof FeedbackError)throw failure;
    throw new FeedbackError(response.ok?'invalid_response':fallback,response.ok?'服务返回了无法识别的结果，请重试。':'反馈服务暂时无法连接，请稍后重试。');
  }
  signal?.throwIfAborted();
  if(!response.ok){
    const error=packet&&typeof packet==='object'?(packet as {error?:{code?:unknown;message?:unknown}}).error:undefined;
    throw new FeedbackError(typeof error?.code==='string'?error.code:fallback,typeof error?.message==='string'?error.message:'反馈服务暂时不可用，请稍后重试。',response.status);
  }
  if(packet===null||typeof packet!=='object'||Array.isArray(packet))throw new FeedbackError('invalid_response','服务返回了无法识别的结果，请重试。');
  return packet as T;
}
export type AiProfile = {id:string;label:string;model:string;vision:boolean};
export type AiStatus = {enabled:boolean;active_profile:AiProfile|null;profiles:AiProfile[]};
export type AiDraft = {title:string;summary:string;product:string;category:Exclude<Category,'auto'>};
export type AiDraftResult = {draft:AiDraft;profile:AiProfile;warnings:string[]};
export function normalizeManualIssuePacket<T>(packet:T):T{
 if(!packet||typeof packet!=='object'||!('issue' in packet))return packet;
 const value=packet as Record<string,unknown>,nested=value.issue;if(!nested||typeof nested!=='object'||Array.isArray(nested))throw new FeedbackError('invalid_response','反馈详情格式不完整。');
 const issue={...nested} as Issue;const context:Partial<AppWorkflowContext>={};
 for(const key of ['workflow_version','direct_workflow_version','lifecycle_version'] as const){if(value[key]===undefined)continue;if(value[key]!==1)throw new FeedbackError('invalid_response','处理功能信息不完整。');context[key]=1;}
 if(value.handling_supported!==undefined){if(typeof value.handling_supported!=='boolean')throw new FeedbackError('invalid_response','处理功能信息不完整。');context.handling_supported=value.handling_supported;}
 if(value.viewer_scope!==undefined){if(typeof value.viewer_scope!=='string'||!value.viewer_scope||value.viewer_scope.length>256)throw new FeedbackError('invalid_response','账号信息不完整。');if(issue.viewer_scope&&issue.viewer_scope!==value.viewer_scope)throw new FeedbackError('settings_changed','账号已变化，请重新打开。');context.viewer_scope=value.viewer_scope;}
 if(value.current_actor!==undefined){const actor=value.current_actor as AppWorkflowContext['current_actor'];if(!actor||typeof actor.id!=='string'||!actor.id||typeof actor.username!=='string'||typeof actor.display_name!=='string')throw new FeedbackError('invalid_response','账号信息不完整。');if(issue.current_actor?.id&&issue.current_actor.id!==actor.id)throw new FeedbackError('settings_changed','账号已变化，请重新打开。');context.current_actor=actor;}
 const deletion:Partial<Issue>={};if(value.deletion_version!==undefined){if(value.deletion_version!==1)throw new FeedbackError('invalid_response','删除功能信息不完整。');deletion.deletion_version=1;}for(const key of ['deleted','can_delete','can_restore'] as const){if(value[key]!==undefined){if(typeof value[key]!=='boolean')throw new FeedbackError('invalid_response','删除功能信息不完整。');deletion[key]=value[key] as boolean;}}
 return {...value,issue:{...issue,...context,...deletion}} as T;
}
async function request<T>(path: string, body?: unknown, signal?: AbortSignal, maxBytes=512*1024,errorHandled=false): Promise<T> {
  const serialized = body === undefined ? undefined : JSON.stringify(body);
  if (serialized && new TextEncoder().encode(serialized).byteLength > maxBytes) throw new FeedbackError('request_too_large', maxBytes===512*1024?'提交内容编码后超过512KB，请缩短原文；不会自动截断。':'AI请求超过12MiB，请减少文本或图片；不会自动截断。');
  return feedbackTransport(async current=>{
    const response=await nativeFetch(root+path,{signal:current,somnusErrorHandled:errorHandled,cache:'no-store',...(serialized===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:serialized})});
    return normalizeManualIssuePacket(await readFeedbackPacket<T>(response,current,path.startsWith('/ai/excel-batches/')?8*1024*1024:2*1024*1024));
  },signal,path==='/ai/draft'||path==='/app-analysis'?180000:45000);
}
export const feedbackApi = {
  feedbackDrafts:(filters:{offset:number;limit:number;view:'active'|'history'},signal?:AbortSignal)=>request<any>('/ai/feedback-drafts?'+new URLSearchParams({offset:String(filters.offset),limit:String(filters.limit),status:filters.view==='history'?'committed':'pending'}),undefined,signal,512*1024,true),
  excelBatch:(ref:string,signal?:AbortSignal)=>request<ExcelFeedbackBatch>('/ai/excel-batches/'+encodeURIComponent(ref),undefined,signal,8*1024*1024,true),
  discardExcelBatch:(ref:string,scope:string,signal?:AbortSignal)=>feedbackTransport(async current=>{
    const response=await nativeFetch(root+'/ai/excel-batches/'+encodeURIComponent(ref),{signal:current,somnusErrorHandled:true,cache:'no-store',method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({expected_batch_scope:scope})});
    return readFeedbackPacket<{discarded:boolean;batch_ref:string}>(response,current,64*1024);
  },signal,45000),
  reviewExcelBatch:(ref:string,body:{expected_batch_scope:string;expected_version:number;items:{item_id:string;draft:ExcelFeedbackItem['draft'];confirmed_fields?:string[]}[]},signal?:AbortSignal)=>request<ExcelFeedbackBatch>('/ai/excel-batches/'+encodeURIComponent(ref)+'/review',body,signal,8*1024*1024,true),
  submitExcelBatch:(ref:string,body:{expected_batch_scope:string;expected_version:number;item_ids:string[];confirmed:true},signal?:AbortSignal)=>request<ExcelFeedbackBatch>('/ai/excel-batches/'+encodeURIComponent(ref)+'/submit',body,signal,8*1024*1024,true),
  handlingState:(id:string,signal?:AbortSignal)=>request<import('./AppHandlingPanel').HandlingSubject>('/issues/'+encodeURIComponent(id)+'/handling',undefined,signal),
  handling:(id:string,body:HandlingMutation)=>request<HandlingMutationResult>('/issues/'+encodeURIComponent(id)+'/handling',body),
  handlingEvents:(id:string,offset=0,signal?:AbortSignal)=>request<HandlingEventPage>('/issues/'+encodeURIComponent(id)+'/handling/events?offset='+offset+'&limit=10',undefined,signal),
  handlingOperation:(id:string,operation:string)=>request<HandlingMutationResult>('/issues/'+encodeURIComponent(id)+'/handling/operations/'+encodeURIComponent(operation)),
  retryApp:(items:{id:string;expected_version:number}[])=>request<{items:Issue[]}>('/app-analysis/retry',{items,retry_failed:true}),
  analyzeApp:(items:{id:string;expected_version:number}[],retry_failed=false,signal?:AbortSignal)=>request<{items:Issue[];profile?:AiProfile}>('/app-analysis',{items,...(retry_failed?{retry_failed:true}:{})},signal),
  appSyncStatus:(signal?:AbortSignal)=>request<{sync:AppFeedbackSync}>('/app-sync/status',undefined,signal),
  syncApp:(signal?:AbortSignal)=>request<{sync:AppFeedbackSync}>('/app-sync',{},signal),
  discardChatDraft:(ref:string,scope:string,signal?:AbortSignal)=>request<{discarded:boolean}>('/ai/chat-drafts/'+encodeURIComponent(ref)+'/discard',{expected_draft_scope:scope},signal,512*1024,true),
  chatDraft:(ref:string,signal?:AbortSignal,handled=false)=>request<ChatFeedbackDraft>('/ai/chat-drafts/'+encodeURIComponent(ref),undefined,signal,512*1024,handled),
  options:async(signal?:AbortSignal)=>{const packet=await request<{options:FeedbackOptions;can_manage:boolean}>('/options',undefined,signal);if(!validFeedbackOptionsPacket(packet))throw new FeedbackError('invalid_feedback_response','常用选项格式无效，请重新读取或联系管理员。');return packet;},
  saveOptions:async(options:FeedbackOptions)=>{const packet=await request<{options:FeedbackOptions;can_manage:boolean}>('/options',{options});if(!validFeedbackOptionsPacket(packet))throw new FeedbackError('invalid_feedback_response','选项保存结果暂无法确认，请重新读取核对。');return packet;},
  bulk:(body:BulkRequest,signal?:AbortSignal,handled=false)=>request<BulkResult>('/issues/bulk',body,signal,512*1024,handled),
  aiStatus: (signal?:AbortSignal) => request<AiStatus>('/ai/status',undefined,signal),
  aiProfile: (profile_id:string,signal?:AbortSignal) => request<AiStatus>('/ai/profile',{profile_id},signal),
  aiDraft: (body:{raw_text:string;title?:string;product?:string;images:{mime:string;data_base64:string}[]},signal?:AbortSignal) => request<AiDraftResult>('/ai/draft',body,signal,12*1024*1024),
  overview: (signal?: AbortSignal) => request<Overview>('/overview', undefined, signal),
  overviewFiltered: (filters: CommonFilters, signal?: AbortSignal) => request<Overview>('/overview?' + query(filters), undefined, signal),
  assignees: (signal?: AbortSignal) => request<{items: Assignee[]}>('/assignees', undefined, signal),
  issues(filters: IssueFilters, offset = 0, signal?: AbortSignal) {
    const params = new URLSearchParams({offset:String(offset),limit:'8'});
    for (const [key,value] of Object.entries(filters)) if (value) params.set(key,value);
    return request<Page<Issue>>('/issues?' + params, undefined, signal);
  },
  issue: (id: string, signal?: AbortSignal) => request<{issue: Issue}>('/issues/' + encodeURIComponent(id), undefined, signal),
  raw: (id: string, signal?: AbortSignal) => request<RawFeedback>('/issues/' + encodeURIComponent(id) + '/raw', undefined, signal),
  create: (body: NewIssue) => request<{issue: Issue; created: boolean;source_duplicate?:boolean}>('/issues', body),
  status: (id: string, status: IssueStatus,reason?:string,expected_version?:number) => request<{issue: Issue}>('/issues/' + encodeURIComponent(id) + '/status', {status,...(reason===undefined?{}:{reason}),...(expected_version===undefined?{}:{expected_version})}),
  organize:(id:string,body:AppOrganize)=>request<{issue:Issue}>('/issues/'+encodeURIComponent(id)+'/organize',body),
  edit: (id:string,body:FeedbackEdit)=>request<{issue:Issue}>('/issues/'+encodeURIComponent(id)+'/edit',body),
  async exportCsv(filters:IssueFilters){return feedbackTransport(async signal=>{const response=await nativeFetch(root+'/issues/export.csv?'+query(filters),{signal,cache:'no-store'});if(!response.ok)await readFeedbackPacket(response,signal);const bytes=await readFeedbackBytes(response,8*1024*1024,signal);return new Blob([bytes],{type:response.headers.get('content-type')||'text/csv'});});},
  manage: (id: string, body: {priority?: Priority; assignee_id?: string|null; archived?: boolean;expected_version?:number}) => request<{issue: Issue}>('/issues/' + encodeURIComponent(id) + '/manage', body),
  withdraw: (id: string, withdrawn: boolean,expected_version?:number) => request<{issue: Issue}>('/issues/' + encodeURIComponent(id) + '/withdraw', {withdrawn,...(expected_version===undefined?{}:{expected_version})}),
  attachments: (id: string, signal?: AbortSignal) => request<{items: Attachment[]}>('/issues/' + encodeURIComponent(id) + '/attachments', undefined, signal),
  async upload(id: string, image: {id: string; file: File}) {
    return feedbackTransport(async signal=>{const response=await nativeFetch(root+'/issues/'+encodeURIComponent(id)+'/attachments',{signal,method:'POST',headers:{'Content-Type':image.file.type,'X-Attachment-Id':image.id},body:image.file});return readFeedbackPacket<{attachment:Attachment;created:boolean}>(response,signal);});
  },
  async image(id: string, aid: string, signal?: AbortSignal) {
    return feedbackTransport(async current=>{
    const response = await nativeFetch(root + '/issues/' + encodeURIComponent(id) + '/attachments/' + encodeURIComponent(aid), {signal:current,cache:'no-store'});
    if(!response.ok)await readFeedbackPacket(response,current);
    const bytes=await readFeedbackBytes(response,5*1024*1024,current),blob=new Blob([bytes],{type:response.headers.get('content-type')||''});current.throwIfAborted();
    if(!['image/png','image/jpeg','image/webp'].includes(blob.type)||blob.size>5*1024*1024)throw new FeedbackError('invalid_image','图片响应无效。');
    return blob;},signal);
  },
  reports: (offset = 0, signal?: AbortSignal) => request<Page<WeeklyMeta>>('/weekly-reports?offset=' + offset + '&limit=10', undefined, signal),
  report: (id: string, signal?: AbortSignal) => request<{report: WeeklyReport}>('/weekly-reports/' + encodeURIComponent(id), undefined, signal),
};
function query(filters: CommonFilters) { const params=new URLSearchParams();for(const [key,value] of Object.entries(filters))if(value)params.set(key,value);return params; }
export const categoryLabels: Record<string,string> = {auto:'自动（公开摘要关键词规则）',product:'产品问题',bug:'故障缺陷',service:'服务咨询',feature:'功能建议',other:'其他'};
export const statusLabels:Record<string,string>={new:'待处理',in_progress:'跟进中',resolved:'已解决',deferred:'暂缓',closed:'已关闭'};
export const statusOptions=(extended=false)=>Object.entries(statusLabels).filter(([value])=>extended||!['deferred','closed'].includes(value));
export function feedbackErrorMessage(error: unknown) {
  if (error instanceof FeedbackError) {
    if(error.code==='workflow_upgrade_required')return '处理功能待升级，原文和历史资料仍可查看。';
    if(error.code==='handling_version_conflict')return '处理记录已更新，请核对最新记录后继续；输入已保留。';
    if(error.code==='source_changed')return '原文已更新，请核对最新内容后继续；输入已保留。';
    if(error.code==='operation_conflict')return '操作编号发生冲突，请核对本次结果后继续，勿重复提交。';
    if(error.code==='draft_not_found'||error.code==='draft_expired')return '反馈草稿已失效，请回到会话重新整理';
    if(error.code==='draft_scope_changed')return '账号或服务器已切换，请重新打开反馈草稿';
    if(error.code==='draft_submission_locked')return '这份草稿已有提交尝试，请关闭后重新打开以继续原提交';
    if(error.code==='draft_capacity_reached')return '反馈草稿数量已达上限，请打开并丢弃不需要的草稿后重试';
    if(error.code==='draft_storage_failed')return '草稿暂时无法保存，输入已保留，请稍后重试';
    if(error.code==='issue_version_conflict')return '这条反馈已被其他人更新，本次输入已保留。请加载最新记录后对比，再决定是否重新应用。';
    if(error.code==='issue_version_required')return '请先加载最新反馈版本后再保存。';
    if(error.code==='invalid_feedback_option')return '所选常用选项已更新或停用，请刷新选项后重新选择；描述和截图已保留。';
    if(error.code==='export_too_large')return '当前筛选超过 1000 条，请缩小范围后导出。';
    if(error.code==='mobile_source_conflict')return '该 App 原始编号已接入，但原始内容发生变化。本次未覆盖已有跟进记录，请核对来源数据。';
    if (error.code === 'feature_upgrade_required') return '服务器尚未支持此功能，请联系管理员升级。';
    if (error.code === 'feedback_unavailable') return '反馈服务暂时不可用，请检查连接后重试。';
    if (error.code === 'not_authenticated' || error.code === 'session_expired') return '登录已过期，请重新登录。未提交的草稿会保留。';
    if (error.code === 'rate_limited') return '操作较频繁，请稍后重试。';
    if (error.code === 'request_timeout') return '请求超时，请检查连接后重试。未提交的内容会保留。';
    if (error.code === 'request_too_large') return '提交内容过大，请缩短文本或减少附件后重试。';
    if (error.code === 'forbidden') return '你无权查看该原文或执行此操作。';
    if (error.code === 'issue_withdrawn') return '反馈已撤回，不能修改或上传。原文和截图仍保留，提交人或管理员恢复后可继续。';
    const safeValidationCodes=['invalid_request','invalid_image','invalid_attachment','invalid_feedback_option','invalid_response','image_unavailable','upload_failed','export_failed','invalid_feedback','ai_not_enabled','ai_unavailable','ai_timeout','ai_response_invalid','vision_not_supported'];
    return safeValidationCodes.includes(error.code)&&error.message.length<=240&&!/[<>]|Traceback|\bat\s+\S+\([^)]*:\d+|https?:\/\/|SQLITE_|\bSELECT\b/i.test(error.message)?error.message:'操作暂时未完成，请稍后重试。';
  }
  if(error instanceof TypeError)return '无法连接反馈服务，请检查网络后重试。未提交的内容会保留。';
  if(error instanceof Error&&error.name==='TimeoutError')return '请求超时，请检查连接后重试。未提交的内容会保留。';
  if(error instanceof Error&&error.message.length<=240&&/[\u3400-\u9fff]/.test(error.message)&&!/[<>\r\n]|Traceback|\bat\s+\S+\([^)]*:\d+|https?:\/\/|SQLITE_|\bSELECT\b|invoking remote method/i.test(error.message))return error.message;
  return '操作暂时未完成，请稍后重试。';
}

export const appAiStateLabels:Record<string,string>={ready:'已整理',failed:'失败',pending:'进行中',stale:'待更新',unprocessed:'未开始'};
export const appReviewStateLabels:Record<string,string>={organized:'已整理',pending:'待整理'};

import {normalizeAppUserContext} from './appUserContext';
import {validHandlingRecord,type AppWorkflowContext,type AppHandlingRecord,type AppHandlingSummary,type HandlingEventPage,type HandlingMutation,type HandlingMutationResult,type HandlingActor} from './appHandlingTypes';
import {nativeFetch} from '../shared/nativeFetch.mjs';
export type AppAnalysisState='queued'|'processing'|'ready'|'failed'|'needs_review'|'stale';
export type AppModule='app'|'device'|'connectivity'|'data'|'other'|'unknown';
export type AppProblemType='bug'|'usage'|'feature'|'other'|'unknown';
export type AppServerFilters={analysis_module?:string;analysis_type?:string;state?:string;date_from?:string;date_to?:string;q?:string;handling_status?:string;assignee_id?:string;priority?:string;followed?:string;backlog?:string};
export type AppScope={from:string;timezone:string};
export type AppDisplayTranslation={version:1;target_language:'zh';policy_id:'app-display-zh-1';state:'ready';origin_result_id:string;generated_at:number};
export type AppAnalysis={display_translation?:AppDisplayTranslation;state:AppAnalysisState;result_id?:string|null;origin_result_id?:string|null;source_hash?:string|null;title?:string|null;summary?:string|null;module?:AppModule|null;problem_type?:AppProblemType|null;generated_at?:number|string|null;method?:string|null;error_code?:string|null;review_state?:string;reviewed_at?:number|string|null;evidence?:{text:string;source_start?:number;source_end?:number}[]};
export type AppContextDiagnosticReason='invalid_display_field'|'missing_binding_id'|'missing_product_id'|'upstream_limit';
export type AppContextDiagnostic={stage:'account'|'contacts'|'devices';reason:AppContextDiagnosticReason;count:number};
export type AppContextState='ready'|'partial'|'unavailable'|'forbidden';
export type AppUserContext={schema_version:1;source_kind?:'business_server_readonly'|'synthetic_demo'|null;state:AppContextState;reason?:'verified_schema_required'|'sql_permission_required'|'source_unavailable'|'not_found'|'identity_changed'|'binding_semantics_unverified';as_of:number|null;uid:string;account:{diagnostic_reasons?:AppContextDiagnosticReason[];state:AppContextState;account_language:string|null};contacts:{diagnostic_reasons?:AppContextDiagnosticReason[];version?:2;can_view_full?:boolean;email?:string|null;phone?:string|null;state:AppContextState;email_masked:string|null;phone_masked:string|null;can_view:boolean};devices:{diagnostic_reasons?:AppContextDiagnosticReason[];state:AppContextState;complete:boolean;relation:'current_binding'|'unverified_binding'|null;items:{product_id:string;product_code:string|null;product_type:string|null;model:string|null;firmware:string|null;device_serial?:string|null;sn?:string|null;display_model?:string|null;display_model_source?:'product_info.device_serial'|null;firmware_state?:'decoded'|'empty'|'decode_error';binding_id?:string|null;device_type?:string|null;model_code?:string|null;bound_at:string|null}[]}};
export type AppUserContextBatch={schema_version:1;viewer_scope:string;as_of:number;items:AppUserContext[];complete:boolean;truncated:boolean;diagnostics?:AppContextDiagnostic[]};
export type AppFeedbackPresentation={version:1;language:'zh'|'en'|'other'|'unknown';duplicate:{key:string;count:number}|null};
export type AppServerItem=AppWorkflowContext&{presentation?:AppFeedbackPresentation;handling?:AppHandlingRecord;user_context?:AppUserContext;can_manage_classification?:boolean;can_probe_queued_classification?:boolean;id:string;source_id:string;source:{source_hash?:string;userid:string|null;content_preview?:string;content?:string|null;create_time:string|null;update_time:string|null;attachment_count:number};analysis:AppAnalysis & {job_version?:number|null;attempts?:number};review_version:number};
export type ClassificationReview={module:AppModule;problem_type:AppProblemType;title:string;summary:string};
export type ReviewRequest=ClassificationReview & {expected_source_hash:string;expected_review_version:number};
export type RetryRequest={expected_source_hash:string;expected_job_version:number;acknowledge_possible_charge:true};
export type AppServicePart={state?:string;backfill_pending?:boolean;queue_depth?:number;last_heartbeat_at?:number|string|null;next_retry_at?:number|null;enabled?:boolean;last_success_at?:number|string|null;last_attempt_at?:number|string|null;error_code?:string|null;message?:string};
export type AppServerService={sync:AppServicePart;worker:AppServicePart;ai:AppServicePart};
export type AppServerOverview=AppWorkflowContext&{handling?:AppHandlingSummary;schema_version:1;scope:AppScope;counts:{total:number;ready:number;queued:number;processing:number;failed:number;needs_review:number;stale:number;missing_userid:number};coverage:{classified:number;total:number};module_counts:{module:AppModule|'unclassified';count:number}[];problem_type_counts:{problem_type:AppProblemType|'unclassified';count:number}[];trend:{date:string;count:number}[];trend_bucket?:'day'|'week'|'month'|'year';service:AppServerService};
export type AppServerPage=AppWorkflowContext&{presentation?:{version:1;duplicate_scope:'current_page';language_method:'text_script_rules'};schema_version:1;scope:AppScope;total:number;offset:number;limit:number;items:AppServerItem[]};
export type AppServerAttachment={id:string;name:string;state:'available'|'unavailable';reason?:string|null};
export class AppServerError extends Error{constructor(public code:string,message:string,public status?:number){super(message);}}
const root='/api/assistant/app-feedback/v1';
export const moduleLabels:Record<string,string>={app:'App',device:'设备',connectivity:'连接',data:'数据与报告',other:'其他模块',unknown:'模块待确认',unclassified:'未分类'};
export const problemTypeLabels:Record<string,string>={bug:'Bug',usage:'使用问题',feature:'功能需求',other:'其他类型',unknown:'类型待确认',unclassified:'未分类'};
export const analysisStateLabels:Record<AppAnalysisState,string>={queued:'待分类',processing:'分类中',ready:'已分类',failed:'暂未完成',needs_review:'待确认',stale:'原反馈已更新'};
export function serverServiceReason(part:AppServicePart,label:string){const reasons:Record<string,string>={ai_output_truncated:'分类结果未完整返回，暂未完成分类。',ai_unexpected_finish:'分类服务未正常完成本次请求。',ai_empty_content:'分类服务没有返回可用结果。',ai_invalid_json:'分类服务返回的格式不符合要求。',ai_response_shape:'分类结果结构未通过校验。',ai_item_validation_failed:'部分分类结果未通过内容核验，原文已保留。',ai_auth_failed:'模型服务鉴权失败，请检查服务器模型配置。',ai_request_rejected:'模型服务拒绝请求，请检查服务器模型配置与额度。',rate_limited:'模型服务限流，服务器将按恢复时间继续处理。',ai_provider_failed:'模型服务返回异常，需要确认本次任务结果。',provider_transport_error:'模型调用连接中断，需要确认本次任务结果。',ai_output_budget_too_small:'模型输出预算不足，请调整服务器反馈模型配置。',source_not_configured:'服务器尚未配置反馈数据库连接。',source_read_failed:'反馈数据库读取失败，请检查服务器读取权限与连接。',ai_not_configured:'服务器尚未配置反馈分析模型。',ai_not_enabled:'服务器尚未启用反馈分析模型。',ai_rate_limited:'模型服务限流，服务器将按恢复时间继续处理。',ai_timeout:'模型响应超时，原始反馈已保留。',invalid_ai_response:'模型结果未通过校验，需要服务器处理或复核。',ai_response_invalid:'模型结果未通过校验，需要服务器处理或复核。',source_unavailable:'数据库源暂不可用，请检查服务器连接。',source_forbidden:'服务器读取账号没有访问反馈源的权限。'};if(part.error_code)return reasons[part.error_code]||'服务状态异常，需要管理员检查服务器任务记录。';if(label==='AI 服务'&&part.enabled===false)return '尚无已启用的模型状态，请检查服务器反馈模型配置和后台任务。';if(part.state==='stale')return '最近状态已过期，请检查服务器后台任务是否仍在运行。';return '';}
export function effectiveRetractionErrorText(error:unknown){const code=error instanceof AppServerError?error.code:'';return ({effective_already_retracted:'这次跟进记录已撤销。',effective_event_not_eligible:'这条记录不支持撤销。',effective_event_not_found:'这条跟进记录已不存在，请刷新。',return_queue_first:'请先退出跟进，再撤销这条记录。',terminal_record:'请先重新打开反馈，再撤销这条记录。',reason_required:'请填写撤销原因。'} as Record<string,string>)[code]||'';}
export function appServerErrorText(error:unknown){
 const effective=effectiveRetractionErrorText(error);if(effective)return effective;
 const code=error instanceof AppServerError?error.code:'';
 if(['feature_upgrade_required','app_feedback_upgrade_required'].includes(code))return '服务器尚未部署 App 反馈服务，请完成服务器升级后刷新。';
 if(['session_expired','not_authenticated','unauthorized','desktop_login_required'].includes(code))return '登录已过期，请重新登录后查看服务器反馈。';
 if(code==='not_found')return '服务器未找到这条反馈，请返回列表刷新。';
 if(code==='forbidden')return '当前账号没有查看服务器 App 反馈的权限。';
 if(code==='desktop_required')return '请在已登录的 Somnus 客户端查看服务器 App 反馈。';
 if(code==='settings_changed')return '服务器或账号已切换，请刷新后重新读取反馈。';
 if(code==='invalid_pipeline_response')return '服务器尚未返回兼容的 App 反馈服务，请完成部署或检查服务地址。';
 if(code==='invalid_response')return '服务器反馈格式不兼容，请检查服务版本后刷新。';
 if(code==='image_unavailable')return '原截图暂不可用，服务器尚未取得可访问的图片。';
 return '服务器 App 反馈暂不可用，请检查连接后刷新。';
}
function query(filters:AppServerFilters){const q=new URLSearchParams();for(const [key,value] of Object.entries(filters))if(value)q.set(key,value);return q;}
async function get<T>(path:string,signal?:AbortSignal):Promise<T>{
 const response=await nativeFetch(root+path,{method:'GET',cache:'no-store',signal});
 let packet:any;try{packet=await response.json();}catch{throw new AppServerError('invalid_response','Invalid server feedback response');}
 signal?.throwIfAborted();
 if(!response.ok)throw new AppServerError(response.status===404&&(path.startsWith('/overview')||path.startsWith('/items?'))?'app_feedback_upgrade_required':packet.error?.code||'app_feedback_unavailable','Server App feedback unavailable',response.status);
 return packet as T;
}
function version<T extends {schema_version:number}>(packet:T):T{if(packet.schema_version!==1)throw new AppServerError('invalid_response','Unsupported App feedback version');return packet;}
const count=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
const invalid=()=>{throw new AppServerError('invalid_response','Invalid App feedback contract');};
export function validateServerAppItem(item:AppServerItem):AppServerItem{
 if(item?.handling!==undefined&&!validHandlingRecord(item.handling))invalid();
 if(!item||typeof item.id!=='string'||!item.id||typeof item.source_id!=='string'||!item.source||!item.analysis||!count(item.source.attachment_count)||!Object.hasOwn(analysisStateLabels,item.analysis.state)||!count(item.review_version))invalid();
 if(item.source.userid!==null&&typeof item.source.userid!=='string')invalid();
 if(item.can_manage_classification!==undefined&&typeof item.can_manage_classification!=='boolean')invalid();
 if(item.can_probe_queued_classification!==undefined&&typeof item.can_probe_queued_classification!=='boolean')invalid();
 if(item.analysis.job_version!=null&&!count(item.analysis.job_version)||item.analysis.attempts!==undefined&&!count(item.analysis.attempts))invalid();
 for(const value of [item.source.content_preview,item.source.create_time,item.source.update_time,item.analysis.title,item.analysis.summary,item.analysis.source_hash,item.analysis.result_id])if(value!=null&&typeof value!=='string')invalid();
 if(item.analysis.evidence!=null&&(!Array.isArray(item.analysis.evidence)||item.analysis.evidence.some(part=>!part||typeof part.text!=='string')))invalid();
 if(item.source.content!==undefined&&item.source.content!==null&&typeof item.source.content!=='string')invalid();
 if(item.analysis.module!=null&&(!Object.hasOwn(moduleLabels,item.analysis.module)||String(item.analysis.module)==='unclassified'))invalid();
 if(item.analysis.problem_type!=null&&(!Object.hasOwn(problemTypeLabels,item.analysis.problem_type)||String(item.analysis.problem_type)==='unclassified'))invalid();
 if(item.user_context===undefined)return item;const {user_context:context,...safe}=item;const normalized=normalizeAppUserContext(context,item.source.userid);return normalized?{...safe,user_context:normalized}:safe;
}
export function validateServerAppOverview(value:AppServerOverview):AppServerOverview{
 version(value);
 if(value.workflow_version===1&&value.handling_supported===true){const h=value.handling;if(!h||!h.counts||!h.ratios||!Array.isArray(h.status_distribution)||!Array.isArray(h.top_pending))invalid();if(h){const counts=h.counts;if(counts.total!==value.counts.total||['total','new','in_progress','deferred','resolved','closed','unassigned','followed'].some(key=>!count(counts[key as keyof typeof counts]))||counts.new+counts.in_progress+counts.deferred+counts.resolved+counts.closed!==counts.total)invalid();for(const ratio of Object.values(h.ratios)){if(!ratio||!count(ratio.numerator)||ratio.denominator!==counts.total||ratio.numerator>ratio.denominator||(ratio.denominator?typeof ratio.value!=='number'||Math.abs(ratio.value-ratio.numerator/ratio.denominator)>1e-8:ratio.value!==null))invalid();}}}
 if(!value.scope||value.scope.from!=='2026-11-01'||value.scope.timezone!=='Asia/Shanghai'||!value.counts||!value.coverage||!value.service)invalid();
 for(const key of ['total','ready','queued','processing','failed','needs_review','stale','missing_userid'] as const)if(!count(value.counts[key]))invalid();
 if(['ready','queued','processing','failed','needs_review','stale'].reduce((sum,key)=>sum+value.counts[key as keyof typeof value.counts],0)!==value.counts.total||value.counts.missing_userid>value.counts.total)invalid();
 if(!count(value.coverage.classified)||value.coverage.total!==value.counts.total||value.coverage.classified>value.counts.total||value.coverage.classified!==value.counts.ready)invalid();
 for(const [rows,key,labels] of [[value.module_counts,'module',moduleLabels],[value.problem_type_counts,'problem_type',problemTypeLabels]] as const){if(!Array.isArray(rows))invalid();const values=rows as unknown as Record<string,unknown>[];if(values.some(row=>typeof row[key]!=='string'||!Object.hasOwn(labels,row[key] as string)||!count(row.count))||values.reduce((sum,row)=>sum+Number(row.count),0)!==value.counts.total||new Set(values.map(row=>row[key])).size!==values.length)invalid();}
 if(!Array.isArray(value.trend)||value.trend.some(row=>!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||!count(row.count)))invalid();
 return value;
}
async function classificationWrite(id:string,scope:string,action:'review'|'retry',body:ReviewRequest|RetryRequest,signal:AbortSignal){
 if(!/^[a-f0-9]{64}$/.test(scope))throw new AppServerError('settings_changed','Missing viewer scope',409);
 const response=await nativeFetch(root+'/items/'+encodeURIComponent(id)+'/'+action,{
  method:'POST',cache:'no-store',signal,
  headers:{'Content-Type':'application/json','X-Somnus-Viewer-Scope':scope},body:JSON.stringify(body),
 });
 const packet=await response.json().catch(()=>{throw new AppServerError('invalid_response','Missing classification response',response.status);});
 if(!response.ok)throw new AppServerError(packet?.error?.code||'classification_unavailable','Classification update failed',response.status);
 if(packet?.viewer_scope!==scope)throw new AppServerError('settings_changed','Viewer changed',409);
 if(action==='retry'?packet.queued!==true:packet.review_version!==(body as ReviewRequest).expected_review_version+1)invalid();
}
export function contextIdentityFailure(error:unknown){return error instanceof AppServerError&&(error.status===401||['settings_changed','session_expired','not_authenticated','desktop_login_required','unauthorized'].includes(error.code));}
const contextErrorCodes=new Set(['invalid_user_context_response','invalid_user_context_request','invalid_response','invalid_request','user_context_unavailable','sql_forbidden','sql_permission_required','sql_query_rejected','sql_rejected','sql_disabled','account_sql_unavailable','routing_disabled','connection_failed','tls_error','timeout','settings_changed','session_expired','not_authenticated','desktop_login_required','unauthorized','feature_upgrade_required','app_feedback_upgrade_required','not_found','response_too_large','request_too_large','source_unavailable','rate_limited']);
export function appUserContextDiagnostic(error:unknown){return {errorCode:error instanceof AppServerError&&contextErrorCodes.has(error.code)?error.code:'user_context_unavailable',errorStatus:error instanceof AppServerError&&typeof error.status==='number'&&Number.isInteger(error.status)&&error.status>=400&&error.status<=599?error.status:undefined};}
export function appUserContextError(error:unknown){if(error instanceof AppServerError){if(error.status===403||['sql_forbidden','sql_permission_required'].includes(error.code))return '暂无资料读取权限';if(error.status===404||['feature_upgrade_required','app_feedback_upgrade_required'].includes(error.code))return '资料读取功能待接入';const labels:Record<string,string>={invalid_user_context_response:'资料字段暂时无法读取，请重试',invalid_response:'资料格式暂不可用，请重试',invalid_user_context_request:'资料请求未完成，请刷新重试',invalid_request:'资料请求未完成，请刷新重试',timeout:'资料读取超时，请重试',connection_failed:'资料连接失败，请重试',tls_error:'资料连接验证失败，请检查服务器连接',routing_disabled:'资料读取尚未启用',rate_limited:'读取较频繁，请稍后重试',settings_changed:'账号已变化，请重新读取'};if(labels[error.code])return labels[error.code];}return '资料读取失败，请重试';}
export const serverAppFeedbackApi={
 async userContexts(uids:string[],scope:string,signal?:AbortSignal):Promise<AppUserContextBatch>{if(!/^[a-f0-9]{64}$/.test(scope)||!uids.length||uids.length>25||new Set(uids).size!==uids.length||uids.some(uid=>typeof uid!=='string'||!/^(?:0|[1-9][0-9]{0,19})$/.test(uid)))throw new AppServerError('invalid_request','Invalid profile batch');const response=await nativeFetch(root+'/user-context',{method:'POST',cache:'no-store',signal,headers:{'Content-Type':'application/json','X-Somnus-Viewer-Scope':scope},body:JSON.stringify({uids})});const value=await response.json().catch(()=>{throw new AppServerError('invalid_response','Invalid profile response');});signal?.throwIfAborted();if(!response.ok)throw new AppServerError(value?.error?.code||'user_context_unavailable','Profile read failed',response.status);if(value?.viewer_scope!==scope)throw new AppServerError('settings_changed','Viewer changed',409);if(value.schema_version!==1||!Number.isFinite(value.as_of)||value.as_of<0||typeof value.complete!=='boolean'||typeof value.truncated!=='boolean'||value.complete&&value.truncated||!Array.isArray(value.items)||value.items.length>uids.length||value.complete&&value.items.length!==uids.length)invalid();const seen=new Set<string>(),items:AppUserContext[]=[];for(const entry of value.items){if(!entry||!uids.includes(entry.uid)||seen.has(entry.uid)||entry.source_kind!=='business_server_readonly'||entry.devices?.relation==='current_binding')invalid();const safe=normalizeAppUserContext(entry,entry.uid);if(!safe)invalid();seen.add(entry.uid);items.push(safe!);}const diagnostics:AppContextDiagnostic[]=[];if(value.diagnostics!==undefined){if(!Array.isArray(value.diagnostics)||value.diagnostics.length>100)invalid();for(const d of value.diagnostics){if(!d||!['account','contacts','devices'].includes(d.stage)||!['invalid_display_field','missing_binding_id','missing_product_id','upstream_limit'].includes(d.reason)||!Number.isSafeInteger(d.count)||d.count<1||d.count>5000)invalid();diagnostics.push({stage:d.stage,reason:d.reason,count:d.count});}}return {schema_version:1,viewer_scope:scope,as_of:value.as_of,items,complete:value.complete,truncated:value.truncated,diagnostics};},

 review:(id:string,scope:string,body:ReviewRequest,signal:AbortSignal)=>classificationWrite(id,scope,'review',body,signal),
 retry:(id:string,scope:string,body:RetryRequest,signal:AbortSignal)=>classificationWrite(id,scope,'retry',body,signal),
 overview:async(filters:AppServerFilters,signal?:AbortSignal)=>validateServerAppOverview(await get<AppServerOverview>('/overview?'+query(filters),signal)),
 async items(filters:AppServerFilters,offset=0,signal?:AbortSignal,limit=20){const value=version(await get<AppServerPage>('/items?'+query({...filters})+'&offset='+offset+'&limit='+limit,signal));if(!value.scope||value.scope.from!=='2026-11-01'||!count(value.total)||value.offset!==offset||!count(value.limit)||value.limit!==limit||!Array.isArray(value.items)||value.items.length>value.limit||value.items.length>value.total)invalid();value.items=value.items.map(validateServerAppItem);if(new Set(value.items.map(item=>item.id)).size!==value.items.length)invalid();return value;},
 item:async(id:string,signal?:AbortSignal)=>{const item=validateServerAppItem(await get<AppServerItem>('/items/'+encodeURIComponent(id),signal));if(item.id!==id)invalid();return item;},
 raw:(id:string,signal?:AbortSignal)=>get<{id:string;source_revision:string;raw:Record<string,unknown>}>('/items/'+encodeURIComponent(id)+'/raw',signal),
 attachments:(id:string,signal?:AbortSignal)=>get<{id:string;items:AppServerAttachment[]}>('/items/'+encodeURIComponent(id)+'/attachments',signal),
 async handling(id:string,body:HandlingMutation):Promise<HandlingMutationResult>{const response=await nativeFetch(root+'/items/'+encodeURIComponent(id)+'/handling',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});let packet:any;try{packet=await response.json();}catch{throw new AppServerError('invalid_response','保存结果未确认',response.status);}if(!response.ok)throw new AppServerError(packet.error?.code||'handling_unavailable','保存未完成',response.status);if(packet.workflow_version!==1||packet.receipt?.operation_id!==body.operation_id||!validHandlingRecord(packet.handling)||typeof packet.receipt?.event_id!=='string')throw new AppServerError('invalid_response','保存结果未确认');return packet;},
 handlingOperation:async(id:string,operationId:string)=>{const value=await get<HandlingMutationResult>('/items/'+encodeURIComponent(id)+'/handling/operations/'+encodeURIComponent(operationId));if(value.workflow_version!==1||value.receipt?.operation_id!==operationId||!validHandlingRecord(value.handling))invalid();return value;},
 handlingEvents:(id:string,offset=0,signal?:AbortSignal)=>get<HandlingEventPage>('/items/'+encodeURIComponent(id)+'/handling/events?offset='+offset+'&limit=20',signal),
 assignees:(signal?:AbortSignal)=>get<{workflow_version:1;items:HandlingActor[]}>('/assignees',signal),
 serviceStatus:(signal?:AbortSignal)=>get<AppServerService>('/service-status',signal),
 async image(id:string,aid:string,signal?:AbortSignal){const response=await nativeFetch(root+'/items/'+encodeURIComponent(id)+'/attachments/'+encodeURIComponent(aid),{method:'GET',cache:'no-store',signal});if(!response.ok)throw new AppServerError(response.status===403?'forbidden':'image_unavailable','Image unavailable');const blob=await response.blob();signal?.throwIfAborted();if(!['image/png','image/jpeg','image/webp','image/gif'].includes(blob.type)||blob.size>10*1024*1024)throw new AppServerError('image_unavailable','Invalid source image');return blob;},
};

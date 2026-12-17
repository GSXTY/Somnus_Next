import {businessIssueTypes,type StructuredFeedback,type NewIssue,type FeedbackOptions} from './feedbackApi';
export function emptyStructuredFeedback():StructuredFeedback {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const part=(key:string)=>parts.find(item=>item.type===key)?.value;
  return {feedback_date:part('year')+'-'+part('month')+'-'+part('day'),firmware_version:'',issue_type:'',user_uid:'',customer_name:'',customer_tier:'',channel:'',description:''};
}
export function sharedPreviewFromDescription(description:string,product:string) {
  const text=description.trim();return {title:(text.split(/[。！？\n]/)[0]||product+'反馈').slice(0,100),summary:text.slice(0,1200)};
}
export function prepareFeedbackSubmission(fields:Omit<NewIssue,'client_id'>,detail:StructuredFeedback,options:{complete:boolean;supported:boolean;reviewed:boolean;previewReady:boolean;notes:string;resolution:string}):Omit<NewIssue,'client_id'> {
 if(options.complete&&!options.supported)throw Error('当前服务尚未支持选项校验，请升级后保存；本次输入已保留。');
 if(options.complete&&!detail.description.trim())throw Error('请填写问题描述。');
 if(!options.complete&&(!fields.title.trim()||!fields.summary.trim()))throw Error('请填写标题和摘要。');
 if(!options.complete&&!options.reviewed)throw Error('请确认反馈内容。');
 if(options.complete&&['deferred','closed'].includes(fields.status||'')&&!fields.reason?.trim())throw Error('暂缓或关闭必须填写原因');
 if(options.complete&&(!detail.issue_type.trim()||detail.issue_type.length>80))throw Error('请选择问题类型');
 if(options.complete&&(!/^\d{4}-\d{2}-\d{2}$/.test(detail.feedback_date)||detail.feedback_date<'2020-01-01'||detail.feedback_date>'2100-12-31'))throw Error('请填写有效反馈日期');
 if(options.complete&&new TextEncoder().encode(detail.description).length>256*1024)throw Error('问题描述超过256KiB');
 const {structured:oldDetail,share_description:oldShare,notes:oldNotes,resolution:oldResolution,status:initialStatus,reason:initialReason,resolved_at:initialResolved,closed_at:initialClosed,...base}=fields;
 if(!options.complete)return {...base,title:fields.title.trim(),summary:fields.summary.trim()};
 const {source_name:oldName,...manual}=base;
 return {...manual,...sharedPreviewFromDescription(detail.description,fields.product),source:'manual',raw_text:'',structured:{...detail},...(initialStatus?{status:initialStatus}:{}),...(['deferred','closed'].includes(initialStatus||'')&&initialReason?{reason:initialReason}:{}),...(initialStatus==='resolved'&&initialResolved!==undefined?{resolved_at:initialResolved}:{}),...(initialStatus==='closed'&&initialClosed!==undefined?{closed_at:initialClosed}:{}),share_description:true,notes:options.notes,resolution:options.resolution};
}
export function FeedbackChoice({label,value,choices,legacyValue,disabled,onChange,required=false}:{label:string;value:string;choices?:readonly string[];legacyValue?:string;disabled:boolean;onChange(value:string):void;required?:boolean}){
 const historical=legacyValue&&!choices?.includes(legacyValue)?legacyValue:undefined;
 return <label className="fb-field">{label}<select aria-label={label} value={value} required={required} disabled={disabled||!choices||(!choices.length&&!value&&!historical)} onChange={e=>onChange(e.target.value)}><option value="" disabled={required}>{!choices?'正在读取选项':!choices.length?(required?'管理员尚未配置':'未配置（可留空）'):required?'请选择（必填）':'未选择（可留空）'}</option>{value&&choices&&!choices.includes(value)&&value!==historical&&<option value={value} disabled>{value}（已停用，请重新选择）</option>}{historical&&<option value={historical}>{historical}（历史值）</option>}{choices?.map(item=><option key={item} value={item}>{item}</option>)}</select>{!choices&&<small>请在上方读取常用选项</small>}{choices?.length===0&&<small>{required?'请联系管理员配置问题类型':'选填，可留空；由管理员配置'}</small>}</label>;
}
export function FeedbackTrackerFields({value,reporter,product,notes,resolution,disabled,onChange,onProduct,onNotes,onResolution,options}:{options?:FeedbackOptions;value:StructuredFeedback;reporter:string;product:string;notes:string;resolution:string;disabled:boolean;onChange(value:StructuredFeedback):void;onProduct(value:string):void;onNotes(value:string):void;onResolution(value:string):void;onGenerate?():void}) {
 const set=(key:keyof StructuredFeedback,next:string)=>onChange({...value,[key]:next});
 return <section className="fb-tracker-fields"><section className="fb-form-section"><h3>基本信息</h3><div className="fb-form-row"><label className="fb-field">反馈日期<input type="date" value={value.feedback_date} disabled={disabled} onChange={e=>set('feedback_date',e.target.value)}/></label><label className="fb-field">提交人<input value={reporter} readOnly/></label></div>
 <div className="fb-form-row"><label className="fb-field">用户 UID<input maxLength={80} value={value.user_uid} disabled={disabled} onChange={e=>set('user_uid',e.target.value)} placeholder="选填，保留完整字符串"/></label><FeedbackChoice label="客户等级" value={value.customer_tier} choices={options?.customer_tiers} disabled={disabled} onChange={next=>set('customer_tier',next)}/></div>
 <div className="fb-form-row"><FeedbackChoice label="产品型号" value={product} choices={options?.product_models} disabled={disabled} onChange={onProduct}/><FeedbackChoice label="固件版本" value={value.firmware_version} choices={options?.firmware_versions} disabled={disabled} onChange={next=>set('firmware_version',next)}/></div>
 <div className="fb-quickchips">{options?.product_models.slice(0,8).map(item=><button type="button" className="fb-chip" key={item} disabled={disabled} aria-pressed={product===item} onClick={()=>onProduct(item)}>{item}</button>)}</div>
 <div className="fb-form-row"><FeedbackChoice label="问题类型" required value={value.issue_type} choices={options?.issue_types} disabled={disabled} onChange={next=>set('issue_type',next)}/><FeedbackChoice label="问题模块" value={value.module||''} choices={options?.modules} disabled={disabled} onChange={next=>set('module',next)}/></div>
 </section><section className="fb-form-section"><h3>问题描述</h3><label className="fb-field fb-description-field"><span className="fb-sr-only">问题描述</span><textarea rows={6} maxLength={100000} value={value.description} disabled={disabled} onChange={e=>set('description',e.target.value)} placeholder="描述发生的问题、使用情况及希望怎样处理"/></label>
 <details><summary>客户与反馈渠道（可选）</summary><div className="fb-form-row"><label className="fb-field">客户名称<input maxLength={120} value={value.customer_name} disabled={disabled} onChange={e=>set('customer_name',e.target.value)}/></label><label className="fb-field">反馈渠道<input maxLength={80} value={value.channel} disabled={disabled} onChange={e=>set('channel',e.target.value)}/></label></div></details>
 </section>
 </section>;
}

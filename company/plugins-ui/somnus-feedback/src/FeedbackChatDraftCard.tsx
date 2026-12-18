import {feedbackBatchDefinition} from './feedbackBatchTail.mjs';
import {useMemo,useState} from 'react';
import {openChatFeedbackDraft,openExcelFeedbackBatch} from '../../../page_design/frontend/src/feedback/feedbackNavigation';
export const CHAT_FEEDBACK_TOOLS=['mcp__team-feedback__prepare_feedback_draft','mcp__team_feedback_import__prepare_excel_feedback_batch','mcp__team_feedback_import__propose_excel_feedback_rows','mcp__team_feedback_import__read_excel_feedback_rows'] as const;
type ToolProps={toolName:string;phase:string;block:{kind?:string;isError?:boolean;content?:{type?:string;text?:string}[]}};
export function chatFeedbackReference({toolName,phase,block}:ToolProps){if(!(CHAT_FEEDBACK_TOOLS as readonly string[]).includes(toolName)||phase!=='result'||block?.kind!=='tool-result'||block.isError!==false)return;const text=block.content?.filter(part=>part.type==='text'&&typeof part.text==='string').map(part=>part.text).join('\n')||'';if(text.length>4096)return;try{const data=JSON.parse(text);if(data&&data.requires_confirmation===true&&data.status==='prepared'&&typeof data.draft_ref==='string'&&/^fd_[a-f0-9]{64}$/.test(data.draft_ref))return data.draft_ref as string;}catch{}}
export function chatFeedbackToolError(props:ToolProps){if(props.phase!=='result')return '';const labels:Record<string,string>={unsupported_format:'仅支持 XLSX，请将原表另存为 .xlsx 后上传',file_too_large:'文件超过10MB，请减少表格内容后上传',workbook_too_large:'工作簿内容超过读取范围，请缩小工作表范围后重试',unsafe_workbook:'工作簿含宏、外部引用或不安全内容，请另存为无外链的 XLSX',invalid_xlsx:'文件不是有效的 XLSX，请核对后重新上传',invalid_sheet:'所选工作表不存在，请重新指定工作表',invalid_mapping:'列映射无效，请核对表头和列位置',invalid_source:'未找到当前会话已授权的文件，请重新上传后整理',draft_capacity_reached:'反馈草稿已达上限，请先丢弃不需要的草稿',draft_expired:'反馈草稿已过期，请重新整理',draft_not_found:'反馈草稿不存在，请重新整理',invalid_request:'内容不完整，请补充问题描述后重试',not_authenticated:'请先登录 Somnus',session_expired:'登录已过期，请重新登录'};const text=props.block.content?.filter(item=>item.type==='text').map(item=>item.text||'').join('\n')||'';if(text.length<4096){try{const packet=JSON.parse(text),code=packet.error?.code||packet.code;if(typeof code==='string'&&labels[code])return labels[code];}catch{}for(const [code,message] of Object.entries(labels))if(text.includes(code))return message;}return props.block.isError?'整理失败，请检查输入并重试':'';}
export function FeedbackChatDraftCard(props:ToolProps){return (CHAT_FEEDBACK_TOOLS as readonly string[]).slice(1).includes(props.toolName)?<ExcelFeedbackCard {...props}/>:<SingleFeedbackCard {...props}/>;}
function SingleFeedbackCard(props:ToolProps){const ref=useMemo(()=>chatFeedbackReference(props),[props.toolName,props.phase,props.block]),[error,setError]=useState('');return <section aria-label="反馈草稿" style={{border:'1px solid #cfe3d8',borderRadius:9,padding:14,margin:'7px 0',maxWidth:'100%',font:'inherit'}}><strong>反馈草稿</strong><p style={{margin:'6px 0',fontSize:13}}>{ref?'已整理反馈草稿。打开后可审核内容或查看提交结果。':props.phase==='result'?chatFeedbackToolError(props)||'草稿未就绪，请重新整理。':'正在整理反馈…'}</p>{ref&&<button type="button" style={{padding:'7px 12px',borderRadius:6,border:'1px solid #23764b',background:'#edf7f1',color:'#205e3e',font:'inherit'}} onClick={()=>{try{setError('');openChatFeedbackDraft(ref);}catch{setError('无法打开草稿，请重试');}}}>查看反馈草稿</button>}{error&&<p role="alert">{error}</p>}</section>;}
export function registerFeedbackChatCards(ctx:{slots:{inject(name:string,setup:()=>()=>void):()=>void;register(options:Record<string,unknown>,component:(props:any)=>any):()=>void}}){const disposers=CHAT_FEEDBACK_TOOLS.map(key=>ctx.slots.inject('tool.call.toolview',()=>ctx.slots.register({name:'tool.call.toolview',key},FeedbackChatDraftCard)));return()=>disposers.reverse().forEach(dispose=>dispose());}

export function excelFeedbackReference(props:ToolProps){if(!(CHAT_FEEDBACK_TOOLS as readonly string[]).slice(1).includes(props.toolName)||props.phase!=='result'||props.block?.kind!=='tool-result'||props.block.isError!==false)return;const text=props.block.content?.filter(part=>part.type==='text').map(part=>part.text||'').join('\n')||'';if(text.length>8*1024*1024)return;try{const packet=JSON.parse(text);if(packet.requires_confirmation===true&&typeof packet.batch_ref==='string'&&/^fbx_[a-f0-9]{64}$/.test(packet.batch_ref))return packet.batch_ref as string;}catch{}}
const tableIcon = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9.5h18M3 15h18M9.5 9.5V20"/>
  </svg>
);
function ExcelFeedbackCard(props:ToolProps){
  const ref=excelFeedbackReference(props),[error,setError]=useState('');
  const ready=Boolean(ref),pending=props.phase!=='result';
  return <section className="fb-chat-excel-card" aria-label="表格反馈批次">
    <span className="fb-chat-excel-icon" aria-hidden="true">{tableIcon}</span>
    <div className="fb-chat-excel-body">
      <div className="fb-chat-excel-head">
        <strong>表格反馈草稿</strong>
        <span className={'fb-chat-excel-badge'+(ready?' is-ready':'')}>{ready?'待审核':pending?'处理中':'未就绪'}</span>
      </div>
      <p>{ready?'表格批次已准备，可查看来源、当前草稿与逐项提交记录。新反馈仍需审核后明确确认。':props.phase==='result'?chatFeedbackToolError(props)||'批次未就绪，请检查工具结果。':'正在读取并整理表格…'}</p>
      {ref&&<div className="fb-chat-excel-actions"><button type="button" className="fb-button" onClick={()=>{try{openExcelFeedbackBatch(ref);setError('');}catch{setError('无法打开批次，请重试');}}}>审核这批反馈</button></div>}
      {error&&<p role="alert" className="fb-error">{error}</p>}
    </div>
  </section>;
}

export function FeedbackBatchTail({turn}:{turn:{data:Map<string,{refs?:string[]}>}}){
  const refs=turn.data.get('somnus-feedback-batches')?.refs||[],[error,setError]=useState('');
  return refs.length?<section className="fb-chat-excel-card fb-chat-batch-tail" aria-label="本轮反馈审核入口">
    <span className="fb-chat-excel-icon" aria-hidden="true">{tableIcon}</span>
    <div className="fb-chat-excel-body">
      <div className="fb-chat-excel-head">
        <strong>表格反馈待审核</strong>
        <span className="fb-chat-excel-badge">{refs.length>1?`${refs.length} 个批次`:'待审核'}</span>
      </div>
      <p>查看本轮已整理批次及逐项提交状态；创建反馈仍需人工确认。</p>
      <div className="fb-chat-excel-actions">
        {refs.map((ref,index)=><button type="button" key={ref} className="fb-button" onClick={()=>{if((window as any).__somnusGateState?.phase!=='ready'){setError('请等待当前账号连接完成后再打开');return;}try{openExcelFeedbackBatch(ref);setError('');}catch{setError('无法打开批次，请重试');}}}>{refs.length>1?`审核第 ${index+1} 批`:'审核这批反馈'}</button>)}
      </div>
      {error&&<p role="alert" className="fb-error">{error}</p>}
    </div>
  </section>:null;
}
export function registerFeedbackBatchTail(ctx:any){const remove=ctx.uiConversation.events.register(feedbackBatchDefinition);const slot=ctx.slots.inject('conversation.chat.turnTail',()=>ctx.slots.register({name:'conversation.chat.turnTail',id:'somnus-feedback-batch-review'},FeedbackBatchTail));return()=>{slot();if(typeof remove==='function')remove();};}

import type {AppServerItem} from './serverAppFeedbackApi';
import {handlingActorName,handlingLabels,priorityLabels} from './appHandlingTypes';
import {feedbackPresentation,feedbackLanguageLabels,hasCurrentChineseSummary} from './appFeedbackPresentation';
import {productDisplayName,feedbackUserContext} from './AppFeedbackUserContext';
import {classificationResultState} from './AppFeedbackClassificationTags';
import {serverAppTime} from './ServerAppFeedbackDetail';

/** Device model and firmware for export; falls back to the type code when no model is known. */
function deviceSummary(item:AppServerItem){const context=feedbackUserContext(item),devices=context?.devices?.items||[];return devices.map(d=>{const name=productDisplayName(d),firmware=d.firmware?` 固件 ${d.firmware}`:'';return name+firmware;}).join(' / ');}

export const feedbackCsvCell=(value:unknown)=>{const raw=value===null||value===undefined?'':String(value);const text=/^[\s\u0000-\u001f\u007f\u200b-\u200d\u2060]*[=+@-]/u.test(raw)?"'"+raw:raw;return /[",\r\n]/.test(text)?'"'+text.replaceAll('"','""')+'"':text;};

/** Export the currently visible rows as CSV (UTF-8 with BOM so Excel opens Chinese correctly). */
export function feedbackCsv(items:AppServerItem[]):string{
 const header=['反馈日期','编号','UID','设备（历史关联）','原文预览','摘要来源','当前有效摘要','处理状态','负责人','优先级','语言'];
 const rows=items.map(item=>{const a=item.analysis,h=item.handling,p=feedbackPresentation(item);return [
  item.source.create_time?serverAppTime(item.source.create_time):'',
  '#'+item.source_id,
  item.source.userid||'',
  deviceSummary(item),
  item.source.content??item.source.content_preview??'',
  classificationResultState(a,item.source.source_hash)==='ready'?(a.method==='human_review'?'人工复核':hasCurrentChineseSummary(item)?'AI 中文摘要':'AI 摘要'):'',
  classificationResultState(a,item.source.source_hash)==='ready'?a.summary||'':'',
  h?handlingLabels[h.status]||h.status:'',
  h?.assignee?handlingActorName(h.assignee):'',
  h?priorityLabels[h.priority]||h.priority:'',
  feedbackLanguageLabels[p.language]||'',
 ]});
 return '\uFEFF'+[header,...rows].map(row=>row.map(feedbackCsvCell).join(',')).join('\r\n');
}

/** Trigger a browser download without a server round trip. */
export function downloadFeedbackCsv(items:AppServerItem[]){
 const blob=new Blob([feedbackCsv(items)],{type:'text/csv;charset=utf-8'});
 const url=URL.createObjectURL(blob);let anchor:HTMLAnchorElement|undefined;
 try{anchor=document.createElement('a');anchor.href=url;anchor.download=`Somnus-反馈-${new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())}.csv`;document.body.appendChild(anchor);anchor.click();}
 finally{anchor?.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
}

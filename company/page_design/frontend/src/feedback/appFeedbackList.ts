import type {AppServerItem} from './serverAppFeedbackApi';
import {handlingActorName,handlingLabels,priorityLabels} from './appHandlingTypes';
import {feedbackPresentation,feedbackLanguageLabels,hasCurrentChineseSummary} from './appFeedbackPresentation';
import {productDisplayName} from './AppFeedbackUserContext';
import {serverAppTime} from './ServerAppFeedbackDetail';

/** Page sizes the server accepts (1..100). */
export const APP_FEEDBACK_PAGE_SIZES=[20,50,100] as const;

/** Ordering choices for the current page only; the server still returns the canonical order. */
export const APP_FEEDBACK_SORTS=[
 ['default','默认（最新反馈在前）'],
 ['priority','优先级（高→低）'],
 ['status','处理状态（待处理优先）'],
] as const;
export type AppFeedbackSort=typeof APP_FEEDBACK_SORTS[number][0];

const priorityRank:Record<string,number>={P0:0,P1:1,P2:2,P3:3};
const statusRank:Record<string,number>={new:0,in_progress:1,deferred:2,resolved:3,closed:4};

/** Sort a single page for display; never changes server totals or other pages. */
export function sortFeedbackPage(items:AppServerItem[],sort:AppFeedbackSort):AppServerItem[]{
 if(sort==='default')return items;
 const list=[...items];
 if(sort==='priority')list.sort((a,b)=>(priorityRank[a.handling?.priority||'P2']??2)-(priorityRank[b.handling?.priority||'P2']??2));
 if(sort==='status')list.sort((a,b)=>(statusRank[a.handling?.status||'new']??0)-(statusRank[b.handling?.status||'new']??0));
 return list;
}

/** Device model and firmware for export; falls back to the type code when no model is known. */
function deviceSummary(item:AppServerItem){const devices=item.user_context?.devices?.items||[];return devices.map(d=>{const name=productDisplayName(d),firmware=d.firmware?` 固件 ${d.firmware}`:'';return name+firmware;}).join(' / ');}

const csvCell=(value:unknown)=>{const text=value===null||value===undefined?'':String(value);return /[",\r\n]/.test(text)?'"'+text.replaceAll('"','""')+'"':text;};

/** Export the currently visible rows as CSV (UTF-8 with BOM so Excel opens Chinese correctly). */
export function feedbackCsv(items:AppServerItem[]):string{
 const header=['反馈日期','编号','UID','设备','原文','AI 摘要','处理状态','负责人','优先级','语言'];
 const rows=items.map(item=>{const a=item.analysis,h=item.handling,p=feedbackPresentation(item);return [
  item.source.create_time?serverAppTime(item.source.create_time):'',
  '#'+item.source_id,
  item.source.userid||'',
  deviceSummary(item),
  item.source.content_preview||item.source.content||'',
  hasCurrentChineseSummary(item)?a.summary||'':a.summary||'',
  h?handlingLabels[h.status]||h.status:'',
  h?.assignee?handlingActorName(h.assignee):'',
  h?priorityLabels[h.priority]||h.priority:'',
  feedbackLanguageLabels[p.language]||'',
 ]});
 return '\uFEFF'+[header,...rows].map(row=>row.map(csvCell).join(',')).join('\r\n');
}

/** Trigger a browser download without a server round trip. */
export function downloadFeedbackCsv(items:AppServerItem[]){
 const blob=new Blob([feedbackCsv(items)],{type:'text/csv;charset=utf-8'});
 const url=URL.createObjectURL(blob),anchor=document.createElement('a');
 anchor.href=url;anchor.download=`Somnus-反馈-${new Date().toISOString().slice(0,10)}.csv`;document.body.appendChild(anchor);anchor.click();anchor.remove();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
}

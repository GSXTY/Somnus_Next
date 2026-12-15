import {AppServerError} from './serverAppFeedbackApi';
import type {AppHandlingRecord,HandlingEvent,HandlingEventPage} from './appHandlingTypes';
import type {HandlingSubject,HandlingPanelTransport} from './AppHandlingPanel';
export function latestMeaningfulEvent(events:HandlingEvent[]){return [...events].sort((a,b)=>(b.version??-1)-(a.version??-1)).find(event=>event.meaningful===true&&!event.retracted&&!event.effective_retracted&&event.counts_as_followup!==false);}
export function matchingLatestProgress(handling:AppHandlingRecord,events:HandlingEvent[]){const event=latestMeaningfulEvent(events);if(!event||!(event.action==='follow_up'&&event.is_progress===true||handling.effective_retraction_version===1&&event.can_retract_effective===true)||event.retracted||!event.id||event.version===null||event.version>handling.version||event.created_at!==handling.last_followup_at)return undefined;const preview=Array.from(event.note||'').slice(0,240).join('');return preview===handling.last_followup_preview&&(Boolean(preview)||event.can_retract_effective===true)?event:undefined;}
export async function readLatestProgress<T extends HandlingSubject>(item:T,first:HandlingEventPage,transport:HandlingPanelTransport<T>,signal:AbortSignal,maxPages=20){
 const h=item.handling;if(!h||!h.last_followup_preview&&!h.last_followup_at)return {event:undefined,status:''};
 const rows=[...first.items];let page=first,pages=1,offset=first.items.length;
 while(!latestMeaningfulEvent(rows)&&offset<page.total&&pages<maxPages){signal.throwIfAborted();page=await transport.handlingEvents(item.id,offset,signal);signal.throwIfAborted();if(!page.items.length)break;rows.push(...page.items);offset+=page.items.length;pages++;}
 signal.throwIfAborted();const current=await transport.item(item.id);signal.throwIfAborted();
 if(current.viewer_scope&&item.viewer_scope&&current.viewer_scope!==item.viewer_scope)throw new AppServerError('settings_changed','账号已变化',401);
 if(current.handling?.version!==h.version||current.source.source_hash!==item.source.source_hash)return {event:undefined,status:'记录已更新，请刷新。'};
 const meaningful=latestMeaningfulEvent(rows);if(!meaningful)return {event:undefined,status:offset<page.total?'对应记录尚未读到，请查看时间线。':'暂未找到对应记录。'};
 const event=matchingLatestProgress(h,rows);
 return {event,status:event?'':meaningful.action==='follow_up'&&meaningful.is_progress===true?'最近信息待刷新。':''};
}

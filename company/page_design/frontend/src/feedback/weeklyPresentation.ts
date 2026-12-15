import type {WeeklyReport} from './feedbackApi';
import type {IssueFilters} from './feedbackApi';

export const weeklyCount=(value:unknown):number|null=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:null;
function validDate(value:string){const time=Date.parse(value+'T00:00:00Z');return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value?time:null;}
/** Stored week_end is the following Monday, exclusive. Only valid seven-day bounds become an inclusive display. */
export function weeklyPeriod(start:string,end:string){
 const first=validDate(start),last=validDate(end),valid=first!==null&&last!==null&&new Date(first).getUTCDay()===1&&last-first===7*86400000;
 return {start,end:valid?new Date(last!-86400000).toISOString().slice(0,10):end,valid,label:`${start} — ${valid?new Date(last!-86400000).toISOString().slice(0,10):end}`};
}
export function localPreviewWeekFilters(start:string):Partial<IssueFilters>|undefined{
 const first=validDate(start);if(first===null||new Date(first).getUTCDay()!==1)return;
 return {range:'custom',date_from:start,date_to:new Date(first+6*86400000).toISOString().slice(0,10),date_basis:'feedback',week:''};
}
export function weeklyPresentation(report:WeeklyReport){
 const localPreview=report.local_preview===true&&report.local_weekly_date_basis==='feedback_date';
 const total=weeklyCount(report.issue_count),counts:Partial<WeeklyReport['counts']>=report.counts||{},countTotal=weeklyCount(counts.total);
 const inconsistent=total!==null&&countTotal!==null&&total!==countTotal;
 const status=(key:keyof typeof counts)=>{const value=weeklyCount(counts[key]);return value!==null&&(total===null||value<=total)?value:null;};
 const pending=status('new'),progress=status('in_progress'),resolved=status('resolved'),closed=status('closed'),deferred=status('deferred');
 const active=pending!==null&&progress!==null&&(!total||pending+progress<=total)?pending+progress:null;
 const projected=report.filtered_withdrawn===true||report.projection==='current_visible';
 const questionGroups=weeklyCount(report.question_group_count);
 const normalize=(rows:{label:string;count:number}[])=>rows.filter(row=>typeof row.label==='string'&&weeklyCount(row.count)!==null&&(total===null||row.count<=total)).map(row=>({...row,share:total!==null&&total>0&&!inconsistent?row.count/total*100:null}));
 const categories=normalize((report.categories||[]).map(row=>({label:row.category,count:row.count})));
 const products=normalize((report.products||[]).map(row=>({label:row.product,count:row.count})));
 const questions=(report.questions||[]).filter(row=>typeof row.title==='string'&&typeof row.summary==='string'&&weeklyCount(row.count)!==null&&row.count>0&&(total===null||row.count<=total)).slice(0,10);
 return {localPreview,total,pending,progress,resolved,closed,deferred,active:inconsistent?null:active,inconsistent,projected,questionGroups,categories,products,questions,period:weeklyPeriod(report.week_start,report.week_end)};
}

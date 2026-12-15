import {FeedbackTrackerDashboard} from './FeedbackTrackerDashboard';
import {FeedbackSourceDistribution} from './FeedbackSyncStatus';
import { categoryLabels, statusLabels,sourceLabels, type Issue, type IssueFilters, type Overview, type Priority } from './feedbackApi';
const palette=['#82a78d','#abc39e','#bbd2ca','#d5c2a4','#bab6ce'];
export function trendCreatedInterval(date:string,bucket:string,from?:string,to?:string) {
  const start=new Date(date+'T00:00:00Z');
  const end=bucket==='week'?new Date(start.getTime()+6*86400000):bucket==='month'?new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0)):bucket==='year'?new Date(Date.UTC(start.getUTCFullYear(),11,31)):start;
  const finish=end.toISOString().slice(0,10);
  return {range:'custom',date_from:from&&from>date?from:date,date_to:to&&to<finish?to:finish};
}
export function FeedbackDashboard({overview,focus,dateFrom,dateTo,onFilter,onIssue,onWeekly,dateBasis='created',manualOnly=false,initialChartsOpen=true,loading=false,activeFilters={}}:{loading?:boolean;activeFilters?:import('./feedbackApi').CommonFilters;initialChartsOpen?:boolean;overview:Overview;focus:Issue[];dateFrom?:string;dateTo?:string;onFilter(patch:Partial<IssueFilters>):void;onIssue(id:string):void;onWeekly():void;dateBasis?:'created'|'feedback';manualOnly?:boolean}) {
  return <FeedbackTrackerDashboard loading={loading} activeFilters={activeFilters} initialChartsOpen={initialChartsOpen} dateFrom={dateFrom} dateTo={dateTo} manualOnly={manualOnly} overview={overview} focus={focus} onFilter={onFilter} onIssue={onIssue} onWeekly={onWeekly} dateBasis={dateBasis} onTrend={date=>onFilter(trendCreatedInterval(date,overview.recent14_trend?'day':overview.trend_bucket||'day',overview.recent14_trend?undefined:dateFrom,overview.recent14_trend?undefined:dateTo))}/>;
}

function Bar({label,count,total,color,onClick}:{label:string;count:number;total:number;color:string;onClick():void}) {return <button className="fb-bar-row" onClick={onClick}><span title={label}>{label}</span><i><b style={{width:(total?count/total*100:0)+'%',background:color}}/></i><strong>{count}</strong></button>;}
export function PriorityPill({priority}:{priority?:Priority}){return priority?<span className={'fb-pill '+priority}>{priority}</span>:<span className="fb-muted">未记录</span>;}
export function StatusPill({status}:{status:string}){return <span className={'fb-pill '+status}>{statusLabels[status]||status}</span>;}

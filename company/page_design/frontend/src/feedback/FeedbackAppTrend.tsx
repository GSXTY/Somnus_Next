import {trendCreatedInterval} from './FeedbackDashboard';
import type {IssueFilters} from './feedbackApi';
export type TrendPoint={date:string;count:number};
export function appTrendBuckets(rows:TrendPoint[],bucket='day',maxBars=20,from?:string,to?:string){
 const sorted=[...rows].sort((a,b)=>a.date.localeCompare(b.date));
 const stride=Math.max(1,Math.ceil(sorted.length/maxBars)),result:{from:string;to:string;count:number}[]=[];
 for(let i=0;i<sorted.length;i+=stride){const group=sorted.slice(i,i+stride),first=trendCreatedInterval(group[0].date,bucket,from,to),last=trendCreatedInterval(group[group.length-1].date,bucket,from,to);result.push({from:first.date_from,to:last.date_to,count:group.reduce((sum,row)=>sum+row.count,0)});}
 return result;
}
export function FeedbackAppTrend({rows,bucket='day',from,to,onFilter}:{rows:TrendPoint[];bucket?:string;from?:string;to?:string;onFilter(patch:Partial<IssueFilters>):void}){
 const points=appTrendBuckets(rows,bucket,20,from,to),max=Math.max(1,...points.map(row=>row.count)),sum=points.reduce((n,row)=>n+row.count,0),step=Math.max(1,Math.ceil((points.length-1)/4));
 return <section className="fb-card fb-app-chart fb-app-trend-card"><header><div><h2>反馈趋势</h2><small>按 App 原反馈日期</small></div><span className="fb-app-card-meta">{sum} 条反馈</span></header>{points.length&&sum>0?<><div className="fb-app-trend-plot"><div className="fb-app-trend-y" aria-hidden="true"><span>{max}</span><span>{Math.round(max/2)}</span><span>0</span></div><div className="fb-app-trend-bars">{points.map((row,index)=>{const range=row.from===row.to?row.from:`${row.from} 至 ${row.to}`,tick=index===0||index===points.length-1||index%step===0;return <button type="button" key={row.from} title={`${range}：${row.count} 条反馈，点击查看`} aria-label={`${range}，${row.count} 条反馈`} onClick={()=>onFilter({range:'custom',date_from:row.from,date_to:row.to,date_basis:'feedback'})}><span className="fb-app-trend-bar-space"><i style={{height:`${row.count/max*100}%`}}/>{row.count>0&&points.length<=12&&<b>{row.count}</b>}</span><small aria-hidden="true">{tick?row.from.slice(5):''}</small></button>;})}</div></div><p className="fb-app-card-footnote">{points.some(row=>row.from!==row.to)?'按连续日期区间汇总':'按天统计'} · 悬停查看完整日期与数量，点击查看明细</p></>:<div className="fb-app-empty"><strong>当前范围暂无反馈趋势</strong><p>调整时间范围后查看</p></div>}</section>;
}

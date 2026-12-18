import {useManualPendingPreviews} from './manualPendingPreviews';
import {AppHandlingOverview} from './AppHandlingOverview';
import {handlingRate} from './appHandlingTypes';
import {useState} from 'react';
import {FeedbackDistributionCard} from './FeedbackDistributionCard';
import type {CommonFilters} from './feedbackApi';
import {statusOptions,type Issue,type IssueFilters,type Overview} from './feedbackApi';
import {FeedbackSourceDistribution} from './FeedbackSyncStatus';
const colors=['#30a46c','#3b82f6','#06a6b8','#f59e0b','#8b5cf6','#ec6d8a','#5b8def'];
export function FeedbackTrackerDashboard({overview,onFilter,onTrend,onIssue,dateBasis='created',manualOnly=false,dateFrom,dateTo,initialChartsOpen=true,loading=false,activeFilters={}}:{loading?:boolean;activeFilters?:CommonFilters;dateFrom?:string;dateTo?:string;overview:Overview;focus:Issue[];onFilter(patch:Partial<IssueFilters>):void;onIssue(id:string):void;onWeekly():void;onTrend(date:string):void;dateBasis?:'created'|'feedback';manualOnly?:boolean;initialChartsOpen?:boolean}) {
 const pendingPreviews=useManualPendingPreviews(overview,activeFilters,!loading);
 const [chartsOpen,setChartsOpen]=useState(initialChartsOpen);
 const c=overview.counts,w=overview.workflow,types=overview.issue_types;
 const trend=overview.recent14_trend,max=Math.max(1,...(trend||[]).map(row=>row.count));
 const h=overview.workflow_version===1&&overview.handling_supported?overview.handling:undefined;
 const recent=manualRecentWindow(dateFrom,dateTo);
 const stats:{label:string;value:number|string|undefined;patch?:Partial<IssueFilters>;hint:string}[]=[
 {label:'总反馈',value:c.total,patch:{},hint:'当前筛选范围内的反馈'},
 {label:'待处理',value:c.new,patch:h?{handling_status:'new',status:'',status_group:''}:undefined,hint:'当前待处理反馈'},
 {label:'跟进中',value:c.in_progress,patch:h?{handling_status:'in_progress',status:'',status_group:''}:undefined,hint:h?'当前跟进中占比 '+handlingRate(h.ratios.in_progress):'当前跟进中的反馈'},
 {label:'已解决',value:c.resolved,patch:h?{handling_status:'resolved',status:'',status_group:''}:undefined,hint:h?'解决率 '+handlingRate(h.ratios.resolved):'已解决 / 当前总反馈；关闭不计入解决'},
 {label:'近7天新增',value:h?.recent7_new??overview.recent7_count,patch:h?(recent.empty?undefined:{range:'custom',date_from:recent.from,date_to:recent.to}):{range:'custom',date_from:calendarDay(-6),date_to:calendarDay()},hint:'当前筛选范围内近7天收到的反馈'}];

 let cursor=0;const denominator=Math.max(c.total,1),segments=types?.map((row,i)=>{const start=cursor;cursor+=row.count/denominator*100;return colors[i%colors.length]+' '+start+'% '+cursor+'%';});if(cursor<100)segments?.push('#edf0f4 '+cursor+'% 100%');
 const originalReporters=Array.isArray(overview.legacy_reporters),reporterTitle=originalReporters?'原反馈人':'提交账号';
 const reporters=overview.legacy_reporters||overview.reporters?.map(row=>({reporter_label:row.reporter.display_name||row.reporter.username,count:row.count,counts:row.counts,id:row.reporter.id}));
 return <section className="fb-workbench-overview" aria-label="反馈看板"><section className="fb-stat-grid">{stats.map(stat=><button className="fb-stat" key={stat.label} title={stat.hint} disabled={!stat.patch||stat.value===undefined||stat.value==='—'||stat.value===0} onClick={()=>stat.patch&&onFilter(stat.patch)}><span>{stat.label}</span><strong>{stat.value??'—'}</strong>{h&&stat.label==='跟进中'&&<small>当前占比 {handlingRate(h.ratios.in_progress)}</small>}{h&&stat.label==='已解决'&&<small>解决率 {handlingRate(h.ratios.resolved)}</small>}</button>)}</section>
 <div className="fb-chart-toolbar"><span>{dateBasis==='feedback'?'按原反馈日期':'按纳入日期'}统计</span><button className="fb-link" aria-expanded={chartsOpen} onClick={()=>setChartsOpen(value=>!value)}>{chartsOpen?'收起图表':'展开图表'}</button></div>
 {!manualOnly&&<FeedbackSourceDistribution overview={overview} onFilter={source_group=>onFilter({source_group,source:''})}/>}
 {chartsOpen&&<section className="fb-analysis-grid fb-overview-chart-pair">
 <article className="fb-card fb-type-card"><header><h2>问题类型分布</h2><small title="最多显示20项，其余与未分类不推断">数量 / 占比</small></header><div className="fb-chart-scroll">{types?<><div className="fb-donut" style={{background:c.total?'conic-gradient('+segments?.join(',')+')':'#edf0f4'}}><div><strong>{c.total}</strong><small>总反馈</small></div></div><div className="fb-legend">{types.map((row,i)=><button key={row.issue_type} disabled={!row.issue_type} onClick={()=>onFilter({issue_type:row.issue_type})}><i style={{background:colors[i%colors.length]}}/><span>{row.issue_type||'未分类'}</span><b>{row.count}</b><em>{c.total?(row.count/c.total*100).toFixed(1):'0'}%</em></button>)}</div>{c.total>(types||[]).reduce((sum,row)=>sum+row.count,0)&&<small className="fb-muted">未填写或未展示类型 {c.total-(types||[]).reduce((sum,row)=>sum+row.count,0)} 条（{((c.total-(types||[]).reduce((sum,row)=>sum+row.count,0))/c.total*100).toFixed(1)}%）</small>}{!types.length&&<p className="fb-muted">当前筛选无类型记录</p>}</>:<Unavailable text="统计尚未接入"/>}</div></article>
 <article className="fb-card"><header><h2>反馈趋势</h2><small title="独立近14天，保留其他筛选，不受所选日期范围限制">近14天</small></header><div className="fb-chart-scroll">{trend?<><div className="fb-trend">{trend.map(row=><button key={row.date} title={row.date+' · '+row.count+' 条'} onClick={()=>onTrend(row.date)}><b>{row.count}</b><i style={{height:Math.max(row.count?3:0,row.count/max*115)+'px'}}/><small>{row.date.slice(5)}</small></button>)}</div>{!trend.length&&<p className="fb-muted">当前日期范围内暂无反馈</p>}</>:<Unavailable text="14天趋势尚未接入"/>}</div></article>
 </section>}
 <AppHandlingOverview overview={overview} handlingStatus={activeFilters.handling_status} backlog={activeFilters.backlog} onFilter={patch=>onFilter({...patch,...('handling_status' in patch?{status:'',status_group:''}:{})})} onIssue={onIssue} coverageNote="人工反馈的处理记录从工作流升级后开始统计。" pendingRows={pendingPreviews}/>
 {chartsOpen&&<section className="fb-analysis-grid fb-overview-chart-pair" aria-label="反馈来源分析">
 <article className="fb-card"><header><h2>{reporterTitle}</h2></header><div className="fb-chart-scroll"><div className="fb-chart-content fb-horizontal-bars">{reporters?<>{reporters.slice(0,8).map((row,i)=><Bar key={row.reporter_label+':'+i} label={row.reporter_label} count={row.count} total={c.total} color={colors[i%colors.length]} onClick={()=>onFilter(originalReporters?{reporter_label:row.reporter_label}:{reporter_id:(row as {id:string}).id})}/>)}{!reporters.length&&<p className="fb-muted">当前筛选暂无对应记录</p>}</>:<Unavailable text={reporterTitle+'统计尚未接入'}/>}</div></div>{!h&&<div className="fb-status-chips">{statusOptions(Boolean(overview.structured_feedback_supported)).map(([status,label])=><button className={'fb-status-chip '+status} key={status} onClick={()=>onFilter({status,status_group:''})}>{label} <b>{c[status as 'new']??'—'}</b></button>)}</div>}</article>
 <FeedbackDistributionCard overview={overview} manualOnly={manualOnly} loading={loading} activeFilters={activeFilters} onFilter={onFilter}/>
 </section>}
 <details className="fb-metric-details"><summary>统计口径</summary><p>已解决 {c.resolved} 条 · 已关闭 {c.closed??'—'} 条 · 暂不处理 {c.deferred??'—'} 条；关闭与解决分开；间隔从原反馈日期零点计算，不代表精确受理时长。反馈日至解决间隔 {w?.average_resolution_days==null?'—（暂无可靠已解决样本）':w.average_resolution_days+' 天（'+w.resolution_sample_count+' 个样本）'}。</p><p>总量、处理比例和近7天新增按当前共同筛选统计；近7天取所选日期范围与最近7天的交集。近14天趋势独立使用最近14天，保留其他共同筛选。问题类型前20项；未知值不推断。原反馈日期未知的记录不自动补成录入日。</p></details>
 </section>;
}
function calendarDay(offset=0){const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(Date.now()+offset*86400000));return ['year','month','day'].map(key=>parts.find(row=>row.type===key)?.value).join('-');}
function Unavailable({text}:{text:string}){return <div className="fb-aggregate-unavailable"><strong>—</strong><p>{text}</p></div>;}
function Bar({label,count,total,color,onClick}:{label:string;count:number;total:number;color:string;onClick?():void}){return <button className="fb-bar-row" disabled={!onClick} onClick={onClick}><span title={label}>{label}</span><i><b style={{width:(total?count/total*100:0)+'%',background:color}}/></i><strong>{count}</strong></button>;}
export function trackerDailyTrend(rows:Overview['trend'],from?:string,to?:string){if(!rows)return [];const end=to||calendarDay();const endMs=Date.parse(end+'T00:00:00Z');if(!Number.isFinite(endMs))return rows.slice(-14);const result=[];for(let offset=13;offset>=0;offset--){const date=new Date(endMs-offset*86400000).toISOString().slice(0,10);if(from&&date<from)continue;result.push(rows.find(row=>row.date===date)||{date,count:0,resolved:0});}return result;}

export function manualRecentWindow(dateFrom?:string,dateTo?:string,today=calendarDay()){const from=new Date(Date.parse(today+'T00:00:00Z')-6*86400000).toISOString().slice(0,10),start=dateFrom&&dateFrom>from?dateFrom:from,end=dateTo&&dateTo<today?dateTo:today;return {from:start,to:end,empty:start>end};}

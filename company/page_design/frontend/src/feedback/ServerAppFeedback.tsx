import { useServiceRecovery } from '../shared/useServiceRecovery';
import {AppFeedbackWorkViews} from './AppFeedbackWorkViews';
import {appFeedbackWorkViewPatch,appFeedbackHasContentFilters,appFeedbackPageSnapshot,appFeedbackStateDrill,type AppFeedbackWorkView,type AppFeedbackPageSnapshot} from './appFeedbackWorkViewState';
import type {AppServerItem} from './serverAppFeedbackApi';
import {AppFeedbackContent,duplicatePageGroups,feedbackPresentation} from './appFeedbackPresentation';

import {useAppUserContexts,contextualFeedbackItem,userContextReadMessage} from './useAppUserContexts';
import {AppUserContextExample} from './AppUserContextExample';
declare const __SOMNUS_LOCAL_FEEDBACK_TEST__:boolean;
import {AppUserContextReadNotice,AppFeedbackUserCell,AppFeedbackDeviceCell} from './AppFeedbackUserContext';
import {FeedbackListFollowup} from './FeedbackListFollowup';
import {feedbackAssigneeFilterLabel} from './feedbackFilterLabels';
import {AppFeedbackClassificationTags} from './AppFeedbackClassificationTags';
export {AppFeedbackClassificationTags} from './AppFeedbackClassificationTags';
import {FeedbackTableViewport} from './FeedbackTableViewport';
import {FeedbackDirectHandling} from './FeedbackDirectHandling';
import type {HandlingActor} from './appHandlingTypes';
import {AppInlineHandling,appRowWorkflowAvailable,mergeAppHandlingRow} from './AppInlineHandling';
import {AppHandlingOverview} from './AppHandlingOverview';
import {handlingLabels,handlingRate,handlingActorName,priorityLabels,workflowAvailable} from './appHandlingTypes';
import {useServerAppSnapshot} from './useServerAppSnapshot';
import {ServerAppClassificationRing} from './ServerAppClassificationRing';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {FeedbackSourceTabs} from './FeedbackSourceTabs';
import {FeedbackAppTrend} from './FeedbackAppTrend';
import {useFeedbackIssueHandoff,clearFeedbackIssueHandoff,openFeedbackIssues,updateFeedbackFilters,useFeedbackFilters,type FeedbackPage} from './feedbackNavigation';
import type {IssueFilters} from './feedbackApi';
import {serverServiceReason,AppServerError,analysisStateLabels,appServerErrorText,moduleLabels,problemTypeLabels,serverAppFeedbackApi,type AppServerFilters,type AppServerOverview,type AppServerPage,type AppServerService} from './serverAppFeedbackApi';
import {ServerAppFeedbackDetail,serverAppDate,serverAppTime} from './ServerAppFeedbackDetail';
import {downloadFeedbackCsv} from './appFeedbackList';
import {APP_FEEDBACK_PAGE_SIZE} from './feedbackPagination.mjs';
import {FeedbackPagination} from './FeedbackPagination';
const scopeStart='2026-11-01';
function day(offset=0){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(Date.now()+offset*86400000));}
export function appServerFilters(shared:Partial<IssueFilters>):AppServerFilters{
 const result:AppServerFilters={analysis_module:shared.analysis_module||'',analysis_type:shared.analysis_type||'',state:shared.state||'',q:shared.q||'',handling_status:shared.handling_status||'',assignee_id:shared.assignee_id||'',priority:shared.priority||'',followed:shared.followed||'',backlog:shared.backlog||''};
 if(shared.range==='custom'){result.date_from=shared.date_from;result.date_to=shared.date_to;}
 else if(['7d','14d','30d','90d'].includes(shared.range||'')){result.date_from=day(1-Number(shared.range!.slice(0,-1)));result.date_to=day();}
 return result;
}
function serviceLabel(state?:string){return ({completed:'本轮完成',degraded:'部分失败',needs_review:'需要确认',busy:'任务已占用',never_synced:'尚未同步',not_started:'尚未启动',stale:'状态已过期',offline:'离线',cooldown:'暂缓调用',unavailable:'不可用',unconfigured:'未配置',success:'已同步',ready:'可用',available:'可用',running:'运行中',processing:'处理中',idle:'空闲',queued:'排队中',not_configured:'未配置',not_enabled:'未启用',failed:'失败',error:'失败',stopped:'未运行',disabled:'未启用'} as Record<string,string>)[state||'']||'状态待确认';}
export {serverServiceReason} from './serverAppFeedbackApi';
const unhealthyServiceStates = new Set(['failed','error','degraded','needs_review','stale','offline','unavailable','unconfigured','not_configured','not_enabled','stopped','disabled']);
const classificationSteps = [
 ['queued', '排队中'], ['processing', '分类中'], ['ready', '已分类'],
 ['needs_review', '待复核'], ['failed', '分类失败'], ['stale', '原文更新待重分']
] as const;

export function ServerAppServiceStatus({service,counts,onFilter}:{service:AppServerService;counts?:AppServerOverview['counts'];onFilter?(patch:AppServerFilters):void}) {
 const stages = [['同步',service.sync],['后台处理',service.worker],['AI 服务',service.ai]] as const;
 const attention = stages.find(([,part])=>part?.error_code || unhealthyServiceStates.has(part?.state||'') || part?.enabled===false);
 const summary = attention ? attention[0]+'需要关注'
  : service.ai?.state==='cooldown' && !service.ai.error_code && service.ai.enabled!==false ? '等待下一轮处理'
  : service.sync?.state==='running' ? '正在同步'
  : service.sync?.backfill_pending ? '正在回填历史反馈'
  : service.sync?.state==='never_synced' || service.sync?.state==='not_started' ? '等待首次同步'
  : service.sync?.last_success_at || service.sync?.state==='success' || service.sync?.state==='completed' ? '同步成功'
  : '同步状态待确认';
 const exceptions = counts ? counts.failed + counts.needs_review + counts.stale : 0;
 return <section className={'fb-server-business-update'+(attention||exceptions?' has-issue':'')} aria-label="反馈更新情况">
  <div><span className="fb-server-update-dot" aria-hidden="true"/><strong>{summary}</strong>
   {service.sync?.last_success_at&&<small>最近同步 {serverAppTime(service.sync.last_success_at)}</small>}
   {exceptions>0&&<small>{exceptions} 条分析异常或待复核</small>}
  </div>
  {counts&&<div className="fb-analysis-progress">
   <div><strong>分析结果就绪 <b>{counts.ready}</b> / {counts.total}</strong><span>当前筛选范围</span></div>
   <progress value={counts.ready} max={Math.max(1,counts.total)} aria-label="当前筛选范围的分析结果就绪进度"/>
   <p>含人工复核的有效分析结果。</p>
   <div className="fb-classification-state-links" aria-label="按分类状态查看反馈">{classificationSteps.map(([state,label])=>
    <button type="button" key={state} disabled={!onFilter||!counts[state]} onClick={()=>onFilter?.({state})}>{label} <b>{counts[state]}</b></button>)}</div>
  </div>}
  <details><summary>同步与分类详情</summary><p className="fb-muted">分析结果就绪包含 AI 分类、人工复核和相同原文的历史结果复用，不等同于模型调用次数。</p>
   <div className="fb-server-update-details">{stages.map(([label,part])=><div key={label}><strong>{label}：{serviceLabel(part?.state)}{label==='同步'&&part?.backfill_pending?' · 回填中':''}</strong>{part&&serverServiceReason(part,label)&&<small>{serverServiceReason(part,label)}</small>}</div>)}</div>
  </details>
 </section>;
}

type DimensionRow={key:string;count:number};
export function ServerAppDistribution({title,dimension,rows,total,onFilter}:{title:string;dimension:'analysis_module'|'analysis_type';rows:DimensionRow[];total:number;onFilter(patch:AppServerFilters):void}){
 const labels=dimension==='analysis_module'?moduleLabels:problemTypeLabels,colors=['#2ea576','#377cf0','#08a7b3','#efa509','#8962e9','#e66d98','#608de8'];
 return <section className="fb-card fb-app-chart fb-server-distribution"><header><h2>{title}</h2><small>全部反馈 {total} 条</small></header><div className="fb-server-distribution-rows">{rows.map((row,index)=><button type="button" key={row.key} onClick={()=>onFilter({[dimension]:row.key})}><i style={{background:row.key==='unclassified'?'#dce5df':colors[index%colors.length]}}/><span>{labels[row.key]||'待确认'}</span><div className="fb-server-distribution-track"><b style={{width:total?`${row.count/total*100}%`:'0%',background:row.key==='unclassified'?'#dce5df':colors[index%colors.length]}}/></div><strong>{row.count}</strong><small>{total?(row.count/total*100).toFixed(1):'0.0'}%</small></button>)}</div>{!rows.length&&<p className="fb-muted">当前范围暂无分布数据。</p>}<p className="fb-app-card-footnote">{dimension==='analysis_module'?'模块表示问题涉及 App、设备、连接或数据等哪一部分。':'类型表示 Bug、使用问题、功能需求等问题性质。'}未分类表示尚无有效分析结果。</p></section>;
}
export function serverDailyTrend(rows:{date:string;count:number}[],from:string,to:string){const start=Date.parse(from+'T00:00:00Z'),end=Date.parse(to+'T00:00:00Z');if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)return rows;const counts=new Map(rows.map(row=>[row.date,row.count]));const result:{date:string;count:number}[]=[];for(let value=start;value<=end;value+=86400000){const date=new Date(value).toISOString().slice(0,10);result.push({date,count:counts.get(date)||0});}return result;}
export function recentServerAppWindow(dateFrom?:string,dateTo?:string,today=day()){const from=new Date(Date.parse(today+'T00:00:00Z')-6*86400000).toISOString().slice(0,10),start=dateFrom&&dateFrom>from?dateFrom:from,end=dateTo&&dateTo<today?dateTo:today;return {from:start,to:end,empty:start>end};}
export function serverAppRecentCount(rows:{date:string;count:number}[],from:string,to:string){return rows.filter(row=>row.date>=from&&row.date<=to).reduce((sum,row)=>sum+row.count,0);}
export function ServerAppDashboard({overview,onFilter,dateFrom,dateTo,handlingStatus,backlog}:{overview:AppServerOverview;dateFrom?:string;dateTo?:string;handlingStatus?:string;backlog?:string;onFilter(patch:AppServerFilters):void}){
 const c=overview.counts,recent=recentServerAppWindow(dateFrom,dateTo),recentCount=recent.empty?0:serverAppRecentCount(overview.trend,recent.from,recent.to);
 const h=workflowAvailable(overview)?overview.handling:undefined;
 const stats:{label:string;value:number|string;hint:string;patch?:AppServerFilters}[]=[{label:'总反馈',value:c.total,hint:'当前筛选范围内的原始反馈',patch:{}},{label:'待处理',value:h?.counts.new??'—',hint:h?'尚未开始处理':'处理功能待服务器升级',patch:h?{handling_status:'new'}:undefined},{label:'跟进中',value:h?.counts.in_progress??'—',hint:h?'当前跟进中占比 '+handlingRate(h.ratios.in_progress):'处理功能待服务器升级',patch:h?{handling_status:'in_progress'}:undefined},{label:'已解决',value:h?.counts.resolved??'—',hint:h?'解决率 '+handlingRate(h.ratios.resolved)+'；关闭不计入已解决':'处理功能待服务器升级',patch:h?{handling_status:'resolved'}:undefined},{label:'近7天新增',value:h?.recent7_new??recentCount,hint:'当前筛选范围内，近7天收到的反馈',patch:recent.empty?undefined:{date_from:recent.from,date_to:recent.to}}];

 return <section className="fb-workbench-overview fb-server-unified" aria-label="App 反馈总览"><section className="fb-stat-grid">{stats.map(stat=><button type="button" key={stat.label} className="fb-stat" title={stat.hint} disabled={!stat.patch||stat.value===0} onClick={()=>stat.patch&&onFilter(stat.patch)}><span>{stat.label}</span><strong>{stat.value}</strong>{h&&stat.label==='跟进中'&&<small>当前占比 {handlingRate(h.ratios.in_progress)}</small>}{h&&stat.label==='已解决'&&<small>解决率 {handlingRate(h.ratios.resolved)}</small>}</button>)}</section><div className="fb-chart-toolbar"><span>按原始反馈日期统计</span><small>点击图例或趋势查看对应反馈</small></div>
 <section className="fb-server-style-grid"><ServerAppClassificationRing overview={overview} onFilter={onFilter}/><FeedbackAppTrend rows={overview.trend_bucket&&overview.trend_bucket!=='day'?overview.trend:serverDailyTrend(overview.trend,dateFrom&&dateFrom>overview.scope.from?dateFrom:overview.scope.from,dateTo||day())} bucket={overview.trend_bucket||'day'} from={dateFrom&&dateFrom>overview.scope.from?dateFrom:overview.scope.from} to={dateTo||day()} onFilter={patch=>onFilter({date_from:patch.date_from,date_to:patch.date_to})}/></section><AppHandlingOverview overview={overview} handlingStatus={handlingStatus} backlog={backlog} onFilter={onFilter}/></section>;
}

export function installAppResultPolling(doc:Document,host:Pick<Window,'setTimeout'|'clearTimeout'>,refresh:()=>void,failures=0){let timer:number|undefined;const delay=Math.min(300000,60000*2**Math.min(Math.max(0,failures),3));const arm=()=>{if(timer!==undefined)host.clearTimeout(timer);if(doc.visibilityState==='visible')timer=host.setTimeout(()=>{timer=undefined;if(doc.visibilityState==='visible')refresh();},delay);};arm();doc.addEventListener('visibilitychange',arm);return()=>{if(timer!==undefined)host.clearTimeout(timer);doc.removeEventListener('visibilitychange',arm);};}
export function appSourcePreview(source:AppServerItem['source']){return typeof source.content_preview==='string'?(source.content_preview.trim()?source.content_preview:'原反馈未填写文字'):'原问题暂未读取，请展开查看。';}
export function ServerAppFeedback({initialPage='issues'}:{initialPage?:FeedbackPage}){
  useServiceRecovery(()=>setRefresh(value=>value+1));
 const [foldDuplicates,setFoldDuplicates]=useState(false),[expandedGroups,setExpandedGroups]=useState<Set<string>>(new Set());
 const exportOwnerScope=useRef((window as unknown as {__somnusGateState?:{accountScope?:string}}).__somnusGateState?.accountScope).current;
 const [exportMessage,setExportMessage]=useState(''),[exportError,setExportError]=useState('');

 const handoff=useFeedbackIssueHandoff();
 const shared=useFeedbackFilters(),filters=useMemo(()=>appServerFilters(shared),[shared]),[refresh,setRefresh]=useState(0),[contextRefresh,setContextRefresh]=useState(0),[pagination,setPagination]=useState({key:'',offset:0}),[query,setQuery]=useState(shared.q||''),[id,setId]=useState<string>(),[handlingNotice,setHandlingNotice]=useState(''),[directPeople,setDirectPeople]=useState<HandlingActor[]|undefined>(),[directPeopleError,setDirectPeopleError]=useState('');
 const dashboard=initialPage==='dashboard',paginationKey=JSON.stringify([dashboard,filters]),offset=pagination.key===paginationKey?pagination.offset:0;
 const setOffset=(value:number)=>setPagination({key:paginationKey,offset:value});
 const snapshotKey=JSON.stringify([dashboard,filters,offset]);
 const load=useCallback(async(signal:AbortSignal):Promise<AppServerOverview|AppFeedbackPageSnapshot>=>{
  if(dashboard)return serverAppFeedbackApi.overview(filters,signal);
  const [items,totals]=await Promise.all([serverAppFeedbackApi.items(filters,offset,signal,APP_FEEDBACK_PAGE_SIZE),serverAppFeedbackApi.overview(filters,signal)]);
  return appFeedbackPageSnapshot(items,totals);
 },[dashboard,filters,offset]);
 const snapshot=useServerAppSnapshot(snapshotKey,refresh,load),overview=dashboard?snapshot.data as AppServerOverview|undefined:(snapshot.data as AppFeedbackPageSnapshot|undefined)?.overview,page=!dashboard?snapshot.data as AppFeedbackPageSnapshot|undefined:undefined,error=snapshot.error,loading=snapshot.pending||snapshot.key!==snapshotKey;
 const lastPageTotal=useRef({key:'',total:0});if(page)lastPageTotal.current={key:paginationKey,total:page.total};
 const contexts=useAppUserContexts(!dashboard&&!loading?page?.items:undefined,!dashboard&&!loading?page?.viewer_scope||'':'',JSON.stringify([snapshotKey,contextRefresh]),refresh,failure=>snapshot.reject(failure));
 useEffect(()=>{setDirectPeople(undefined);setDirectPeopleError('');if(dashboard||page?.direct_workflow_version!==1||!page.viewer_scope)return;const control=new AbortController();void serverAppFeedbackApi.assignees(control.signal).then(value=>{if(!control.signal.aborted)setDirectPeople(value.items.filter(person=>person.active===true));}).catch(failure=>{if(control.signal.aborted)return;if(failure instanceof AppServerError&&([401,403].includes(failure.status||0)||['settings_changed','session_expired','not_authenticated'].includes(failure.code)))snapshot.reject(failure);else setDirectPeopleError('负责人名单暂未读取');});return()=>control.abort();},[dashboard,page?.direct_workflow_version,page?.viewer_scope,refresh]);
 useEffect(()=>{setOffset(0);setId(undefined);setHandlingNotice('');setExportMessage('');setExportError('');setQuery(shared.q||'');},[filters,initialPage]);
 useEffect(()=>{if(loading)return;return installAppResultPolling(document,window,()=>setRefresh(value=>value+1),error?snapshot.failures:0);},[loading,error,filters,dashboard,offset,snapshot.failures]);
 useEffect(()=>{if(page&&page.offset>0&&page.offset>=page.total)setOffset(page.total?Math.floor((page.total-1)/APP_FEEDBACK_PAGE_SIZE)*APP_FEEDBACK_PAGE_SIZE:0);},[page?.total,page?.offset,page?.limit]);

 useEffect(()=>{if(handoff&&!dashboard){setId(handoff.id);clearFeedbackIssueHandoff(handoff);}},[handoff,dashboard]);
 function patch(value:Partial<IssueFilters>){updateFeedbackFilters({...value,source_group:'mobile_app'});}
 function drill(value:AppServerFilters){openFeedbackIssues(appFeedbackStateDrill(shared,value));}
 function selectWorkView(view:AppFeedbackWorkView){
  setFoldDuplicates(false);setExpandedGroups(new Set());
  openFeedbackIssues({...shared,...appFeedbackWorkViewPatch(view)});
 }
 const visibleItems=page?.items||[],duplicateGroups=duplicatePageGroups(visibleItems);
 useEffect(()=>{setExpandedGroups(new Set());setExportMessage('');setExportError('');},[snapshotKey,page?.viewer_scope]);
 const identityScope=page?.viewer_scope||overview?.viewer_scope;const previousScope=useRef(identityScope);useEffect(()=>{if(previousScope.current&&previousScope.current!==identityScope){setId(undefined);setHandlingNotice('');}if(identityScope)previousScope.current=identityScope;},[identityScope]);
 const currentScope=overview?.scope||page?.scope,toolbarFilters={...shared,source_group:'mobile_app',status:'',category:'',q:shared.q||'',week:''} as IssueFilters;
 return <main className="somnus-feedback fb-workspace fb-server-workspace"><header className="fb-page-head"><div><h1>{dashboard?'反馈总览':'反馈明细'}</h1><span className="fb-data-source">手机 App 自动反馈</span></div><button type="button" className="fb-button" disabled={loading} onClick={()=>setRefresh(value=>value+1)}>{loading?'刷新中…':'刷新'}</button></header><FeedbackSourceTabs value="mobile_app" filters={toolbarFilters} onChange={source_group=>updateFeedbackFilters({source_group})} onPatch={patch}/><p className="fb-muted fb-app-scope-note">展示 {currentScope?.from||scopeStart} 起收到的 App 反馈，分类自动更新。</p>
 <AppFeedbackWorkViews filters={filters} workflowEnabled={Boolean(overview&&workflowAvailable(overview))} onSelect={selectWorkView}/>
 {overview&&<ServerAppServiceStatus service={overview.service} counts={overview.counts} onFilter={drill}/>}
 <section className="fb-card fb-server-filters"><label>处理状态 <small title="由团队手动维护，与 AI 分类状态无关">人工维护</small><select value={filters.handling_status||''} onChange={event=>patch({handling_status:event.target.value})}><option value="">全部处理状态</option><option value="open">未结待办</option>{Object.entries(handlingLabels).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label><label>优先级<select value={filters.priority||''} onChange={event=>patch({priority:event.target.value})}><option value="">全部优先级</option>{Object.entries(priorityLabels).map(([value,label])=><option value={value} key={value}>{value} {label}</option>)}</select></label><label>负责人<select value={filters.assignee_id||''} onChange={event=>patch({assignee_id:event.target.value})}><option value="">全部负责人</option><option value="me">我负责</option><option value="unassigned">未分配</option>{filters.assignee_id&&!['me','unassigned'].includes(filters.assignee_id)&&<option value={filters.assignee_id}>指定负责人</option>}</select></label><label>涉及功能<select value={filters.analysis_module||''} onChange={event=>patch({analysis_module:event.target.value})}><option value="">全部模块</option>{Object.entries(moduleLabels).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label><label>问题性质<select value={filters.analysis_type||''} onChange={event=>patch({analysis_type:event.target.value})}><option value="">全部类型</option>{Object.entries(problemTypeLabels).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label><label>分类结果 <small title="AI 分析或人工复核结果，不代表团队已经处理">AI / 复核</small><select value={filters.state||''} onChange={event=>patch({state:event.target.value})}><option value="">全部状态</option>{Object.entries(analysisStateLabels).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label><button type="button" className="fb-link" onClick={()=>patch({analysis_module:'',analysis_type:'',state:'',q:'',range:'all',date_from:'',date_to:'',handling_status:'',assignee_id:'',priority:'',followed:'',backlog:''})}>清除筛选</button></section>
 {error&&snapshot.data&&<div className="fb-notice fb-server-stale" role="status" aria-live="polite">暂未更新，显示上次读取结果{snapshot.lastSuccessAt?'（'+serverAppTime(snapshot.lastSuccessAt/1000)+'）':''}。{error}<button type="button" className="fb-link" disabled={loading} onClick={()=>setRefresh(value=>value+1)}>重新读取</button></div>}{snapshot.refreshing&&<span className="fb-server-refreshing" aria-label="正在后台读取最新结果">更新中…</span>}
 {(filters.handling_status||filters.assignee_id||filters.backlog||filters.priority||filters.followed)&&<div className="fb-handling-filter-chips" aria-label="当前处理筛选">{filters.handling_status&&<span>处理：{handlingLabels[filters.handling_status as keyof typeof handlingLabels]||'未结待办'}</span>}{filters.assignee_id&&<span>负责人：{feedbackAssigneeFilterLabel(filters.assignee_id,[...(directPeople||[]),...(page?.items.map(item=>item.handling?.assignee)||[]),...(overview?.handling?.top_pending?.map(item=>item.handling?.assignee)||[])])}</span>}{filters.backlog&&<span>积压：超过{filters.backlog==='older7'?'7':'30'}天</span>}{filters.priority&&<span>优先级：{filters.priority}</span>}{filters.followed&&<span>{filters.followed==='yes'?'有跟进记录':'无跟进记录'}</span>}<button type="button" className="fb-link" onClick={()=>patch({handling_status:'',assignee_id:'',backlog:'',priority:'',followed:''})}>清除处理筛选</button></div>}
 {handlingNotice&&<p className="fb-notice" role="status" aria-live="polite">{handlingNotice}<button type="button" className="fb-link" onClick={()=>setHandlingNotice('')}>关闭提示</button></p>}
 {filters.q&&<p className="fb-filter-note">原文搜索：{filters.q}<button type="button" className="fb-link" onClick={()=>patch({q:''})}>清除搜索</button></p>}
 {error&&!snapshot.data&&<section className="fb-card fb-server-unavailable" role="alert"><h2>暂未取得服务器 App 反馈</h2><p>{error}</p><p className="fb-muted">此页面显示服务器反馈结果；人工反馈可在对应来源中查看。</p><button type="button" className="fb-button" disabled={loading} onClick={()=>setRefresh(value=>value+1)}>重新读取反馈</button></section>}{snapshot.initialLoading&&<section className="fb-card fb-empty" role="status">正在读取服务器结果…</section>}
 {dashboard&&overview&&<ServerAppDashboard overview={overview} handlingStatus={filters.handling_status} backlog={filters.backlog} dateFrom={filters.date_from} dateTo={filters.date_to} onFilter={drill}/>}
 {!dashboard&&page&&<AppUserContextReadNotice state={contexts} onRetry={()=>setContextRefresh(value=>value+1)}/>}
 {!dashboard&&typeof __SOMNUS_LOCAL_FEEDBACK_TEST__!=='undefined'&&__SOMNUS_LOCAL_FEEDBACK_TEST__&&<AppUserContextExample/>}
 {!dashboard&&page&&<section className="fb-card fb-issues-card"><header className="fb-list-header"><strong>{page.total} 条原始反馈</strong><div className="fb-list-header-tools"><form className="fb-inline" onSubmit={event=>{event.preventDefault();patch({q:query});}}><input className="fb-search" aria-label="搜索原始问题描述" value={query} maxLength={64} name="feedback-original-query" autoComplete="off" placeholder="搜索原始问题描述…" onChange={event=>setQuery(event.target.value)}/><button type="submit" className="fb-button">搜索</button></form></div></header><details className="fb-page-more"><summary>更多</summary><div><label><input type="checkbox" checked={foldDuplicates} disabled={loading} onChange={event=>{setFoldDuplicates(event.target.checked);setExpandedGroups(new Set());}}/>折叠本页疑似重复</label><button type="button" className="fb-button" disabled={loading||contexts.status==='loading'||Boolean(error)||!visibleItems.length} onClick={()=>{setExportMessage('');setExportError('');if(loading||error||contexts.status==='loading')return;const gate=(window as unknown as {__somnusGateState?:{phase?:string;accountScope?:string};__somnusAccountMutations?:number}).__somnusGateState;if(gate&&(gate.phase!=='ready'||gate.accountScope!==exportOwnerScope)||(window as unknown as {__somnusAccountMutations?:number}).__somnusAccountMutations){setExportError('账号状态已变化，请重新读取反馈后导出。');return;}try{downloadFeedbackCsv(visibleItems.map(item=>contextualFeedbackItem(item,contexts)));setExportMessage('已发起本页 CSV 下载。');}catch{setExportError('CSV 下载未能发起，请重试。');}}}>导出本页 CSV（{visibleItems.length} 条）</button><p className="fb-muted">仅作用当前页。CSV 包含全部 {visibleItems.length} 条（含折叠组），保持服务器顺序；疑似重复的处理记录各自保留。</p></div></details>{exportError&&<p className="fb-inline-error" role="alert">{exportError}</p>}{exportMessage&&<p className="fb-muted" role="status">{exportMessage}</p>}<FeedbackTableViewport busy={loading}><table className="fb-table fb-feedback-data-table fb-app-list-table"><caption className="fb-visually-hidden">当前筛选范围内的 App 原始反馈及处理状态</caption><colgroup><col className="fb-col-record"/><col className="fb-col-uid"/><col className="fb-col-app-device"/><col className="fb-col-description"/><col className="fb-col-processing"/></colgroup><thead><tr><th>反馈日期 / 编号</th><th>用户信息</th><th title="来自账号关联记录，不代表反馈时使用的设备">设备信息（关联）</th><th>原问题 / 截图</th><th>处理状态 / 负责人</th></tr></thead><tbody>{visibleItems.map(sourceItem=>{const groupKey=feedbackPresentation(sourceItem).duplicate?.key,group=groupKey?duplicateGroups.get(groupKey):undefined,isGroup=!!group&&group.length>1,isLeader=isGroup&&group![0].id===sourceItem.id,groupOpen=!!groupKey&&expandedGroups.has(groupKey);const item=contextualFeedbackItem(sourceItem,contexts),readMessage=userContextReadMessage(sourceItem,contexts);return <tr key={item.id} hidden={foldDuplicates&&isGroup&&!isLeader&&!groupOpen}><td className="fb-cell-record"><strong className="fb-record-date" title={serverAppTime(item.source.create_time)}>{serverAppTime(item.source.create_time)}</strong><small className="fb-record-reference" title={'#'+item.source_id}>#{item.source_id}</small></td><td><AppFeedbackUserCell item={item} readMessage={readMessage}/></td><td><AppFeedbackDeviceCell item={item} readMessage={readMessage}/></td><td>{foldDuplicates&&isLeader&&groupKey&&<div className="fb-duplicate-group"><strong>疑似重复 · 本页 {group!.length} 条</strong><button type="button" className="fb-link" aria-expanded={groupOpen} onClick={()=>setExpandedGroups(current=>{const next=new Set(current);if(next.has(groupKey))next.delete(groupKey);else next.add(groupKey);return next;})}>{groupOpen?'收起同组反馈':'展开逐条处理'}</button><span>状态、负责人和处理记录独立保留</span></div>}<AppFeedbackContent item={item} onOpen={()=>setId(item.id)}/><FeedbackDirectHandling mode="result" key={(page.viewer_scope||'unavailable')+':'+item.id} item={item} context={page} scopeKey={page.viewer_scope||''} people={directPeople} peopleError={directPeopleError} onLatest={(latest,baseHash)=>snapshot.updateData(value=>'items' in value?{...value,...mergeAppHandlingRow(value,latest,page.viewer_scope||'',baseHash),overview:value.overview}:value)} onRefresh={()=>setRefresh(value=>value+1)} onMessage={setHandlingNotice} onIdentityLost={failure=>snapshot.reject(failure)}/><AppFeedbackClassificationTags analysis={item.analysis} sourceHash={item.source.source_hash}/>{item.source.attachment_count>0&&<button type="button" className="fb-link fb-direct-attachment" onClick={()=>setId(item.id)}>截图 {item.source.attachment_count}</button>}</td><td><FeedbackDirectHandling showProgressSummary={false} key={(page.viewer_scope||'unavailable')+':'+item.id} item={item} context={page} scopeKey={page.viewer_scope||''} people={directPeople} peopleError={directPeopleError} onLatest={(latest,baseHash)=>snapshot.updateData(value=>'items' in value?{...value,...mergeAppHandlingRow(value,latest,page.viewer_scope||'',baseHash),overview:value.overview}:value)} onRefresh={()=>setRefresh(value=>value+1)} onMessage={setHandlingNotice} onIdentityLost={failure=>snapshot.reject(failure)}/><FeedbackListFollowup handling={item.handling}/></td></tr>;})}</tbody></table><p className="fb-muted fb-list-footnote">设备为账号关联记录，非当前绑定或反馈时快照；处理进度与分类结果独立。</p>{!visibleItems.length&&<div className="fb-empty fb-work-empty" role="status">
 <strong>{appFeedbackHasContentFilters(filters)?'当前筛选没有匹配反馈':filters.date_from||filters.date_to?'当前时间范围没有反馈':'尚无已同步的 App 反馈'}</strong>
 <p>{appFeedbackHasContentFilters(filters)?'可以清除工作、分类和搜索条件，保留当前时间范围。':filters.date_from||filters.date_to?'可切换为全部同步时间，查看较早的反馈。':'同步结果会自动更新，也可以手动刷新查看最新状态。'}</p>
 {appFeedbackHasContentFilters(filters)?<button type="button" className="fb-button" onClick={()=>selectWorkView('all')}>清除条件并查看全部反馈</button>:filters.date_from||filters.date_to?<button type="button" className="fb-button" onClick={()=>patch({range:'all',date_from:'',date_to:''})}>查看全部同步时间</button>:<button type="button" className="fb-button" disabled={loading} onClick={()=>setRefresh(value=>value+1)}>刷新反馈</button>}
 </div>}</FeedbackTableViewport><FeedbackPagination total={page.total} offset={page.offset} count={page.items.length} loading={loading} onPage={value=>setOffset((value-1)*APP_FEEDBACK_PAGE_SIZE)}/></section>}
 {!dashboard&&!page&&loading&&lastPageTotal.current.key===paginationKey&&lastPageTotal.current.total>0&&<FeedbackPagination total={lastPageTotal.current.total} offset={offset} count={0} loading onPage={()=>{}}/>}
 {id&&<ServerAppFeedbackDetail key={(page?.viewer_scope||overview?.viewer_scope||'unavailable')+':'+id} id={id} onClose={()=>setId(undefined)} viewerScope={page?.viewer_scope||overview?.viewer_scope||'unavailable'} onChanged={()=>setRefresh(value=>value+1)}/>}</main>;
}

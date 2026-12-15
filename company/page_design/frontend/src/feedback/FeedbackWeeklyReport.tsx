import {categoryLabels,statusLabels,type WeeklyReport} from './feedbackApi';
import {feedbackTime} from './feedbackFormatting';
import {FeedbackWeeklyAi} from './FeedbackWeeklyAi';
import {weeklyPresentation} from './weeklyPresentation';
import {WeeklyAnalysisSections} from './FeedbackWeeklyAnalysis';

const value=(count:number|null)=>count===null?'—':count.toLocaleString('zh-CN');
function Distribution({title,rows,category=false}:{title:string;rows:{label:string;count:number;share:number|null}[];category?:boolean}){
 return <section className="fb-weekly-panel"><header><h3>{title}</h3><span className="fb-weekly-meta">{category?'数量 / 占比':'前 20 项'}</span></header>
 {rows.length?<ul className="fb-weekly-distribution">{rows.map((row,index)=><li key={row.label||'unknown'}><div><span title={row.label}>{category?(categoryLabels[row.label]||row.label):row.label||'未关联产品'}</span><strong>{value(row.count)}<small> 条</small>{row.share!==null&&<small className="fb-weekly-share">{row.share.toFixed(1)}%</small>}</strong></div><div className="fb-weekly-track" aria-hidden="true"><i style={{width:`${row.share??0}%`}} data-tone={index%4}/></div></li>)}</ul>:<p className="fb-weekly-empty">暂无{category?'分类':'产品'}记录</p>}
 </section>;
}
export function FeedbackWeeklyReport({report,onIssue,onWeek,manualOnly=false}:{report:WeeklyReport;onIssue(id:string):void;onWeek(week:string):void;manualOnly?:boolean}){
 const rebuilt=report.rebuild?.reason==='legacy_format_replacement'&&report.rebuild.source_scope==='current_visible'&&Number.isSafeInteger(report.rebuild.rebuilt_at)&&report.rebuild.rebuilt_at>=0;
 const p=weeklyPresentation(report),snapshot=p.projected||p.localPreview?'当前可见记录状态':'生成时状态',cohort=p.localPreview?'本期反馈':'本期录入';
 const metrics=[[cohort,p.total,'total'],['待处理 / 跟进中',p.active,'active'],['已解决',p.resolved,'resolved'],['已关闭',p.closed,'closed']] as const;
 const statusRows=[['new',p.pending],['in_progress',p.progress],['resolved',p.resolved],['deferred',p.deferred],['closed',p.closed]] as const;
 return <article className="fb-weekly-report" aria-label="反馈周报内容">
  <header className="fb-weekly-report-head"><div><span className="fb-weekly-eyebrow">{p.localPreview?'本地周报预览':'反馈周报'}</span><h2>{p.period.label}</h2><p>{p.localPreview?'按原反馈日期 · ':'本期录入反馈 · '}{snapshot}</p></div><span className="fb-weekly-snapshot">{p.localPreview?'仅本机':rebuilt?'按当前记录重新整理':p.projected?'当前可见记录':'生成时快照'}</span></header>
  {p.projected&&<p className="fb-notice" role="status">已排除撤回记录，统计按当前可见内容重建。</p>}
  {p.inconsistent&&<p className="fb-error" role="alert">部分统计不一致，建议刷新周报；比例暂不展示。</p>}
  <section className="fb-weekly-kpis" aria-label="本期反馈指标">{metrics.map(([label,count,tone])=><article key={tone} data-tone={tone}><span>{label}</span><strong>{value(count)}{count!==null&&<small> 条</small>}</strong></article>)}</section>
  <section className="fb-weekly-panel fb-weekly-brief"><header><h3>本期概况</h3><span className="fb-weekly-meta">{snapshot}</span></header>
    <p>{p.total===0?(p.localPreview?'本期没有反馈。':'本期没有录入反馈。'):p.total===null?'本期统计暂不完整。':<>{cohort} <strong>{value(p.total)}</strong> 条反馈{p.active!==null?<>，其中 <strong>{value(p.active)}</strong> 条待处理或跟进中</>:null}。</>}{p.questions[0]&&<> 高频问题为“{p.questions[0].title}”，关联 {value(p.questions[0].count)} 条反馈。</>}</p>
    <div className="fb-status-chips">{statusRows.map(([status,count])=><span className={'fb-status-chip '+status} key={status}>{statusLabels[status]} <b>{value(count)}</b></span>)}</div>
  </section>
  {!report.local_preview&&<FeedbackWeeklyAi report={report} onIssue={onIssue}/>}
  <div className="fb-weekly-analysis"><Distribution title="问题分类" rows={p.categories} category/><Distribution title="产品分布" rows={p.products}/></div>
  <section className="fb-weekly-panel"><header><h3>高频问题</h3><span className="fb-weekly-meta">{report.questions_truncated?`前 ${p.questions.length} 组${p.questionGroups!==null?' / 共 '+p.questionGroups+' 组':''}`:p.questions.length+' 组'}</span></header>
  {p.questions.length?<ol className="fb-weekly-questions">{p.questions.map((question,index)=><li key={index}><span className="fb-weekly-rank">{String(index+1).padStart(2,'0')}</span><div className="fb-weekly-question-body"><header><h4>{question.title}</h4><span className="fb-weekly-count">{value(question.count)} 条</span></header><div className="fb-weekly-tags"><span>{question.product||'未关联产品'}</span><span>{categoryLabels[question.category]||question.category}</span></div><p>{question.summary}</p><details className="fb-weekly-links"><summary>查看关联反馈（{question.source_issue_ids.length}{question.count>question.source_issue_ids.length?` / ${question.count}`:''}）</summary><div className="fb-weekly-source-links">{question.source_issue_ids.map(id=><button type="button" className="fb-button" key={id} onClick={()=>onIssue(id)}>反馈 #{id.slice(0,8)}</button>)}</div></details></div></li>)}</ol>:<p className="fb-weekly-empty">暂无可汇总的问题</p>}
  </section>
  <WeeklyAnalysisSections report={report} onIssue={onIssue}/>
  <footer className="fb-weekly-report-foot"><span className="fb-weekly-meta">{p.localPreview?'预览生成于':p.projected?'原生成时间':'生成于'} {feedbackTime(rebuilt?report.rebuild!.rebuilt_at:report.generated_at)}</span><button type="button" className="fb-button" onClick={()=>onWeek(report.week_start)}>{manualOnly?'查看本期人工反馈':'查看本期反馈'}</button></footer>
  <details className="fb-weekly-rules"><summary>基础统计说明</summary><div className="fb-weekly-methods"><dl><div><dt>统计范围</dt><dd>{report.week_start} 起，至 {report.week_end} 前；上海时间，{p.localPreview?'按原反馈日期统计':'按录入时间统计'}，不继承看板筛选。</dd></div><div><dt>处理状态</dt><dd>{cohort}的{snapshot}与本周解决事件、历史待办分别列示；— 表示未提供数据。</dd></div><div><dt>来源范围</dt><dd>{p.localPreview?'仅使用本机测试记录，不上传服务器，不调用 AI。':'团队周报包含服务端本期可见反馈；明细入口仍使用页面既定来源范围。周报仅使用共享字段，不读取私密原文或图片。'}</dd></div><div><dt>汇总方式</dt><dd>{p.localPreview?'本地规则统计':report.method==='rules-v1'?'规则统计':report.method}{!p.localPreview&&'；原有“AI未接入”等文字仅为历史快照。是否存在AI解读以独立AI区块为准，不覆盖基础统计。'}</dd></div></dl><p className="sfb-text">{report.summary_text}</p></div></details>
  <details className="fb-weekly-links fb-weekly-all-sources"><summary>反馈来源 · {report.source_issue_count} 条{report.source_ids_truncated?`（列出 ${report.source_issue_ids.length} 条）`:''}</summary><div className="fb-weekly-source-links">{report.source_issue_ids.map(id=><button type="button" className="fb-button" key={id} onClick={()=>onIssue(id)}>#{id.slice(0,8)}</button>)}</div></details>
 </article>;
}

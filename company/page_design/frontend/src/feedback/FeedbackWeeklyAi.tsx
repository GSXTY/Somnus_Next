import {type WeeklyReport,type WeeklyAiStatus,type WeeklyNarrativeItem} from './feedbackApi';
import {feedbackTime} from './feedbackFormatting';
export function weeklyAiLabel(status?:WeeklyAiStatus) {
  return status?({ready:'已附AI总结',pending:'AI总结待生成',failed:'AI总结未完成，规则统计可正常查看',not_enabled:'未启用AI总结',empty:'本周暂无可总结反馈',stale:'本周有撤回反馈，当前仅显示规则统计'}[status]||'AI状态暂不可用'):'规则版，未附AI总结';
}
export function FeedbackWeeklyAi({report,onIssue}:{report:WeeklyReport;onIssue(id:string):void}) {
  const ai=report.ai;
  if(!ai)return <details className="fb-weekly-ai-unavailable"><summary>AI 解读</summary><p className="sfb-note">本报告为规则版，未附AI总结；不会在打开时自动生成。</p></details>;
  const ready=ai.status==='ready';
  const hidden=report.filtered_withdrawn===true||report.projection==='current_visible';
  const validPayload=ai.profile&&typeof ai.profile.label==='string'&&typeof ai.profile.model==='string'&&Number.isFinite(ai.generated_at)&&ai.coverage&&Number.isInteger(ai.coverage.total_issue_count)&&Number.isInteger(ai.coverage.included_issue_count)&&ai.coverage.included_issue_count>=0&&ai.coverage.total_issue_count===report.issue_count&&ai.coverage.total_issue_count>=ai.coverage.included_issue_count&&ai.coverage.truncated===(ai.coverage.included_issue_count<ai.coverage.total_issue_count)&&ai.summary;
  const refs=new Set(report.source_issue_ids),aiRefs=new Set(Array.isArray(ai.source_issue_ids)?ai.source_issue_ids:[]);
  const validItems=(items:unknown):items is WeeklyNarrativeItem[]=>Array.isArray(items)&&items.length<=10&&items.every(item=>item&&typeof item.text==='string'&&item.text.trim().length>0&&item.text.length<=3000&&Array.isArray(item.source_issue_ids)&&item.source_issue_ids.length>0&&item.source_issue_ids.length<=50&&item.source_issue_ids.every((id:unknown)=>typeof id==='string'&&aiRefs.has(id)));
  const detailed=ai.summary&&['themes','outcomes','actions'].some(key=>ai.summary![key as 'themes']!==undefined);
  const detailValid=!ai.summary||(['themes','outcomes','actions'] as const).every(key=>ai.summary![key]===undefined||validItems(ai.summary![key]));
  const validRefs=Array.isArray(ai.source_issue_ids)&&ai.source_issue_ids.length<=50&&aiRefs.size===ai.source_issue_ids.length&&ai.coverage?.included_issue_count===aiRefs.size&&ai.source_issue_ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=128&&refs.has(id))&&(!ai.summary||(typeof ai.summary.overview==='string'&&validItems(ai.summary.highlights)&&validItems(ai.summary.recommendations)&&detailValid));
  return <section className="fb-weekly-ai" aria-label="周报分析与建议"><header><h3>问题分析与后续行动</h3><span className="sfb-tag">{weeklyAiLabel(hidden?'stale':ai.status)}</span></header>

    {ready&&validPayload&&validRefs&&!hidden?<>
      <details className="fb-weekly-ai-methods"><summary>数据与生成信息</summary><p className="sfb-note">规则统计为数量依据，分析使用共享字段。模型：{ai.profile!.label} · {ai.profile!.model} · 生成于 {feedbackTime(ai.generated_at)}</p>
      <p className="sfb-note">覆盖 {ai.coverage.included_issue_count} / {ai.coverage.total_issue_count} 条反馈{ai.coverage.truncated?'，分析基于所列反馈。':'。'}</p></details>
      <p className="sfb-text">{ai.summary!.overview}</p>
      {(detailed?[
        ['本周重点',ai.summary!.highlights],['主要问题与分析',ai.summary!.themes||[]],['处理结果与待补事项',ai.summary!.outcomes||[]],['下周建议',ai.summary!.actions||ai.summary!.recommendations]
      ] as const:[['关注要点',ai.summary!.highlights],['后续建议',ai.summary!.recommendations]] as const).map(([label,items])=>items.length>0&&<section className="fb-weekly-narrative-section" key={label}><h4>{label}</h4><ol>{items.map((item,index)=><li className="fb-weekly-ai-item" key={index}><p className="sfb-text">{item.text}</p><div className="fb-weekly-evidence">{item.source_issue_ids.map(id=><button type="button" className="fb-link" key={id} onClick={()=>onIssue(id)}>#{id.slice(0,8)}</button>)}</div></li>)}</ol></section>)}
      <details><summary>本次AI来源（{ai.source_issue_ids.length}条）</summary><div className="sfb-chips">{ai.source_issue_ids.map(id=><button type="button" key={id} onClick={()=>onIssue(id)}>{id.slice(0,8)}</button>)}</div></details>
    </>:<p className="sfb-note">{hidden||ai.status==='stale'?'本周有撤回反馈，当前仅显示规则统计；旧AI叙述不再展示。':ready&&(!validPayload||!validRefs)?'AI内容或来源关联不完整，补充内容暂不展示。':'未提供可用AI叙述，规则统计照常保留。'}</p>}
  </section>;
}

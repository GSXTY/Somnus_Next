import {sourceLabels,sourceGroupLabels,type Issue,type RawFeedback} from './feedbackApi';
export function FeedbackSourcePill({issue}:{issue:Issue}) {
  return <span title={sourceLabels[issue.source]} className={'fb-pill fb-source-'+issue.source}>{sourceGroupLabels[issue.source==='mobile_app'?'mobile_app':'manual']}{issue.source==='mobile_app'&&issue.external_ref?' · #'+issue.external_ref.id:''}</span>;
}
export function AppContentPreview({issue,canReadOriginal}:{issue:Issue;canReadOriginal:boolean}) {
  if(issue.source!=='mobile_app')return null;
  return <small className="fb-app-content-preview">{canReadOriginal?issue.app_content_preview||'App 原文可在详情中查看':'App 原文尚未由当前服务提供'}</small>;
}
export function AppReviewPill({issue}:{issue:Issue}){if(issue.source!=='mobile_app'||!issue.app_review)return null;const state=issue.app_review.state,ai=issue.app_ai;const label=issue.classification==='manual'&&state==='organized'?'人工整理':ai?.state==='pending'?'AI 处理中':ai?.state==='ready'?(issue.issue_type?'AI 整理':'AI 整理 · 类型待确认'):ai?.state==='failed'?'AI 整理失败':state==='organized'?'已整理':issue.app_review.source_updated?'来源已更新 · 待复核':'待整理';return <span className={'fb-pill fb-app-review '+state} title={ai?.state==='ready'?'AI 归纳结果，可在详情中人工修正':undefined}>{label}</span>;}

export function MobileSourceDetails({issue,raw}:{issue:Issue;raw?:RawFeedback}) {
 if(issue.source!=='mobile_app')return null;
 const source=issue.can_view_raw&&raw?.id===issue.id?raw.source_record:undefined;
 return <section className="fb-detail-section fb-mobile-private"><h3>App 来源</h3><dl className="fb-detail-meta"><div><dt>App 用户 UID</dt><dd>{issue.app_userid??'未提供'}</dd></div><div><dt>原反馈编号</dt><dd>{issue.external_ref?.id||source?.id||'—'}</dd></div><div><dt>原提交时间</dt><dd>{source?.create_time||'—'}</dd></div><div><dt>来源更新时间</dt><dd>{source?.update_time||'—'}</dd></div></dl></section>;
}

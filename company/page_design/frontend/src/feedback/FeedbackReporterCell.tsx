import type {Issue} from './feedbackApi';
export function FeedbackReporterCell({issue,privatePageCurrent=true}:{issue:Issue;privatePageCurrent?:boolean}){
 // Keep the caller's page-ownership contract; customer visibility never defines reporter identity.
 const reporter=issue.legacy_source?.reporter_label||'未记录';
 const author=issue.author.display_name||issue.author.username||'未记录';
 return <><strong>{reporter}</strong><small>提交账号：{author}</small>{issue.legacy_source&&<small>历史导入</small>}</>;
}

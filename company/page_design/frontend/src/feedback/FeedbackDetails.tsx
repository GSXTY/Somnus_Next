import {FeedbackWeeklyReport} from './FeedbackWeeklyReport';
import { categoryLabels, statusLabels, type Issue, type IssueStatus, type RawFeedback, type WeeklyReport, type WeeklyAiStatus } from './feedbackApi';
export function feedbackTime(value: number) { return Number.isFinite(value) ? new Date(value*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) : '未记录'; }
export {weeklyAiLabel,FeedbackWeeklyAi} from './FeedbackWeeklyAi';
export function FeedbackIssueDetail({issue,raw,rawLoading,onRaw,onHideRaw,onStatus,onClose,busy}:{issue:Issue;raw?:RawFeedback;rawLoading:boolean;onRaw():void;onHideRaw():void;onStatus(status:IssueStatus):void;onClose():void;busy:boolean}) {
  return <section className="sfb-detail" aria-label="反馈详情"><header className="sfb-inline"><h2>{issue.title}</h2><button type="button" onClick={onClose}>关闭详情</button></header>
    <p className="sfb-note">{categoryLabels[issue.category]||issue.category} · {statusLabels[issue.status]||issue.status} · {issue.product||'未指定产品'}</p>
    <p className="sfb-note">提交人：{issue.author.display_name||issue.author.username} · {feedbackTime(issue.created_at)}</p>
    <span className="sfb-tag">{issue.classification==='rules'?'公开关键词规则分类':'提交人分类'}</span>
    <h3>团队共享摘要</h3><p className="sfb-text">{issue.summary}</p>
    {issue.can_update_status===true&&<label>更新处理状态 <select aria-label="更新处理状态" value={issue.status} disabled={busy} onChange={e=>onStatus(e.target.value as IssueStatus)}>{Object.entries(statusLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>}
    <section className="sfb-private"><h3>原文</h3>
      {issue.can_view_raw===true?<><p>正文、原始记录和截图对所有已登录团队成员可见。</p>
        {raw?.id===issue.id?<><button type="button" onClick={onHideRaw}>隐藏原文</button><p className="sfb-note">{raw.source_name||'手动粘贴'} · {raw.raw_bytes} 字节</p><pre>{raw.raw_text}</pre></>:
          <button type="button" disabled={rawLoading} onClick={onRaw}>{rawLoading?'正在读取原文…':'查看原文'}</button>}</>:
        <p>原文暂不可用，请刷新或检查当前服务版本。</p>}
    </section><p className="sfb-note">问题编号：{issue.id}</p>
  </section>;
}
export function FeedbackWeeklyDetail(props:{report:WeeklyReport;onIssue(id:string):void;onWeek(week:string):void;manualOnly?:boolean}) {return <FeedbackWeeklyReport {...props}/>;}

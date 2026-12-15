import type {Overview} from './feedbackApi';
export function appAiStatusText(ai:Overview['app_ai']){
 if(!ai||!ai.status)return 'AI 整理状态尚未取得';
 if(ai.status==='ready')return 'AI 服务最近调用成功';
 if(ai.status==='pending')return '正在连接服务器反馈 AI 并整理反馈';
 if(ai.status==='not_enabled')return '服务器尚未配置反馈 AI 整理';
 return ({ai_timeout:'AI 响应超时，原反馈已保留',ai_response_invalid:'AI 返回内容未通过校验，原反馈已保留',ai_not_enabled:'服务器尚未配置反馈 AI 整理',session_expired:'AI 会话已过期，请重新登录',forbidden:'当前账号未获 AI 服务权限'} as Record<string,string>)[ai.error_code||'']||'AI 整理暂时不可用，原反馈已保留';
}
export function FeedbackAppAiStatus({ai,pending,organized,counts,onFilter}:{ai:Overview['app_ai'];pending?:number;organized?:number;counts?:import('./feedbackApi').AppFeedbackAnalysis['ai_counts'];onFilter?(patch:Partial<import('./feedbackApi').IssueFilters>):void}){
 return <section className={'fb-app-sync fb-sync-compact'+(ai?.status==='failed'||ai?.status==='not_enabled'?' is-failed':'')} aria-label="AI 自动整理状态"><div className="fb-sync-line"><strong>{appAiStatusText(ai)}</strong>{typeof organized==='number'&&<span>已整理 {organized} 条</span>}{typeof pending==='number'&&<span>待整理 {pending} 条</span>}</div>{counts&&<div className="fb-app-ai-counts"><button type="button" className="fb-link" onClick={()=>onFilter?.({app_ai_state:'unprocessed',app_review_state:''})}>未开始 {counts.unprocessed}</button><span>进行中 {counts.pending}</span><button type="button" className={'fb-link '+(counts.failed?'is-failed':'')} onClick={()=>onFilter?.({app_ai_state:'failed',app_review_state:''})}>失败 {counts.failed}</button>{counts.stale>0&&<span>待更新 {counts.stale}</span>}</div>}<details><summary>整理说明</summary><p className="fb-sync-message">AI 按原问题描述归入问题大类；数量和占比由已整理结果统计。{ai?.status==='failed'&&'失败记录保留，不会伪装成分类完成。'}{ai?.next_retry_at?` 服务恢复检查时间：${new Date(ai.next_retry_at*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}`:''}</p></details></section>;
}

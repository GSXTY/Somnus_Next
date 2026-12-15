import type {AppServerFilters} from './serverAppFeedbackApi';
import {selectedAppFeedbackWorkView,type AppFeedbackWorkView} from './appFeedbackWorkViewState';

const views=[['all','全部反馈'],['mine','我负责的待办'],['unassigned','未分配待办']] as const;
const exceptions=[['failed','分析失败'],['needs_review','待复核'],['stale','原文更新待重分']] as const;
export function AppFeedbackWorkViews({filters,workflowEnabled,onSelect}:{filters:AppServerFilters;workflowEnabled:boolean;onSelect(view:AppFeedbackWorkView):void}){
 const selected=selectedAppFeedbackWorkView(filters);
 return <section className="fb-work-views" aria-label="反馈工作视图">
  <div className="fb-work-view-row"><nav aria-label="待办快捷视图">{views.map(([view,label])=><button type="button" key={view} aria-pressed={selected===view} disabled={view!=='all'&&!workflowEnabled} onClick={()=>onSelect(view)}>{label}</button>)}</nav><span>保留当前时间范围</span></div>
  <div className="fb-work-exception-row"><span>分析检查</span>{exceptions.map(([view,label])=><button type="button" key={view} aria-pressed={selected===view} onClick={()=>onSelect(view)}>{label}</button>)}</div>
  {!workflowEnabled&&<p className="fb-muted">待办视图需先取得服务器处理功能；全部反馈和分析检查仍可使用。</p>}
 </section>;
}

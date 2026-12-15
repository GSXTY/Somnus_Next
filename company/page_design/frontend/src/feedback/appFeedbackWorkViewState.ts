import type {IssueFilters} from './feedbackApi';
import type {AppServerFilters,AppServerOverview,AppServerPage} from './serverAppFeedbackApi';
import {AppServerError} from './serverAppFeedbackApi';

export type AppFeedbackWorkView='all'|'mine'|'unassigned'|'failed'|'needs_review'|'stale';
const contentKeys=['q','state','analysis_module','analysis_type','handling_status','assignee_id','priority','followed','backlog'] as const;
/** Work shortcuts keep the selected dates, but never inherit a conflicting filter. */
export function appFeedbackWorkViewPatch(view:AppFeedbackWorkView):Partial<IssueFilters>{
 const patch:Partial<IssueFilters>={source_group:'mobile_app',status:'',status_group:'',category:'',week:'',view:'all'};
 for(const key of contentKeys)patch[key]='';
 if(view==='mine'){patch.assignee_id='me';patch.handling_status='open';}
 else if(view==='unassigned'){patch.assignee_id='unassigned';patch.handling_status='open';}
 else if(view!=='all')patch.state=view;
 return patch;
}
export function selectedAppFeedbackWorkView(filters:AppServerFilters):AppFeedbackWorkView|null{
 for(const view of ['all','mine','unassigned','failed','needs_review','stale'] as const){
  const target=appFeedbackWorkViewPatch(view);
  if(contentKeys.every(key=>(filters[key]||'')===(target[key]||'')))return view;
 }
 return null;
}
export function appFeedbackHasContentFilters(filters:AppServerFilters){return contentKeys.some(key=>Boolean(filters[key]));}
export type AppFeedbackPageSnapshot=AppServerPage&{overview:AppServerOverview};
/** Lists and progress are published together only when both identify the same viewer. */
export function appFeedbackPageSnapshot(page:AppServerPage,overview:AppServerOverview):AppFeedbackPageSnapshot{
 if(typeof page.viewer_scope!=='string'||! /^[a-f0-9]{64}$/.test(page.viewer_scope)||page.viewer_scope!==overview.viewer_scope)throw new AppServerError('settings_changed','账号或连接已变化，请重新读取。',409);
 return {...page,overview};
}
export function appFeedbackStateDrill(shared:Partial<IssueFilters>,value:AppServerFilters):Partial<IssueFilters>{
 // State totals describe the currently filtered cohort. Preserve its other filters.
 return {...shared,...value,source_group:'mobile_app',...(value.date_from||value.date_to?{range:'custom'}:{})};
}

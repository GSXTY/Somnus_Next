import type {IssueFilters,Overview,FeedbackSourceGroup} from './feedbackApi';
import {appAiStateLabels,appReviewStateLabels,categoryLabels} from './feedbackApi';
import {feedbackDatePatch,feedbackDatePreset} from './FeedbackFilterBar';

export function FeedbackOverviewFilters({filters,overview,onApply,onClear}:{filters:IssueFilters;overview?:Overview;onApply(patch:Partial<IssueFilters>):void;onClear():void}){
  const preset=feedbackDatePreset(filters);
  const products=overview?.products||[];
  const extraKeys=['app_ai_state','app_review_state','app_userid','category','firmware_version','issue_type','module','reporter_label','reporter_id','user_uid','customer_tier'] as const;
  const labels:Record<typeof extraKeys[number],string>={app_ai_state:'AI 状态',app_review_state:'整理状态',app_userid:'App UID',category:'分类',firmware_version:'固件',issue_type:'问题类型',module:'模块',reporter_label:'反馈人',reporter_id:'反馈人',user_uid:'UID',customer_tier:'客户等级'};
  return <section className="fb-card fb-overview-filter-panel" aria-label="看板筛选">
    <div className="fb-overview-filters">
    <label><span>产品</span><select aria-label="看板产品型号" value={filters.product||''} onChange={event=>onApply({product:event.target.value})}>
      <option value="">全部产品</option>{filters.product&&!products.some(row=>row.product===filters.product)&&<option>{filters.product}</option>}{products.filter(row=>row.product).map(row=><option key={row.product}>{row.product}</option>)}
    </select></label>
    <button type="button" className="fb-link" onClick={onClear}>重置筛选</button>
    </div>
    {extraKeys.some(key=>filters[key])&&<div className="fb-filter-chips" aria-label="看板当前筛选">{extraKeys.filter(key=>filters[key]).map(key=><button type="button" className="fb-chip" key={key} aria-label={`清除${labels[key]}筛选`} onClick={()=>onApply({[key]:''})}>{labels[key]}：{key==='app_ai_state'?appAiStateLabels[filters[key]||'']:key==='app_review_state'?appReviewStateLabels[filters[key]||'']:key==='category'?(categoryLabels[filters[key]||'']||filters[key]):key==='reporter_id'?(overview?.reporters?.find(row=>row.reporter.id===filters[key])?.reporter.display_name||overview?.reporters?.find(row=>row.reporter.id===filters[key])?.reporter.username||filters[key]):filters[key]} ×</button>)}</div>}
  </section>;
}

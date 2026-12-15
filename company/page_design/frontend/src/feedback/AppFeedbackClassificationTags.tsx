import {moduleLabels,problemTypeLabels} from './serverAppFeedbackApi';
type Analysis=import('./serverAppFeedbackApi').AppAnalysis;
export function classificationResultState(analysis:Analysis,sourceHash?:string,observedRevision?:string){
 if(analysis.state==='stale'||(sourceHash&&observedRevision&&sourceHash!==observedRevision)||(sourceHash&&analysis.source_hash&&sourceHash!==analysis.source_hash))return 'stale';
 if(analysis.state==='ready'&&(!sourceHash||!analysis.source_hash))return 'unverified';
 return analysis.state;
}
export function AppFeedbackClassificationTags({analysis,sourceHash,observedRevision}:{analysis:Analysis;sourceHash?:string;observedRevision?:string}){
 const state=classificationResultState(analysis,sourceHash,observedRevision);
 if(state!=='ready'){
  const labels={stale:'原反馈已更新，待重新分类',unverified:'分类结果待核验',queued:'待分类',processing:'分类中',failed:'分类失败',needs_review:'待复核'};
  return <div className="fb-server-source-tags"><span>{labels[state]}</span></div>;
 }
 return <div className="fb-server-source-tags"><span>涉及功能：{moduleLabels[analysis.module||'unknown']}</span><span>问题性质：{problemTypeLabels[analysis.problem_type||'unknown']}</span></div>;
}

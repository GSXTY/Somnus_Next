import {classificationResultState} from './AppFeedbackClassificationTags';
import type {AppServerItem} from './serverAppFeedbackApi';

export const feedbackLanguageLabels={zh:'中文',en:'英文',other:'其他',unknown:'未知'};
export function feedbackSourceText(value:unknown){return typeof value==='string'?(value.trim()?value:'未填写内容'):'原文暂不可用';}
export function feedbackPresentation(item:AppServerItem){
 const p=item.presentation;
 if(p?.version===1&&Object.hasOwn(feedbackLanguageLabels,p.language))return {version:1 as const,language:p.language,duplicate:p.duplicate&&typeof p.duplicate.key==='string'&&p.duplicate.key.length<=128&&Number.isSafeInteger(p.duplicate.count)&&p.duplicate.count>1?p.duplicate:null};
 return {version:1 as const,language:'unknown' as const,duplicate:null};
}
export function filterFeedbackPage(items:AppServerItem[],language:string){return items.filter(item=>!language||feedbackPresentation(item).language===language);}
export function duplicatePageGroups(items:AppServerItem[]){
 const groups=new Map<string,AppServerItem[]>();
 for(const item of items){const key=feedbackPresentation(item).duplicate?.key;if(key){const group=groups.get(key)||[];group.push(item);groups.set(key,group);}}
 return groups;
}
export function AppFeedbackPresentationTags({item}:{item:AppServerItem}){const p=feedbackPresentation(item);return <div className="fb-content-tags"><span>语言：{feedbackLanguageLabels[p.language]}</span></div>;}
export function hasCurrentChineseSummary(item:AppServerItem,observedRevision?:string){
 const a=item.analysis,t=a.display_translation;
 return classificationResultState(a,item.source.source_hash,observedRevision)==='ready'&&a.method!=='human_review'&&!!a.result_id&&!!t&&t.version===1&&t.target_language==='zh'&&t.policy_id==='app-display-zh-1'&&t.state==='ready'&&t.origin_result_id===a.result_id&&Number.isSafeInteger(t.generated_at)&&t.generated_at>=0;
}
export function AppFeedbackContent({item,onOpen}:{item:AppServerItem;onOpen():void}){
 const state=classificationResultState(item.analysis,item.source.source_hash),summary=state==='ready'?item.analysis.summary?.trim():undefined,human=item.analysis.method==='human_review';
 return <div className="fb-app-content"><div className="fb-original-preview"><strong>用户原文</strong><p className="fb-list-summary fb-description-preview">{feedbackSourceText(item.source.content_preview)}</p></div><div className="fb-ai-preview"><strong>{human?'人工复核摘要':hasCurrentChineseSummary(item)?'AI 中文摘要':'AI 摘要'}</strong><p>{summary||(state==='ready'?'暂无摘要':state==='stale'?'原文已更新，摘要待更新':state==='failed'?'摘要生成失败':state==='needs_review'?'摘要待复核':state==='unverified'?'摘要待核验':'摘要待生成')}</p></div><AppFeedbackPresentationTags item={item}/><button type="button" className="fb-link" onClick={onOpen}>查看完整原文与详情</button></div>;
}

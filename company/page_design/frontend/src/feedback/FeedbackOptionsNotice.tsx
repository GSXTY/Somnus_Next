import type {FeedbackOptions} from './feedbackApi';
import {feedbackOptionLabels} from './feedbackOptionsState.mjs';
export function FeedbackOptionsNotice({options,loading,error,canManage,disabled,onRetry,onManage}:{options?:FeedbackOptions;loading:boolean;error:string;canManage:boolean;disabled:boolean;onRetry?():Promise<void>;onManage?():void}){
 const empty=options?Object.keys(feedbackOptionLabels).filter(key=>!options[key as keyof FeedbackOptions].length):[];
 return <section className="fb-options-notice" aria-label="常用选项状态"><div role={error?'alert':'status'}>{loading?<p>正在读取常用选项，正文与截图会保留。</p>:error?<p>常用选项未能读取：{error}</p>:!options?<p>常用选项尚未就绪，请重新读取；服务未启用时请联系管理员。</p>:empty.length?<p>尚未配置：{empty.map(key=>feedbackOptionLabels[key]).join('、')}。{empty.includes('issue_types')?'问题类型为必填，配置后才能提交。':'这些选填项可以留空。'}{!canManage?'请联系管理员配置需要的选项。':''}</p>:<p>选项来自团队配置；问题类型必填，其余可留空。</p>}</div><div>{onRetry&&<button type="button" className="fb-link" disabled={loading||disabled} onClick={()=>void onRetry()}>重新读取选项</button>}{canManage&&onManage&&<button type="button" className="fb-button" disabled={disabled||loading} onClick={onManage}>配置常用选项</button>}</div></section>;
}

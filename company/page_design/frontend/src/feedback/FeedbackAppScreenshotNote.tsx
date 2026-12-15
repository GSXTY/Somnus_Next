import type {RawFeedback} from './feedbackApi';
export function appScreenshotNames(raw?:RawFeedback):string[]{
 const record=raw?.source_record as unknown as Record<string,unknown>|undefined;
 const value=record?.img_names;
 if(Array.isArray(value))return value.filter((name):name is string=>typeof name==='string'&&name.trim().length>0);
 if(typeof value!=='string'||!value.trim())return [];
 try{const parsed:unknown=JSON.parse(value);if(Array.isArray(parsed))return parsed.filter((name):name is string=>typeof name==='string'&&name.trim().length>0);}catch{}
 return value.split(/[,;\n]/).map(name=>name.trim()).filter(Boolean);
}
export function FeedbackAppScreenshotNote({raw,canRead,loading}:{raw?:RawFeedback;canRead:boolean;loading:boolean}){
 const names=canRead?appScreenshotNames(raw):[];
 return <section className="fb-detail-section fb-detail-images"><header><h3>反馈截图</h3></header>{!canRead?<p className="fb-muted">截图仅提交者和管理员可查看。</p>:loading&&!raw?<p className="fb-muted" role="status">正在读取截图信息…</p>:names.length?<><p className="fb-muted">原反馈包含 {names.length} 张截图，图片地址尚未接通。</p><p className="fb-muted">问题描述可正常查看；截图接通后在这里预览。</p></>:<p className="fb-muted">{raw?'原反馈未提供截图。':'暂未取得原反馈的截图信息。'}</p>}</section>;
}

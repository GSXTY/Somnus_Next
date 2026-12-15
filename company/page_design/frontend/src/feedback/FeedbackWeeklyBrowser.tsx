import {useEffect,useState} from 'react';
import {FeedbackError,feedbackApi,feedbackErrorMessage,type Page,type WeeklyMeta,type WeeklyReport} from './feedbackApi';
import {FeedbackDialogFocus} from './FeedbackDialogFocus';
import {FeedbackWeeklyDetail} from './FeedbackDetails';
import {weeklyPeriod} from './weeklyPresentation';

export function FeedbackWeeklyBrowser({onClose,onIssue,onWeek,manualOnly=false,localPreview=false,unknownDateCount=0}:{onClose():void;onIssue(id:string):void;onWeek(week:string):void;manualOnly?:boolean;localPreview?:boolean;unknownDateCount?:number}){
  const [offset,setOffset]=useState(0),[reload,setReload]=useState(0),[reports,setReports]=useState<Page<WeeklyMeta>>();
  const [loading,setLoading]=useState(true),[error,setError]=useState('');
  const [selected,setSelected]=useState(''),[detailReload,setDetailReload]=useState(0),[report,setReport]=useState<WeeklyReport>();
  const [detailLoading,setDetailLoading]=useState(false),[detailError,setDetailError]=useState('');
  const [previewTicket,setPreviewTicket]=useState(0);
  function clearDenied(failure:unknown){if(failure instanceof FeedbackError&&['not_authenticated','session_expired','forbidden'].includes(failure.code)){setReports(undefined);setSelected('');setReport(undefined);setError(feedbackErrorMessage(failure));return true;}return false;}
  useEffect(()=>{
    const control=new AbortController();setLoading(true);setError('');if(localPreview)setPreviewTicket(0);
    void feedbackApi.reports(offset,control.signal).then(value=>{if(control.signal.aborted)return;if(localPreview&&!value.items.every(item=>item.local_preview===true&&item.local_weekly_date_basis==='feedback_date'))throw new FeedbackError('invalid_response','本地预览未就绪，请重试');setReports(value);if(localPreview)setSelected(current=>value.items.some(item=>item.id===current)?current:value.items[0]?.id||'');})
      .catch(failure=>{if(!control.signal.aborted){clearDenied(failure);setError(feedbackErrorMessage(failure));}})
      .finally(()=>{if(!control.signal.aborted)setLoading(false);});
    return()=>control.abort();
  },[offset,reload,localPreview]);
  useEffect(()=>{
    if(!selected||localPreview&&previewTicket===0){setReport(undefined);setDetailLoading(false);setDetailError('');return;}
    const control=new AbortController();setDetailLoading(true);setDetailError('');setReport(undefined);
    void feedbackApi.report(selected,control.signal).then(value=>{if(control.signal.aborted)return;if(localPreview&&(value.report.local_preview!==true||value.report.local_weekly_date_basis!=='feedback_date'))throw new FeedbackError('invalid_response','本地预览未就绪，请重试');setReport(value.report);})
      .catch(failure=>{if(!control.signal.aborted&&!clearDenied(failure))setDetailError(feedbackErrorMessage(failure));})
      .finally(()=>{if(!control.signal.aborted)setDetailLoading(false);});
    return()=>control.abort();
  },[selected,detailReload,localPreview,previewTicket]);
  function page(next:number){setSelected('');setPreviewTicket(0);setOffset(next);}
  return <div className="fb-overlay">
    <button type="button" tabIndex={-1} className="fb-backdrop" aria-label="关闭周报" onClick={onClose}/>
    <section className="fb-drawer fb-drawer-large fb-weekly-browser" role="dialog" aria-modal="true" aria-labelledby="feedback-weekly-title" tabIndex={-1}>
      <FeedbackDialogFocus onClose={onClose}/>
      <header className="fb-drawer-head"><h2 id="feedback-weekly-title" title="每周一汇总上一周反馈">{localPreview?'本地周报预览':'团队周报'}</h2><button type="button" data-dialog-initial-focus className="fb-close" aria-label="关闭周报" onClick={onClose}>×</button></header>
      <div className="fb-drawer-body">
        <div className="fb-weekly-toolbar">{localPreview&&<button type="button" className="fb-button primary" disabled={loading||detailLoading||!selected} onClick={()=>setPreviewTicket(value=>value+1)}>{detailLoading?'正在生成…':'生成本地预览'}</button>}<button type="button" className="fb-button" disabled={loading} onClick={()=>setReload(value=>value+1)}>刷新周报</button></div>
        {localPreview&&<p className="fb-notice">仅在本机按原反馈日期计算，不上传服务器，不调用 AI。{Number.isSafeInteger(unknownDateCount)&&unknownDateCount>0&&` ${unknownDateCount} 条未提供反馈日期，未计入预览。`}</p>}
        {loading&&<p className="fb-muted" role="status">正在读取周报…</p>}
        {error&&<div className="fb-inline-feedback-error" role="alert"><span>{reports?'周报更新失败，保留上一次结果。':''}{error}</span><button type="button" className="fb-button" onClick={()=>setReload(value=>value+1)}>重试加载</button></div>}
        <nav className="fb-weekly-list" aria-label="选择周报" aria-busy={loading}>{reports?.items.map(meta=><button type="button" className="fb-button" key={meta.id} disabled={loading} aria-pressed={selected===meta.id} onClick={()=>{setSelected(meta.id);if(localPreview)setPreviewTicket(0);}}>{weeklyPeriod(meta.week_start,meta.week_end).label} · {meta.issue_count} 条</button>)}</nav>
        {!loading&&!error&&reports?.total===0&&<p className="fb-empty">{localPreview?'本地记录暂无可预览的反馈周':'暂无周报，生成后会显示在这里。'}</p>}
        {detailLoading&&<p className="fb-muted" role="status">正在读取所选周报…</p>}
        {detailError&&<div className="fb-inline-feedback-error" role="alert"><span>{detailError}</span><button type="button" className="fb-button" onClick={()=>setDetailReload(value=>value+1)}>重试报告</button></div>}
        {report&&report.id===selected&&<FeedbackWeeklyDetail report={report} onIssue={onIssue} onWeek={onWeek} manualOnly={manualOnly}/>}
      </div>
      <footer className="fb-drawer-foot"><span className="fb-dialog-meta">{reports?`共 ${reports.total} 期`:'周报'}</span><div><button type="button" className="fb-button" disabled={loading||!reports||reports.offset===0} onClick={()=>page(Math.max(0,(reports?.offset||0)-(reports?.limit||10)))}>上一页</button><button type="button" className="fb-button" disabled={loading||!reports||reports.offset+reports.items.length>=reports.total} onClick={()=>{if(reports)page(reports.offset+reports.limit);}}>下一页</button></div><button type="button" className="fb-button primary" onClick={onClose}>关闭</button></footer>
    </section>
  </div>;
}

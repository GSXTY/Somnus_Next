import {useEffect,useRef,useState} from 'react'
import type {DocumentEntry,DocumentFile,DocumentScope} from '../../../page_design/frontend/src/documents/documentLibraryBridge'
import {renderDocx,openPdf} from './documentPreviewRenderer'

type Disposable={dispose():void}
type PdfHandle=Disposable&{pageCount:number;render(canvas:HTMLCanvasElement,page:number,scale:number,signal:AbortSignal):Promise<void>}
type ReadBridge={readFile(scope:DocumentScope,path:string):Promise<DocumentFile>}
const problem=(error:unknown)=>error instanceof Error?error.message:'无法预览此文档，请下载后查看。'
export function documentPreviewKind(file:Pick<DocumentFile,'name'|'mimeType'>){
 const extension=file.name.split('.').pop()?.toLowerCase()
 if(extension==='docm'||extension==='doc')return 'unsupported'
 if(extension==='docx')return 'docx'
 if(extension==='pdf'||file.mimeType==='application/pdf')return 'pdf'
 if(/^image\/(png|jpeg|gif|webp)$/.test(file.mimeType))return 'image'
 return file.mimeType==='text/plain'?'text':'unsupported'
}
export function DocxView({bytes}:{bytes:Uint8Array}){
 const element=useRef<HTMLDivElement>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true)
 useEffect(()=>{const abort=new AbortController();let handle:Disposable|undefined;setLoading(true);setError('')
  void renderDocx(element.current!,bytes,abort.signal).then(value=>{if(abort.signal.aborted)value.dispose();else{handle=value;setLoading(false)}}).catch(failure=>{if(!abort.signal.aborted){setError(problem(failure));setLoading(false)}})
  return()=>{abort.abort();handle?.dispose()}
 },[bytes])
 return <><p className="sd-preview-note">正文阅读预览；复杂排版、公式或图表可能与原文件不同，完整内容可下载后用 Word/WPS 查看。</p>{loading&&<p role="status" className="sd-preview-status">正在解析Word文档…</p>}{error&&<p role="alert" className="sd-error">{error}</p>}<div ref={element} className="sd-docx-content" aria-label="Word正文"/></>
}
export function PdfView({bytes,name}:{bytes:Uint8Array;name:string}){
 const canvas=useRef<HTMLCanvasElement>(null),[pdf,setPdf]=useState<PdfHandle>(),[page,setPage]=useState(1),[scale,setScale]=useState(1),[error,setError]=useState(''),[painting,setPainting]=useState(false)
 useEffect(()=>{const abort=new AbortController();let handle:PdfHandle|undefined;setPdf(undefined);setPage(1);setError('')
  void openPdf(bytes,abort.signal).then(value=>{if(abort.signal.aborted)value.dispose();else{handle=value;setPdf(value)}}).catch(failure=>{if(!abort.signal.aborted)setError(problem(failure))})
  return()=>{abort.abort();handle?.dispose()}
 },[bytes])
 useEffect(()=>{if(!pdf||!canvas.current)return;const abort=new AbortController(),surface=canvas.current;setPainting(true);setError('')
  void pdf.render(surface,page,scale,abort.signal).catch(failure=>{if(!abort.signal.aborted)setError(problem(failure))}).finally(()=>{if(!abort.signal.aborted)setPainting(false)})
  return()=>{abort.abort();surface.width=0;surface.height=0}
 },[pdf,page,scale])
 return <div className="sd-pdf-view"><div className="sd-pdf-toolbar" aria-label="PDF翻页与缩放">
   <button type="button" disabled={!pdf||page<=1} onClick={()=>setPage(value=>value-1)}>上一页</button><span aria-live="polite">{pdf?`第 ${page} / ${pdf.pageCount} 页`:'正在读取PDF…'}</span><button type="button" disabled={!pdf||page>=pdf.pageCount} onClick={()=>setPage(value=>value+1)}>下一页</button>
   <label>缩放 <select aria-label="PDF缩放" value={scale} onChange={event=>setScale(Number(event.target.value))}>{[.5,.75,1,1.25,1.5,2].map(value=><option key={value} value={value}>{value*100}%</option>)}</select></label>
  </div>{error&&<p className="sd-error" role="alert">{error}</p>}{painting&&<p role="status" className="sd-preview-status">正在绘制第{page}页…</p>}<div className="sd-pdf-canvas-scroll"><canvas ref={canvas} aria-label={`${name} 第${page}页`} hidden={!pdf}/></div></div>
}
export function ImageView({file,bytes}:{file:DocumentFile;bytes:Uint8Array}){
 const [url,setUrl]=useState('')
 useEffect(()=>{const value=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:file.mimeType}));setUrl(value);return()=>URL.revokeObjectURL(value)},[file,bytes])
 return url?<img className="sd-preview-image" src={url} alt={file.name}/>:<p role="status">正在读取图片…</p>
}
export function DocumentPreview({scope,entry,bridge,onClose,onDownload}:{scope:DocumentScope;entry:DocumentEntry;bridge:ReadBridge;onClose():void;onDownload():void}){
 const dialog=useRef<HTMLDialogElement>(null),key=scope+':'+entry.path
 const [loaded,setLoaded]=useState<{key:string;file:DocumentFile;bytes:Uint8Array}>(),[failure,setFailure]=useState<{key:string;message:string}>()
 const current=loaded?.key===key?loaded:undefined,error=failure?.key===key?failure.message:''
 useEffect(()=>{const element=dialog.current!;element.showModal();return()=>element.close()},[])
 useEffect(()=>{let active=true;setFailure(undefined);setLoaded(undefined)
  void bridge.readFile(scope,entry.path).then(file=>{if(!active)return;const bytes=Uint8Array.from(atob(file.dataBase64),char=>char.charCodeAt(0));if(active)setLoaded({key,file,bytes})}).catch(reason=>{if(active)setFailure({key,message:problem(reason)})})
  return()=>{active=false}
 },[bridge,scope,entry.path,key])
 const kind=current?documentPreviewKind(current.file):undefined
 return <dialog ref={dialog} className="sd-dialog sd-document-preview" aria-label={entry.name+'预览'} onCancel={event=>{event.preventDefault();onClose()}}>
  <header><div><h2 title={entry.name}>{entry.name}</h2><p className="sd-preview-note">本机只读预览</p></div><button type="button" aria-label="关闭预览" onClick={onClose}>×</button></header>
  <div className="sd-document-preview-body" key={key}>
   {!current&&!error&&<p role="status" className="sd-preview-status">正在读取文档…</p>}{error&&<p role="alert" className="sd-error">{error}</p>}
   {current&&<>{kind==='docx'?<DocxView bytes={current.bytes}/>:kind==='pdf'?<PdfView bytes={current.bytes} name={current.file.name}/>:kind==='image'?<ImageView file={current.file} bytes={current.bytes}/>:kind==='text'?<pre className="sd-preview-text">{new TextDecoder().decode(current.bytes)}</pre>:<p className="sd-preview-status">此格式暂不支持内嵌预览，请下载后查看。内置预览不执行DOC/DOCM宏。</p>}</>}
  </div><footer><button type="button" className="sd-btn" onClick={onDownload}>下载</button><button type="button" className="sd-btn primary" onClick={onClose}>关闭</button></footer>
 </dialog>
}

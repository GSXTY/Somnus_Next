import createDOMPurify from 'dompurify';
import {docxWorker,pdfMain,pdfWorker,assets,pdfVersion} from 'virtual:document-preview-assets';
const MAX_FILE=10*1024*1024;
const abort=()=>new DOMException('Preview cancelled.','AbortError');
function check(bytes,signal){signal.throwIfAborted();if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>MAX_FILE)throw Error('\u6587\u6863\u8d85\u8fc7\u9884\u89c8\u5927\u5c0f\u9650\u5236\u3002');}
function scriptUrl(source){return URL.createObjectURL(new Blob([source],{type:'text/javascript'}));}
export async function renderDocx(container,bytes,signal){
 check(bytes,signal);const url=scriptUrl(docxWorker),worker=new Worker(url,{name:'Somnus-Word-preview'});
 const urls=[];let disposed=false;
 const host=document.createElement('div');host.className='somnus-docx-isolated';
 const shadow=host.attachShadow({mode:'open'});
 const dispose=()=>{if(disposed)return;disposed=true;worker.terminate();URL.revokeObjectURL(url);for(const item of urls)URL.revokeObjectURL(item);host.remove();};
 try{
  const result=await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{dispose();reject(Error('Word \u9884\u89c8\u8d85\u65f6\uff0c\u8bf7\u91cd\u65b0\u6253\u5f00\u3002'));},30000);
   const cancelled=()=>{clearTimeout(timer);dispose();reject(abort());};
   signal.addEventListener('abort',cancelled,{once:true});
   const finish=(callback,value)=>{clearTimeout(timer);signal.removeEventListener('abort',cancelled);callback(value);};
   worker.onerror=()=>finish(reject,Error('\u65e0\u6cd5\u9884\u89c8\u6b64 Word \u6587\u6863\u3002'));
   worker.onmessage=event=>event.data?.ok?finish(resolve,event.data):finish(reject,Error('\u6587\u6863\u683c\u5f0f\u4e0d\u53d7\u652f\u6301\u6216\u672a\u901a\u8fc7\u5b89\u5168\u68c0\u67e5\u3002'));
   const copy=bytes.slice();worker.postMessage(copy.buffer,[copy.buffer]);
  });
  signal.throwIfAborted();if(disposed)throw abort();
  worker.terminate();URL.revokeObjectURL(url);
  if(typeof result.html!=='string'||result.html.length>4*1024*1024||!Array.isArray(result.images)||result.images.length>50)throw Error('Word \u5185\u5bb9\u8d85\u8fc7\u5b89\u5168\u9884\u89c8\u9650\u5236\u3002');
  const purifier=createDOMPurify(window);
  const fragment=purifier.sanitize(result.html,{
   RETURN_DOM_FRAGMENT:true,ALLOWED_TAGS:['p','h1','h2','h3','h4','h5','h6','strong','em','u','s','strike','br','hr','ul','ol','li','table','thead','tbody','tr','td','th','img','sup','sub','blockquote','pre','code','span'],
   ALLOWED_ATTR:['colspan','rowspan','alt','data-somnus-image'],ALLOW_DATA_ATTR:false,FORBID_TAGS:['style','svg','math','iframe','object','script','link','base','form'],FORBID_ATTR:['style','href','src','srcset','id','class']
  });
  if(fragment.querySelectorAll('*').length>40000)throw Error('Word \u5185\u5bb9\u8d85\u8fc7\u5b89\u5168\u9884\u89c8\u9650\u5236\u3002');
  for(const cell of fragment.querySelectorAll('[colspan],[rowspan]'))for(const attr of ['colspan','rowspan']){const value=cell.getAttribute(attr);if(value!==null&&(!/^\d{1,3}$/.test(value)||Number(value)<1||Number(value)>100))cell.removeAttribute(attr);}
  const images=new Map(result.images.map(item=>[item.id,item]));
  for(const element of fragment.querySelectorAll('img')){
   const item=images.get(element.getAttribute('data-somnus-image'));
   element.removeAttribute('data-somnus-image');
   if(!item||!['image/png','image/jpeg','image/webp'].includes(item.mime)||!(item.data instanceof Uint8Array)||item.data.length>5*1024*1024){element.remove();continue;}
   const imageUrl=URL.createObjectURL(new Blob([item.data],{type:item.mime}));urls.push(imageUrl);element.src=imageUrl;element.loading='lazy';element.decoding='async';
  }
  const style=document.createElement('style');
  style.textContent=':host{display:block;color:#172824;background:white;font:15px/1.75 system-ui,sans-serif;overflow-wrap:anywhere}article{padding:32px;max-width:900px;margin:auto}p{margin:.7em 0}h1,h2,h3,h4{line-height:1.35}table{border-collapse:collapse;max-width:100%;display:block;overflow:auto}td,th{border:1px solid #dfe7e3;padding:8px;min-width:48px}img{max-width:100%;height:auto}pre{white-space:pre-wrap}a{color:inherit}';
  const article=document.createElement('article');article.append(fragment);shadow.append(style,article);container.replaceChildren(host);
  signal.addEventListener('abort',dispose,{once:true});
  return {dispose(){signal.removeEventListener('abort',dispose);dispose();}};
 }catch(error){dispose();throw error;}
}
let pdfModule;
async function getPdf(){
 if(!pdfModule){const url=scriptUrl(pdfMain);pdfModule=import(/* @vite-ignore */url).finally(()=>URL.revokeObjectURL(url));}
 return pdfModule;
}
function decode(value){const raw=atob(value),out=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)out[i]=raw.charCodeAt(i);return out;}
export class LocalBinaryDataFactory{
 async fetch({kind,filename}){
  if(!['cMapUrl','standardFontDataUrl','wasmUrl'].includes(kind)||typeof filename!=='string'||!/^[A-Za-z0-9_.-]+$/.test(filename))throw Error('Unavailable local PDF resource.');
  const value=assets[kind+'/'+filename];if(!value)throw Error('Unavailable local PDF resource.');
  return decode(value);
 }
}
export async function openPdf(bytes,signal){
 check(bytes,signal);if(new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-')throw Error('\u4e0d\u662f\u6709\u6548\u7684 PDF \u6587\u4ef6\u3002');
 const pdf=await getPdf();signal.throwIfAborted();
 const url=scriptUrl(pdfWorker),port=new Worker(url,{type:'module',name:'Somnus-PDF-'+pdfVersion});
 let task,documentProxy,activeRender,disposed=false,renderEpoch=0,rejectOpen,openError;
 const openFailure=new Promise((_,reject)=>{rejectOpen=reject;});openFailure.catch(()=>{});
 const dispose=()=>{
  if(disposed)return;disposed=true;renderEpoch++;rejectOpen(abort());activeRender?.cancel();
  let finalized=false;
  const finalize=()=>{if(finalized)return;finalized=true;port.terminate();URL.revokeObjectURL(url);};
  const fallback=setTimeout(finalize,100);
  try{Promise.resolve(task?.destroy()).catch(()=>{}).finally(()=>{clearTimeout(fallback);finalize();});}
  catch{clearTimeout(fallback);finalize();}
 };
 signal.addEventListener('abort',dispose,{once:true});
 const failOpen=message=>{openError=Error(message);rejectOpen(openError);dispose();};
 port.onerror=()=>failOpen('\u65e0\u6cd5\u542f\u52a8 PDF \u9884\u89c8\u5f15\u64ce\u3002');
 const timer=setTimeout(()=>failOpen('PDF \u9884\u89c8\u8d85\u65f6\uff0c\u8bf7\u91cd\u65b0\u6253\u5f00\u3002'),30000);
 try{
  const worker=new pdf.PDFWorker({port});
  task=pdf.getDocument({data:bytes.slice(),worker,BinaryDataFactory:LocalBinaryDataFactory,useWorkerFetch:false,
   isEvalSupported:false,enableXfa:false,disableWorkerRendering:true,isOffscreenCanvasSupported:false,isImageDecoderSupported:false,
   maxImageSize:12000000,canvasMaxAreaInBytes:64*1024*1024,stopAtErrors:true,
   cMapPacked:true,useSystemFonts:true,disableFontFace:false,disableRange:true,disableStream:true,disableAutoFetch:true,verbosity:0});
  task.onPassword=()=>failOpen('\u6682\u4e0d\u652f\u6301\u9884\u89c8\u52a0\u5bc6 PDF\uff0c\u8bf7\u4e0b\u8f7d\u540e\u6253\u5f00\u3002');
  documentProxy=await Promise.race([task.promise,openFailure]);signal.throwIfAborted();if(disposed)throw abort();
  if(!Number.isInteger(documentProxy.numPages)||documentProxy.numPages>500)throw Error('PDF \u9875\u6570\u8d85\u8fc7\u9884\u89c8\u9650\u5236\u3002');
  clearTimeout(timer);
  return {pageCount:documentProxy.numPages,async render(canvas,page,scale,renderSignal){
   if(disposed)throw abort();renderSignal.throwIfAborted();
   if(!Number.isInteger(page)||page<1||page>documentProxy.numPages||!Number.isFinite(scale)||scale<0.25||scale>3)throw Error('PDF \u9875\u7801\u6216\u7f29\u653e\u6bd4\u4f8b\u65e0\u6548\u3002');
   const epoch=++renderEpoch,previous=activeRender;if(previous){previous.cancel();await previous.promise.catch(()=>{});}
   renderSignal.throwIfAborted();if(disposed||epoch!==renderEpoch)throw abort();
   const pdfPage=await documentProxy.getPage(page);renderSignal.throwIfAborted();if(disposed||epoch!==renderEpoch)throw abort();
   const viewport=pdfPage.getViewport({scale}),ratio=Math.min(window.devicePixelRatio||1,2),width=Math.ceil(viewport.width*ratio),height=Math.ceil(viewport.height*ratio);
   if(!Number.isFinite(width)||!Number.isFinite(height)||width<1||height<1||width>8192||height>8192||width*height>16000000)throw Error('PDF \u9875\u9762\u8d85\u8fc7\u5b89\u5168\u9884\u89c8\u9650\u5236\u3002');
   canvas.width=width;canvas.height=height;canvas.style.width=viewport.width+'px';canvas.style.height=viewport.height+'px';
   const context=canvas.getContext('2d',{alpha:false});if(!context)throw Error('\u5f53\u524d\u73af\u5883\u65e0\u6cd5\u7ed8\u5236 PDF \u9875\u9762\u3002');
   const current=pdfPage.render({canvas,canvasContext:context,viewport,transform:ratio===1?undefined:[ratio,0,0,ratio,0,0],annotationMode:pdf.AnnotationMode.DISABLE});
   activeRender=current;const cancel=()=>current.cancel();renderSignal.addEventListener('abort',cancel,{once:true});
   try{await current.promise;renderSignal.throwIfAborted();if(disposed)throw abort();}
   finally{renderSignal.removeEventListener('abort',cancel);if(activeRender===current)activeRender=null;pdfPage.cleanup();}
  },dispose(){signal.removeEventListener('abort',dispose);dispose();}};
 }catch(error){clearTimeout(timer);signal.removeEventListener('abort',dispose);dispose();if(signal.aborted)throw abort();throw openError||Error('\u65e0\u6cd5\u9884\u89c8\u6b64 PDF\uff0c\u6587\u4ef6\u53ef\u80fd\u5df2\u635f\u574f\u6216\u683c\u5f0f\u4e0d\u53d7\u652f\u6301\u3002');}
}

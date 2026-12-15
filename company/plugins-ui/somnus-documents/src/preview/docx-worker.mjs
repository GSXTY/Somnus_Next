import mammoth from 'mammoth';
import {DOMParser, XMLSerializer} from '@xmldom/xmldom';
import {boundedUnzip,zipSync,LIMITS,imageInfo} from './zipSafety.mjs';
const fail=()=>new Error('Unsupported or unsafe Word document.');
const encode=new TextEncoder();
function cleanXml(data,name){
 if(data.length>LIMITS.xml)throw fail();
 const utf16=data[0]===255&&data[1]===254?'utf-16le':data[0]===254&&data[1]===255?'utf-16be':'utf-8';
 const source=new TextDecoder(utf16,{fatal:true}).decode(data);
 if(/<!DOCTYPE|<!ENTITY|<\?(?!xml\s)/i.test(source)||(source.match(/</g)||[]).length>40000)throw fail();
 let malformed=false;
 const doc=new DOMParser({errorHandler:{warning(){malformed=true;},error(){malformed=true;},fatalError(){malformed=true;}}}).parseFromString(source,'application/xml');
 if(malformed||!doc.documentElement)throw fail();
 const nodes=Array.from(doc.getElementsByTagName('*'));
 for(const node of nodes){
  if(['altChunk','object','OLEObject','control','script'].includes(node.localName))throw fail();
  if(node.localName==='hyperlink'){while(node.firstChild)node.parentNode.insertBefore(node.firstChild,node);node.parentNode.removeChild(node);continue;}
  if(node.localName==='Relationship'){
   const mode=(node.getAttribute('TargetMode')||'').trim(),target=(node.getAttribute('Target')||'').trim();
   if(mode?.toLowerCase()==='external'||/^[a-z][a-z0-9+.-]*:|^[/\\]{2}/i.test(target))node.parentNode.removeChild(node);
  }
 }
 return encode.encode(new XMLSerializer().serializeToString(doc));
}
export async function convertWord(bytes){
 const files=boundedUnzip(bytes);
 for(const name of Object.keys(files))if(/\.(xml|rels)$/i.test(name))files[name]=cleanXml(files[name],name);
 const normalized=zipSync(files,{level:0});
 let imageCount=0,imageBytes=0,imagePixels=0;
 const images=[];
 const converted=await mammoth.convertToHtml({arrayBuffer:normalized.buffer},{
  externalFileAccess:false,includeEmbeddedStyleMap:false,includeDefaultStyleMap:true,ignoreEmptyParagraphs:false,
  convertImage:mammoth.images.imgElement(async image=>{
   if(++imageCount>50)throw fail();
   const data=new Uint8Array(await image.readAsArrayBuffer());imageBytes+=data.length;
   if(imageBytes>16*1024*1024)throw fail();
   const info=imageInfo(data),mime=info.mime;imagePixels+=info.width*info.height;if(mime!==image.contentType||imagePixels>24000000)throw fail();
   const id='somnus-image-'+imageCount;images.push({id,mime,data});
   return {'data-somnus-image':id};
  })
 });
 if(converted.value.length>4*1024*1024)throw fail();
 return {html:converted.value,images};
}
if(typeof self!=='undefined')self.onmessage=async event=>{
 try{const result=await convertWord(new Uint8Array(event.data));self.postMessage({ok:true,...result},result.images.map(image=>image.data.buffer));}
 catch{self.postMessage({ok:false});}
};

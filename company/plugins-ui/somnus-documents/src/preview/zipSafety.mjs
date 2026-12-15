import {Unzip, UnzipInflate, zipSync} from 'fflate';
export const LIMITS={file:10*1024*1024,total:32*1024*1024,entry:8*1024*1024,entries:512,ratio:100,xml:2*1024*1024};
const invalid=()=>new Error('\u6587\u6863\u683c\u5f0f\u4e0d\u53d7\u652f\u6301\u6216\u672a\u901a\u8fc7\u5b89\u5168\u68c0\u67e5\u3002');
export function zipMetadata(bytes){
 if(!(bytes instanceof Uint8Array)||bytes.length<22||bytes.length>LIMITS.file)throw invalid();
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let end=-1;
 for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(v.getUint32(i,true)===0x06054b50&&i+22+v.getUint16(i+20,true)===bytes.length){end=i;break;}
 if(end<0||v.getUint16(end+4,true)||v.getUint16(end+6,true))throw invalid();
 const count=v.getUint16(end+10,true),offset=v.getUint32(end+16,true),size=v.getUint32(end+12,true);
 if(!count||count>LIMITS.entries||v.getUint16(end+8,true)!==count||offset+size!==end)throw invalid();
 const names=new Map();let p=offset,total=0;
 for(let i=0;i<count;i++){
  if(p+46>end||v.getUint32(p,true)!==0x02014b50)throw invalid();
  const flags=v.getUint16(p+8,true),method=v.getUint16(p+10,true),compressed=v.getUint32(p+20,true),expanded=v.getUint32(p+24,true);
  const nl=v.getUint16(p+28,true),extra=v.getUint16(p+30,true),comment=v.getUint16(p+32,true),local=v.getUint32(p+42,true);
  if(p+46+nl+extra+comment>end||local+30>offset||v.getUint32(local,true)!==0x04034b50||(flags&1)||![0,8].includes(method))throw invalid();
  const name=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(p+46,p+46+nl));
  if(!name||name.includes('\\')||name.includes('\0')||name.startsWith('/')||name.split('/').includes('..')||names.has(name))throw invalid();
  if(/(?:vbaproject|activex|embeddings|\.bin$|\.html?$|\.svg$|altchunk)/i.test(name))throw invalid();
  total+=expanded;
  if(expanded>LIMITS.entry||total>LIMITS.total||(expanded>0&&(!compressed||expanded/compressed>LIMITS.ratio)))throw invalid();
  names.set(name,{expanded,compressed});p+=46+nl+extra+comment;
 }
 if(p!==end||!names.has('[Content_Types].xml')||!names.has('word/document.xml'))throw invalid();
 return names;
}
export function boundedUnzip(bytes){
 const metadata=zipMetadata(bytes),result=Object.create(null),seen=new Set();let total=0,failure=null;
 const unzip=new Unzip(file=>{
  if(failure)return;const expected=metadata.get(file.name);
  if(!expected||seen.has(file.name)){failure=invalid();return;}
  seen.add(file.name);let size=0;const chunks=[];
  file.ondata=(error,chunk,final)=>{
   if(failure)return;
   if(error){failure=invalid();file.terminate();return;}
   size+=chunk.length;total+=chunk.length;
   if(size>LIMITS.entry||size>expected.expanded||total>LIMITS.total){failure=invalid();file.terminate();return;}
   chunks.push(chunk);
   if(final){
    if(size!==expected.expanded){failure=invalid();return;}
    const data=new Uint8Array(size);let cursor=0;for(const part of chunks){data.set(part,cursor);cursor+=part.length;}
    result[file.name]=data;
   }
  };file.start();
 });
 unzip.register(UnzipInflate);
 // Tiny compressed input chunks bound expansion per callback even with forged sizes.
 for(let p=0;p<bytes.length;p+=512){unzip.push(bytes.subarray(p,p+512),p+512>=bytes.length);if(failure)throw failure;}
 if(failure||seen.size!==metadata.size||Object.keys(result).length!==metadata.size)throw invalid();
 return result;
}
export function imageInfo(bytes){
 const b=bytes;let mime='',width=0,height=0;const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
 if(b.length>=24&&[137,80,78,71,13,10,26,10].every((x,i)=>b[i]===x)){mime='image/png';width=v.getUint32(16);height=v.getUint32(20);let p=8;while(p+12<=b.length){const length=v.getUint32(p);if(length>b.length-p-12)throw invalid();const kind=String.fromCharCode(...b.subarray(p+4,p+8));if(kind==='acTL')throw invalid();p+=12+length;if(kind==='IEND')break;}}
 else if(b.length>=12&&b[0]===255&&b[1]===216&&b[2]===255){
  mime='image/jpeg';let p=2;
  while(p+4<=b.length){if(b[p++]!==255)throw invalid();while(b[p]===255)p++;const marker=b[p++];if(marker===217||marker===218)break;
   const size=v.getUint16(p);if(size<2||p+size>b.length)throw invalid();
   if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)){if(size<7)throw invalid();height=v.getUint16(p+3);width=v.getUint16(p+5);break;}p+=size;
  }
 }else if(b.length>=30&&String.fromCharCode(...b.subarray(0,4))==='RIFF'&&String.fromCharCode(...b.subarray(8,12))==='WEBP'){
  mime='image/webp';const type=String.fromCharCode(...b.subarray(12,16));
  if(type==='VP8X'){if(b[20]&2)throw invalid();width=1+b[24]+(b[25]<<8)+(b[26]<<16);height=1+b[27]+(b[28]<<8)+(b[29]<<16);}
  else if(type==='VP8 '&&b[23]===157&&b[24]===1&&b[25]===42){width=v.getUint16(26,true)&16383;height=v.getUint16(28,true)&16383;}
  else if(type==='VP8L'&&b[20]===47){const bits=v.getUint32(21,true);width=(bits&16383)+1;height=((bits>>>14)&16383)+1;}
 }
 if(!mime||!width||!height||width>8192||height>8192||width*height>12000000||b.length>5*1024*1024)throw invalid();
 return {mime,width,height};
}
export function imageMime(bytes){return imageInfo(bytes).mime;}
export {zipSync};

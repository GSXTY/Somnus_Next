/** Trusted current-session present receipts, bounded filesystem reads and immutable snapshots. */
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, writeFileSync, renameSync, unlinkSync, openSync, fsyncSync, closeSync } from 'node:fs'
import { dirname, basename, win32, posix, join } from 'node:path'
const MAX_BYTES=10*1024*1024
const digest=value=>createHash('sha256').update(value).digest('hex')
const flavor=value=>/^(?:[A-Za-z]:[\\/]|\\\\)/.test(value)?win32:posix
const canonical=value=>{const p=flavor(value);return p===win32?p.normalize(value).toLowerCase():p.normalize(value)}
export class ExcelSourceError extends Error { constructor(code,message){super(message);this.code=code} }
const reject=(code,message)=>{throw new ExcelSourceError(code,message)}
function validRef(ref){return ref&&/^sha256:[a-f0-9]{64}$/.test(ref.attachmentId)&&Number.isSafeInteger(ref.bytes)&&ref.bytes>0&&ref.bytes<=MAX_BYTES&&typeof ref.name==='string'&&ref.name.length<=128&&/\.xlsx$/i.test(ref.name)&&!/[\/\\\x00-\x1f]/.test(ref.name)}

/** Receipts must match a successful real present call, not assistant/tool text or a fork seed. */
export function presentedExcelReceipts(session) {
 const inherited=Math.max(0,session?.inheritedEventCount||0)
 const events=(session?.snapshotEvents(inherited)??[]).filter(e=>Number.isSafeInteger(e.seq)&&e.seq>=inherited)
 const calls=new Map(events.filter(e=>e.type==='tool/call'&&e.data?.name==='present').map(e=>[e.data.callId,e.data]))
 const successful=new Set(events.filter(e=>{const m=e.data?.message,call=calls.get(m?.toolCallId);return e.type==='tool/result'&&m?.role==='tool'&&m?.source?.kind==='tool'&&m?.isError===false&&call&&e.data.turn===call.turn}).map(e=>e.data.message.toolCallId))
 const receipts=[]
 for(const event of events) {
  const data=event.data,call=calls.get(data?.callId)
  if(event.type!=='deliverables/presented'||!call||!successful.has(data.callId)||call.turn!==data.turn||!Number.isSafeInteger(data.turn)||data.turn<1||!Array.isArray(data.files))continue
  for(const [index,file] of data.files.entries()) {
   const path=file?.path,p=typeof path==='string'?flavor(path):null
   if(!p||!p.isAbsolute(path)||!path.toLowerCase().endsWith('.xlsx')||/[\x00-\x1f]/.test(path))continue
   const name=p.basename(path)
   if(name.length>128)continue
   receipts.push({resource_id:`presented:${event.seq}:${index}`,source_kind:'generated',name,path,seq:event.seq,index,callId:data.callId})
  }
 }
 return receipts
}

/** Private metadata only; bytes remain in the official immutable attachment store. */
export function createPresentedRegistry(home) {
 const file=home?join(home,'somnus-excel-presented.json'):null
 function read(){
  if(!file)reject('snapshot_unavailable','会话生成文件快照服务尚未就绪，请稍后重试。')
  try{
   const stat=lstatSync(file)
   if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4*1024*1024)throw Error()
   const value=JSON.parse(readFileSync(file,'utf8'))
   if(value?.schema!==1||!value.records||typeof value.records!=='object'||Array.isArray(value.records))throw Error()
   return value
  }catch(error){if(error?.code==='ENOENT')return {schema:1,records:{}};reject('snapshot_unavailable','生成文件快照记录不可用，原文件与已有反馈未改变。')}
 }
 return {
  get(key){const value=read().records[key];if(value&&!validRef(value.ref))reject('snapshot_unavailable','生成文件快照记录无效，未读取其它文件。');return value},
  put(key,value){
   const state=read();if(Object.keys(state.records).length>=5000&&!state.records[key])reject('snapshot_capacity','生成文件快照数量已达上限，未删除历史记录。')
   state.records[key]=value
   const raw=JSON.stringify(state);if(Buffer.byteLength(raw)>4*1024*1024)reject('snapshot_capacity','生成文件快照记录已达上限，未删除历史记录。')
   const temporary=join(dirname(file),'.somnus-excel-'+randomUUID()+'.pending');let created=false
   try{writeFileSync(temporary,raw,{flag:'wx',mode:0o600});created=true;const fd=openSync(temporary,'r+');try{fsyncSync(fd)}finally{closeSync(fd)};renameSync(temporary,file)}
   catch{reject('snapshot_unavailable','无法保存生成文件快照，请重试；原文件未改变。')}
   finally{if(created)try{unlinkSync(temporary)}catch(error){if(error?.code!=='ENOENT'){} }}
  },
 }
}

export async function snapshotPresentedExcel(scope,agent,receipt,{registry,accountScope,signal}) {
 const owned=presentedExcelReceipts(agent?.session).find(r=>r.resource_id===receipt.resource_id&&r.callId===receipt.callId&&r.path===receipt.path)
 if(!owned||!/^[a-f0-9]{64}$/.test(accountScope??''))reject('artifact_not_admitted','这个生成文件未由当前会话成功登记，不会读取其它会话或路径。')
 if(!scope.fs||!scope.workingDirectory||!scope.attachments?.saveFile)reject('artifact_service_unavailable','当前环境尚未提供受管生成文件读取服务，不需要下载重传。')
 const cwd=await scope.workingDirectory.ensure(agent,signal),p=flavor(cwd)
 if(!p.isAbsolute(cwd)||flavor(receipt.path)!==p)reject('artifact_scope','生成文件不在当前会话的文件环境内。')
 const rootInfo=await scope.fs.lstat(cwd,{cwd},signal)
 if(rootInfo?.type!=='directory')reject('artifact_scope','当前会话工作目录不可用或为链接，未读取文件。')
 const root=await scope.fs.resolve(cwd,{cwd,signal}),rootPath=scope.fs.processPath(root)
 const target=await scope.fs.resolve(receipt.path,{cwd,signal}),targetPath=scope.fs.processPath(target)
 const relative=p.relative(rootPath,targetPath)
 const sourceRelative=p.relative(cwd,receipt.path)
 const expected=p.resolve(rootPath,sourceRelative)
 if(!relative||p.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+p.sep)||p.isAbsolute(sourceRelative)||sourceRelative==='..'||sourceRelative.startsWith('..'+p.sep)||canonical(expected)!==canonical(targetPath))reject('artifact_scope','生成文件已越出当前会话目录或经过链接，未读取文件。')
 const entry=await scope.fs.lstat(receipt.path,{cwd},signal),before=await scope.fs.stat(target,signal)
 if(entry?.type!=='file'||before?.type!=='file')reject('artifact_not_regular','生成文件不是可读取的普通文件。')
 if(!Number.isSafeInteger(before.size)||before.size<=0||before.size>MAX_BYTES)reject('artifact_size','生成的XLSX须为1字节到10MiB，未截断读取。')
 const key=digest(JSON.stringify([accountScope,agent.session.id,receipt.seq,receipt.index,receipt.callId,receipt.path]))
 const saved=registry.get(key)
 if(saved&&saved.version===before.version&&saved.ref.bytes===before.size)return saved.ref
 const bytes=await scope.fs.readBytes(target,signal,MAX_BYTES)
 const afterTarget=await scope.fs.resolve(receipt.path,{cwd,signal}),after=await scope.fs.stat(afterTarget,signal),afterEntry=await scope.fs.lstat(receipt.path,{cwd},signal)
 if(afterEntry?.type!=='file'||after?.type!=='file'||target.targetKey!==afterTarget.targetKey||after.version!==before.version||after.size!==bytes.byteLength||before.size!==bytes.byteLength||canonical(scope.fs.processPath(afterTarget))!==canonical(targetPath))reject('artifact_changed','生成文件在读取时发生变化，请重新present登记后再准备草稿。')
 const hash='sha256:'+digest(bytes)
 if(saved&&saved.ref.attachmentId!==hash)reject('artifact_changed','这个已登记的生成文件内容已变化，请重新present登记；已有草稿和反馈仍保留。')
 const ref=saved?.ref??await scope.attachments.saveFile({data:bytes,name:p.basename(targetPath)})
 if(!validRef(ref)||ref.attachmentId!==hash||ref.bytes!==bytes.byteLength)reject('snapshot_integrity','生成文件快照校验失败，未准备或提交反馈。')
 registry.put(key,{ref,version:after.version})
 return ref
}

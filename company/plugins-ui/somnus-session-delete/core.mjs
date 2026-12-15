/** Explicit, account-scoped deletion intent. Live owners are never dismantled by this plugin. */
import {createHash,randomUUID} from 'node:crypto'
import {existsSync,lstatSync,realpathSync,readdirSync,readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs'
import {basename,dirname,join,relative,resolve,sep,isAbsolute} from 'node:path'
export class DeleteRefusal extends Error { constructor(code,message,status=409){super(message);this.code=code;this.status=status} }
export function validSessionId(id){return typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(id)}
function refuse(code,message,status=409){throw new DeleteRefusal(code,message,status)}
const comparable=path=>process.platform==='win32'?path.toLowerCase():path
function safeDirectory(path){const info=lstatSync(path);if(info.isSymbolicLink()||!info.isDirectory()||comparable(realpathSync(path))!==comparable(resolve(path)))refuse('unsafe_path','会话存储含链接或路径异常，未执行清理。');return info}
function contained(root,path){const rel=relative(root,path);if(!rel||isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep))refuse('unsafe_path','会话路径超出存储范围。');return rel}
export function directoryVersion(directory){
 const hash=createHash('sha256');let bytes=0
 function visit(path){const info=lstatSync(path);if(info.isSymbolicLink())refuse('unsafe_path','会话存储含链接，未执行清理。');if(info.isDirectory())for(const name of readdirSync(path).sort()){const child=join(path,name);if(path===directory&&name==='session.lock'){const lock=lstatSync(child);if(lock.isSymbolicLink()||!lock.isFile())refuse('unsafe_path','会话锁路径异常。')}else visit(child)}else if(info.isFile()){hash.update(relative(directory,path));hash.update('\0');hash.update(readFileSync(path));hash.update('\0');bytes+=info.size}else refuse('unsafe_path','会话存储包含不支持的文件类型。')}
 visit(directory);return{hash:hash.digest('hex'),bytes}
}
export function exactTarget(home,sessionId,snapshot){
 if(!validSessionId(sessionId))refuse('invalid_session_id','会话标识无效。',400)
 if(snapshot?.header?.id!==sessionId||snapshot.location?.kind!=='jsonl'||typeof snapshot.location.path!=='string')refuse('unsupported_storage','无法确认此会话的精确本地存储位置。')
 const root=resolve(home,'sessions');safeDirectory(root)
 const candidates=[]
 for(const item of readdirSync(root,{withFileTypes:true})){
  const workspace=join(root,item.name)
  if(item.isSymbolicLink())refuse('unsafe_path','会话存储含目录链接，未执行清理。')
  if(!item.isDirectory())continue
  safeDirectory(workspace)
  const candidate=join(workspace,sessionId)
  if(existsSync(candidate)){safeDirectory(candidate);candidates.push(resolve(candidate))}
 }
 if(candidates.length!==1)refuse('ambiguous_session','没有找到唯一的会话目录，未执行清理。')
 const target=resolve(dirname(snapshot.location.path));contained(root,target)
 if(dirname(dirname(target))!==root||basename(target)!==sessionId||comparable(candidates[0])!==comparable(target))refuse('unsafe_path','持久层位置与选中会话不一致。')
 safeDirectory(target)
 const version=directoryVersion(target)
 return{relative:relative(root,target),path:target,...version}
}
export function createDeletionService({home,api}){
 const deletedFile=join(home,'somnus-deleted-sessions.json');
 const queueFile=join(home,'somnus-session-delete-queue.json');const cancelled=new Set();let chain=Promise.resolve()
 const serial=task=>{const result=chain.then(task);chain=result.catch(()=>{});return result}
 const load=()=>{if(!existsSync(queueFile))return{};if(lstatSync(queueFile).isSymbolicLink())refuse('unsafe_queue','删除队列存储异常。');const parsed=JSON.parse(readFileSync(queueFile,'utf8'));if(parsed?.schema!==1||!parsed.items||Array.isArray(parsed.items))refuse('unsafe_queue','删除队列格式异常。');return parsed.items}
 const atomic=(file,value)=>{if(existsSync(file)&&lstatSync(file).isSymbolicLink())refuse('unsafe_queue','删除状态存储异常。');const temp=file+'.pending-'+randomUUID();try{writeFileSync(temp,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});renameSync(temp,file)}finally{if(existsSync(temp))rmSync(temp,{force:true})}}
 const save=items=>atomic(queueFile,{schema:1,items})
 const authorize=async(id,legacy)=>{const gate=await api.readGate();if(gate?.authenticated!==true||typeof gate.account_scope!=='string')refuse('login_required','请先验证当前账号。',401);const owner=await api.ownerFor(id);if(owner&&owner!==gate.account_scope)refuse('other_account','此会话已归属其他账号，不能删除。',403);if(!owner&&!legacy)refuse('legacy_confirmation_required','此旧会话尚无账号归属，请明确确认仅删除此会话。',403);return gate}
 const loadDeleted=()=>{if(!existsSync(deletedFile))return{};if(lstatSync(deletedFile).isSymbolicLink())refuse('unsafe_deleted','删除状态存储异常。');const value=JSON.parse(readFileSync(deletedFile,'utf8'));if(value?.schema!==1||!value.items||Array.isArray(value.items))refuse('unsafe_deleted','删除状态格式异常。');return value.items}
 const isDeleted=id=>typeof id==='string'&&Object.hasOwn(loadDeleted(),id)
 const markDeleted=(id,record)=>{const items=loadDeleted();items[id]=record;atomic(deletedFile,{schema:1,items})}
 const startupIds=new Map(Object.entries(load()).map(([id,item])=>[id,JSON.stringify(item)]))
 return{
  isDeleted,
  hasStartupPending:()=>startupIds.size>0,
  cancel(sessionId){
   if(isDeleted(sessionId))refuse('session_deleted','此会话已删除，不能恢复。')
   cancelled.add(sessionId);startupIds.delete(sessionId)
   // The awaited Workspace unarchive event may be running inside request's
   // rollback. Mark synchronously; never wait on our own serialized request.
   void serial(async()=>{const items=load();if(items[sessionId]){delete items[sessionId];save(items)}}).catch(()=>{})
  },
  request(input){return serial(async()=>{
   const id=input?.sessionId
   if(!validSessionId(id))refuse('invalid_session_id','会话标识无效。',400)
   if(input.confirmed!==true)refuse('confirmation_required','请先确认删除选中的会话。',400)
   const gate=await authorize(id,input.allowLegacy===true)
   if(isDeleted(id))return{deleted:true,cleanupPending:true,message:'会话已删除。'}
   // Resolve before any lifecycle mutation; no alias guessing or cross-workspace deletion.
   const initial=await api.stat(id);exactTarget(home,id,initial)
   cancelled.delete(id)
   startupIds.delete(id) // New requests are never purged during this same Host lifetime.
   const wasArchived=api.isArchived(id)
   await api.archive(id)
   try {
   await api.stop(id) // Already-archived sessions still need an explicit stop/drain.
   await api.waitIdle(id)
   if((await api.activity(id)).length)refuse('still_active','会话仍有活动，已归档但尚未安排清理，请稍后重试。')
   await api.flush(id)
   const current=await authorize(id,input.allowLegacy===true)
   if(current.instance_id!==gate.instance_id||current.generation!==gate.generation)refuse('account_changed','账号状态已变化，未安排删除。')
   if(cancelled.has(id)||!api.isArchived(id))refuse('restored','会话已恢复，删除已取消。')
   const descriptor=exactTarget(home,id,await api.stat(id))
   const items=load();const record={sessionId:id,scope:gate.account_scope,relative:descriptor.relative,hash:descriptor.hash,confirmedLegacy:input.allowLegacy===true,requestedAt:Date.now(),nonce:randomUUID()};items[id]=record;save(items)
   markDeleted(id,record)
   try{api.onDeleted?.(id)}catch{} // Publication cannot undo an already-durable deletion.
   return{deleted:true,cleanupPending:true,message:'会话已删除。'}
   } catch(error) {
    if(!wasArchived&&!isDeleted(id)) {
     try { await api.restore(id) }
     catch { refuse('delete_failed_archived','会话已归档，但删除未完成；本地记录已保留，请在归档列表恢复后重试。') }
    }
    throw error
   }
  })},
  purge({startupOnly=false}={}){return serial(async()=>{
   const items=load();let changed=false;const result={deleted:0,skipped:0,cancelled:0}
   for(const [id,item]of Object.entries(items)){
    if(startupOnly&&(!startupIds.has(id)||startupIds.get(id)!==JSON.stringify(item))){startupIds.delete(id);continue}
    let handle
    try{
     if(!validSessionId(id)||item?.sessionId!==id)refuse('unsafe_queue','删除队列条目异常。')
     if(!isDeleted(id)){delete items[id];startupIds.delete(id);changed=true;result.cancelled++;continue}
     if(cancelled.has(id)||!api.isArchived(id)){delete items[id];startupIds.delete(id);changed=true;result.cancelled++;continue}
     const gate=await authorize(id,item.confirmedLegacy===true)
     if(gate.account_scope!==item.scope||api.isLoaded(id)){result.skipped++;continue}
     const before=exactTarget(home,id,await api.stat(id))
     if(before.relative!==item.relative||before.hash!==item.hash){delete items[id];startupIds.delete(id);changed=true;result.cancelled++;continue}
     // The official JSONL write-open provides in-process and cross-process exclusion.
     // It is never opened while an Agent/session owns this identity.
     handle=await api.openWrite(id)
     await handle.flush()
     const after=exactTarget(home,id,await api.stat(id))
     const current=await api.readGate()
     if(cancelled.has(id)||!api.isArchived(id)||api.isLoaded(id)||current?.authenticated!==true||current.account_scope!==item.scope||current.instance_id!==gate.instance_id||current.generation!==gate.generation||after.relative!==item.relative||after.hash!==item.hash){result.skipped++;continue}
     // All checks above use absolute paths and reject every link. No await between
     // this final check and deleting this ONE directory under the held write lease.
     rmSync(after.path,{recursive:true,force:false})
     delete items[id];startupIds.delete(id);changed=true;result.deleted++
    }catch{result.skipped++}finally{await handle?.close()}
   }
   if(changed)save(items)
   return result
  })},
 }
}

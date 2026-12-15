/** Product adapters over documented query/controller methods; lifecycle ownership stays with DSH. */
const MARK=Symbol.for('somnus.session-delete.public-adapter')
export class DeletedSession extends Error {constructor(){super('此会话已删除。');this.code='session/not-found'}}
const idOf=value=>value?.header?.id??value?.sessionId??value?.id
function requestIds(value,depth=0){if(depth>5||!value||typeof value!=='object')return[];const ids=[];for(const[key,item]of Object.entries(value)){if(['sessionId','childSessionId','parentSessionId','sourceSessionId'].includes(key)&&typeof item==='string')ids.push(item);else if(['address','target','source','anchor'].includes(key))ids.push(...requestIds(item,depth+1))}return ids}
function helpers(state){
 const hidden=id=>[...state.policies.values()].some(predicate=>predicate(id))
 const check=ids=>{if(ids.some(hidden))throw new DeletedSession()}
 const filter=value=>{
  if(value?.type==='projection'&&hidden(value.sessionId))return undefined
  if(value?.type==='baseline'&&value.value?.projections)return{...value,value:{...value.value,projections:Object.fromEntries(Object.entries(value.value.projections).filter(([id])=>!hidden(id)))}}
  if(Array.isArray(value))return value.filter(item=>!hidden(idOf(item)))
  if(value&&typeof value==='object'&&Array.isArray(value.items))return{...value,items:value.items.filter(item=>!hidden(idOf(item)))}
  return value
 }
 const workspace=value=>{if(Array.isArray(value))return value.map(workspace);if(!value||typeof value!=='object')return value;const copy={...value};for(const[key,item]of Object.entries(copy)){if(['sessionIds','archivedSessionIds','pinnedSessionIds'].includes(key)&&Array.isArray(item))copy[key]=item.filter(id=>!hidden(id));else if(['value','items','workspace'].includes(key))copy[key]=workspace(item)}return copy}
 const stream=(original,receiver,args,ids,project)=>{
  check(ids)
  const abort=new AbortController(),signal=args.find(value=>value&&typeof value.aborted==='boolean'&&typeof value.addEventListener==='function')
  const adapted=signal?args.map(value=>value===signal?AbortSignal.any([signal,abort.signal]):value):[...args,abort.signal]
  for(const id of ids){let set=state.streams.get(id);if(!set)state.streams.set(id,set=new Set());set.add(abort)}
  return{async *[Symbol.asyncIterator](){let iterator;try{
   check(ids);iterator=original.apply(receiver,adapted)[Symbol.asyncIterator]()
   for(;;){check(ids);let stop;const cancelled=new Promise((_,reject)=>{stop=()=>reject(new DeletedSession());if(abort.signal.aborted)stop();else abort.signal.addEventListener('abort',stop,{once:true})});let next;try{next=await Promise.race([iterator.next(),cancelled])}finally{abort.signal.removeEventListener('abort',stop)}check(ids);if(next.done)return;const projected=project(next.value);if(projected!==undefined)yield projected}
  }finally{const wasAborted=abort.signal.aborted;abort.abort();for(const id of ids){state.streams.get(id)?.delete(abort);if(state.streams.get(id)?.size===0)state.streams.delete(id)}if(wasAborted)void Promise.resolve(iterator?.return?.()).catch(()=>{});else await iterator?.return?.()}}}
 }
 return{hidden,check,filter,workspace,stream}
}
export function createVisibility(isDeleted){
 const owned=new Map()
 const install=(service,methods,mode)=>{
  if(!service)return()=>{}
  let state=service[MARK]
  if(!state){state={policies:new Map(),streams:new Map(),methods:new Map()};Object.defineProperty(service,MARK,{value:state,configurable:true})}
  const token=Symbol();state.policies.set(token,isDeleted);let tokens=owned.get(state);if(!tokens)owned.set(state,tokens=new Set());tokens.add(token)
  const {hidden,check,filter,workspace,stream}=helpers(state)
  for(const name of methods){
   if(state.methods.has(name))continue
   const original=service[name];if(typeof original!=='function')continue
   const descriptor=Object.getOwnPropertyDescriptor(service,name),streaming=['follow','observeEvent','observeProjections','observeState','control'].includes(name)
   const wrapper=function(...args){
    let ids=typeof args[0]==='string'?[args[0]]:requestIds(args[0])
    if(name==='getListMetadata')ids=[args[0]?.id]
    if(name==='readTitleSnapshots'){args=[args[0].filter(id=>!hidden(id)),...args.slice(1)];ids=[]}
    const project=mode==='workspace'?workspace:filter
    if(streaming)return stream(original,this,args,ids,project)
    check(ids);const result=original.apply(this,args)
    if(result&&typeof result.then==='function')return result.then(value=>{check(ids);return project(value)})
    check(ids);return project(result)
   }
   Object.defineProperty(service,name,{value:wrapper,writable:true,configurable:true})
   state.methods.set(name,{descriptor,wrapper})
  }
  let active=true
  return()=>{
   if(!active)return;active=false
   state.policies.delete(token);tokens.delete(token);if(!tokens.size)owned.delete(state)
   if(state.policies.size)return
   for(const set of state.streams.values())for(const abort of set)abort.abort()
   for(const[name,{descriptor,wrapper}]of state.methods){if(Object.getOwnPropertyDescriptor(service,name)?.value!==wrapper)continue;if(descriptor)Object.defineProperty(service,name,descriptor);else delete service[name]}
   if(service[MARK]===state)delete service[MARK]
  }
 }
 return{
  deleted(id){for(const state of owned.keys())for(const abort of state.streams.get(id)??[])abort.abort()},
  query:service=>install(service,['getListMetadata','observeSession','listSessions','filterSessions','searchSessions','searchEvents','readSession','readTitle','readTitleSnapshot','readTitleSnapshots','listEvents','filterEvents','readSurface','traceSession','traceEvent','readEvent'],'query'),
  controller:service=>install(service,['resolveAgent','list','search','create','selectModel','rename','fork','prompt','attachment','updateQueue','cancel','page','events','observeEvent','observeProjections','state','observeState','wait','follow','projections','control'],'controller'),
  workspaces:service=>install(service,['follow'],'workspace'),
 }
}

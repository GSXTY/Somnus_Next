/** Commit acknowledgement and UI synchronization have independent retry lifetimes. */
export async function deleteSelectedSession({sessionId,fetch,workspaces,signal,isCurrent=()=>true,onCommitted=()=>{}}){
 const response=await fetch('/somnus/sessions/delete',{method:'POST',signal,headers:{'content-type':'application/json'},body:JSON.stringify({sessionId,confirmed:true,allowLegacy:true})})
 const body=await response.json().catch(()=>({}))
 if(!response.ok||body.deleted!==true)throw new Error(body.message||'会话未能删除，请重试。')
 const retrySync=async(context={isCurrent,signal})=>{
  if(!context.isCurrent()||context.signal?.aborted)throw new DOMException('操作已停止','AbortError')
  let onAbort
  try{await Promise.race([workspaces.archiveSession(sessionId,{stopActivity:true}),new Promise((_,reject)=>{onAbort=()=>reject(new DOMException('列表同步已停止，删除结果已保存','AbortError'));if(context.signal?.aborted)onAbort();else context.signal?.addEventListener('abort',onAbort,{once:true})})])}
  finally{if(onAbort)context.signal?.removeEventListener('abort',onAbort)}
  if(!context.isCurrent())throw new DOMException('操作已停止','AbortError')
 }
 const committed={...body,retrySync}
 onCommitted(committed)
 try{await retrySync();return body}catch(error){return {...committed,syncError:error}}
}

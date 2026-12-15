/** Archive/drain immediately; purge only confirmed, unchanged cold storage under an official writer lease. */
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createDeletionService,DeleteRefusal} from './core.mjs'
import {createVisibility,DeletedSession} from './visibility.mjs'
export const inject=['webServer','sessions','agents','sessionPersistence','workspaceRegistry']
const DELETE_PATH='/somnus/sessions/delete'
const wait=async promise=>{let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new DeleteRefusal('still_active','会话仍在停止，未安排清理，请稍后重试。')),10000)})])}finally{clearTimeout(timer)}}
export function createHostApi(ctx,home){return{
 async readGate(){try{const ready=JSON.parse(readFileSync(join(home,'somnus-backend.json'),'utf8'));const token=readFileSync(join(home,'somnus-native-token'),'utf8').trim();if(!Number.isInteger(ready.port)||ready.port<1||ready.port>65535)return;const response=await fetch(`http://127.0.0.1:${ready.port}/api/desktop-login/status`,{headers:{'x-data-agent-native':token},signal:AbortSignal.timeout(5000)});if(response.ok)return response.json()}catch{}},
 ownerFor(id){try{const owners=JSON.parse(readFileSync(join(home,'somnus-session-owners.json'),'utf8'));return owners[id]}catch(error){if(error.code==='ENOENT')return undefined;throw error}},
 archive:id=>ctx.workspaceRegistry.archiveSession(id,{stopActivity:true}),
 restore:id=>ctx.workspaceRegistry.unarchiveSession(id),
 stop:id=>ctx.parallel('workspace/session-stop',{sessionId:id}),
 async waitIdle(id){const agent=ctx.agents.get(id);if(agent)await wait(agent.whenIdle())},
 activity:id=>ctx.waterfall('workspace/session-activity',{sessionId:id},()=>Promise.resolve([])),
 async flush(id){const session=ctx.sessions.get(id);if(session)await ctx.sessions.flush(session)},
 isLoaded:id=>ctx.sessions.get(id)!==undefined||ctx.agents.get(id)!==undefined,
 isArchived:id=>ctx.workspaceRegistry.archivedSessionIds.includes(id),
 stat:id=>ctx.sessionPersistence.stat(id),
 openWrite:id=>ctx.sessionPersistence.open(id,'write'),
}}
function trustedWrite(request){const origin=request.headers.origin;if(request.headers['sec-fetch-site']==='cross-site')return false;if(!origin)return true;try{return new URL(origin).origin===`${request.socket.encrypted?'https':'http'}://${request.headers.host}`}catch{return false}}
export function apply(ctx){
 const home=process.env.DSH_HOME;if(!home)return
 const api=createHostApi(ctx,home)
 const service=createDeletionService({home,api})
 const visibility=createVisibility(id=>service.isDeleted(id))
 api.onDeleted=id=>{visibility.deleted(id);ctx.emit('api-session/removed',id)}
 ctx.inject(['sessionQuery'],scope=>{scope.effect(()=>visibility.query(scope.sessionQuery),'Somnus deleted-session query view')})
 ctx.inject(['sessionController'],scope=>{scope.effect(()=>visibility.controller(scope.sessionController),'Somnus deleted-session controller view')})
 ctx.inject(['workspaceController'],scope=>{scope.effect(()=>visibility.workspaces(scope.workspaceController),'Somnus deleted-session workspace view')})
 ctx.on('session/created',session=>{if(service.isDeleted(session.id))throw new DeletedSession()})
 ctx.on('agent/pre-step',(payload,next)=>service.isDeleted(payload.agent.id)?Promise.resolve({kind:'reject'}):next())
 // This official awaited event fires before archive state is removed. A durable
 // logical deletion refuses restore, including after physical collection.
 ctx.on('workspace/session-unarchiving',({sessionId})=>service.cancel(sessionId))
 ctx.effect(()=>{
  if(!service.hasStartupPending())return
  let pending=false
  const retry=async()=>{if(pending||!service.hasStartupPending())return;pending=true;try{await service.purge({startupOnly:true})}catch{ctx.logger.warn('Somnus pending session cleanup deferred; stored history was retained')}finally{pending=false}}
  void retry();const timer=setInterval(()=>void retry(),5000);timer.unref()
  return()=>clearInterval(timer)
 },'Somnus confirmed cold-session cleanup')
 ctx.effect(()=>ctx.webServer.register({kind:'exact',path:DELETE_PATH,auth:'required',async handler(request,response){
  const reply=(status,body)=>{if(response.writableEnded)return;response.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});response.end(JSON.stringify(body))}
  if(request.method!=='POST')return reply(405,{error:'method_not_allowed'})
  if(!trustedWrite(request))return reply(403,{error:'cross_site_refused',message:'拒绝跨站删除请求。'})
  try{const chunks=[];let size=0;for await(const chunk of request){size+=chunk.length;if(size>4096)throw new DeleteRefusal('request_too_large','请求过大。',413);chunks.push(chunk)}let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{throw new DeleteRefusal('invalid_body','请求格式无效。',400)}reply(200,await service.request(body))}
  catch(error){reply(error instanceof DeleteRefusal?error.status:500,{error:error instanceof DeleteRefusal?error.code:'delete_failed',message:error instanceof DeleteRefusal?error.message:'未能安排会话清理；本地记录已保留，请重试。'})}
 }}),'Somnus session delete route')
}

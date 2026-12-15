import test from'node:test'
import assert from'node:assert/strict'
import{createRequire}from'node:module'
import{pathToFileURL}from'node:url'
import{createServer}from'node:http'
import{once}from'node:events'
import{mkdtempSync,writeFileSync,rmSync}from'node:fs'
import{tmpdir}from'node:os'
import{join}from'node:path'
import{installLiveRuntime}from'./runtime-host.mjs'
import{createLiveRuntime,accountKey}from'./runtime-tools.mjs'
import*as Detection from'../somnus-detection/index.js'
const require=createRequire(new URL('../../../dsh-desktop-next/package.json',import.meta.url))
const load=name=>import(pathToFileURL(require.resolve(name)).href)
const {Loader}=await load('@deepseek-ai/cordis-plugin-loader')
const {Context}=await load('@deepseek-ai/cordis'),{ToolsService}=await load('@deepseek-ai/dsh-tools'),McpClient=await load('@deepseek-ai/dsh-mcp-client')
const bounded=async(promise,ms=5000)=>{let timer;try{return await Promise.race([promise,new Promise((_,reject)=>timer=setTimeout(()=>reject(new Error('Fixture timeout')),ms))])}finally{clearTimeout(timer)}}
async function fixture(run,{failSetup=false,onClosed=()=>{}}={}){
 let root,runtime,server,second
 const requests=[],mounts=[],statuses=new Map();let refuse=false,refuseStartup=false
 const handler=async(request,response)=>{
  if(request.method==='DELETE'){response.writeHead(200);response.end();return}
  if(request.method!=='POST'){response.writeHead(405);response.end();return}
  let data='';for await(const chunk of request)data+=chunk
  const rpc=JSON.parse(data);requests.push({url:request.url,method:rpc.method,auth:request.headers.authorization})
  if(rpc.id===undefined){response.writeHead(202);response.end();return}
  if(request.url.includes('/database')&&((refuse&&rpc.method==='tools/call')||(refuseStartup&&rpc.method==='initialize'))){response.writeHead(404);response.end();return}
  let result={}
  if(rpc.method==='initialize')result={protocolVersion:rpc.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}
  if(rpc.method==='tools/list')result={tools:(request.url.includes('/detection/')?['start_detection','get_detection_status','get_detection_result','get_event_evidence']:['fixture_query']).map(name=>({name,description:'fixture',inputSchema:{type:'object',properties:{}}}))}
  if(rpc.method==='tools/call')result={content:[{type:'text',text:'fixture success'}]}
  response.writeHead(200,{'content-type':'application/json','mcp-session-id':'fixture-session'});response.end(JSON.stringify({jsonrpc:'2.0',id:rpc.id,result}))
 }
 try{
  server=createServer((request,response)=>void handler(request,response).catch(()=>{response.writeHead(500);response.end()}))
  server.listen(0,'127.0.0.1');await bounded(once(server,'listening'))
  root=new Context()
  const loader=new Loader(root,{baseUrl:new URL('../../../dsh-desktop-next/package.json',import.meta.url).href});let owner
  loader.builtins.product={apply(ctx){owner=ctx}}
  root.reflect.provide('systemPrompt',{tools:()=>()=>{},context:()=>()=>{},section:()=>()=>{},getSectionOrder:()=>100})
  root.reflect.provide('attachments',{})
  const existingManager={marker:'independent-manager'};root.reflect.provide('mcpClientHost',existingManager)
  await bounded(root.plugin({apply(ctx){if(failSetup)throw new Error('setup fixture failed');new ToolsService(ctx)}}).await())
  await bounded(loader.create({id:'somnus-product',name:'cordis:product',config:{}}))
  const host=new McpClient.McpClientHost(owner.isolate('mcpClientHost'))
  assert.equal(root.mcpClientHost,existingManager)
  const g={authenticated:true,instance_id:'a'.repeat(32),generation:1,account_scope:'b'.repeat(64)}
  let gate=g
  let contract={schema:1,accountKey:accountKey(g),origin:`http://127.0.0.1:${server.address().port}`,lease:{id:'c'.repeat(32),data_servers:[{id:'database',token:'d'.repeat(64)},{id:'text-to-sql',token:'e'.repeat(64)}],detection:{version:1,token:'f'.repeat(64)}}}
  runtime=createLiveRuntime({readGate:async()=>gate,readContract:async()=>contract,handshakeTimeoutMs:3000,closeTimeoutMs:1500,
   mountMcp:(row,c)=>{
    mounts.push(row.id)
    const instance=host.mount(host.validate({transport:'streamable-http',serverName:row.id,url:`${c.origin}/${c.lease.id}/mcp/${row.id}`,headers:{Authorization:`Bearer ${row.token}`},startupTimeoutMs:1500,toolCallTimeoutMs:1000,closeTimeoutMs:500,failOnStartupError:true,reconnect:{enabled:false}},['fixture',row.id]))
    void instance.ready.then(status=>statuses.set(row.id,status)).catch(()=>{})
    return instance
   },
   mountDetection:c=>{mounts.push('detection');const fiber=owner.plugin(Detection,{endpoint:c.origin+'/detection',token:c.lease.detection.token});return{ready:fiber.await(),dispose:()=>fiber.dispose()}}
  })
  await run({root,owner,loader,runtime,requests,mounts,statuses,get contract(){return contract},setGate(value){gate=value},refuse(value){refuse=value},refuseStartup(value){refuseStartup=value},async rotate(){
   second=createServer((request,response)=>void handler(request,response).catch(()=>{response.writeHead(500);response.end()}));second.listen(0,'127.0.0.1');await bounded(once(second,'listening'))
   contract={...contract,origin:`http://127.0.0.1:${second.address().port}`,lease:{id:'1'.repeat(32),data_servers:[{id:'database',token:'2'.repeat(64)},{id:'text-to-sql',token:'3'.repeat(64)}],detection:{version:1,token:'4'.repeat(64)}}}
  }})
 }finally{
  try{await bounded(runtime?.dispose()??Promise.resolve())}finally{
   try{await bounded(root?.fiber.dispose()??Promise.resolve())}finally{
    for(const owned of [server,second])if(owned){owned.closeAllConnections();if(owned.listening)await bounded(new Promise(resolve=>owned.close(resolve)))}
    onClosed()
   }
  }
 }
}
const tool=(root,id)=>root.tools.registrations.getAll(undefined).find(entry=>entry.name===`mcp__${id}__fixture_query`)
const until=async(predicate)=>{const limit=Date.now()+3000;while(!predicate()){if(Date.now()>limit)throw Error('Status did not settle');await new Promise(resolve=>setTimeout(resolve,10))}}
test('actual Cordis managed MCP/detection instances attach and retire without Host restart, service collision or persisted secrets',async()=>fixture(async f=>{
 await f.runtime.tick();assert.equal(f.runtime.snapshot().phase,'ready')
 assert.ok(tool(f.root,'database'));assert.ok(f.root.tools.registrations.getAll(undefined).some(t=>t.name==='mcp__respiratory_detection__start_detection'))
 assert.equal([...f.loader.entries()].length,1)
 const exposed=JSON.stringify([...f.loader.entries()].map(entry=>entry.options));assert.equal(exposed.includes(f.contract.lease.data_servers[0].token),false);assert.equal(exposed.includes('Authorization'),false)
 f.setGate({authenticated:false});await f.runtime.tick();assert.equal(f.runtime.snapshot().phase,'signed-out');assert.equal(f.root.tools.registrations.getAll(undefined).length,0)
}))
test('actual SDK mid-connection session loss retires only the failed server and explicit retry restores it without replaying calls',async()=>fixture(async f=>{
 await f.runtime.tick();const sibling=tool(f.root,'text-to-sql');const database=tool(f.root,'database');f.refuse(true)
 await assert.rejects(bounded(database.execute({},{signal:AbortSignal.timeout(1500)}),2000))
 await until(()=>f.runtime.snapshot().phase==='degraded'&&!tool(f.root,'database'))
 assert.deepEqual(f.runtime.snapshot().unavailable,['database']);assert.equal(tool(f.root,'text-to-sql'),sibling)
 assert.equal(f.requests.filter(request=>request.method==='tools/call').length,1)
 await f.runtime.tick();assert.equal(f.mounts.filter(id=>id==='database').length,1)
 f.refuse(false);await f.runtime.retry();assert.equal(f.runtime.snapshot().phase,'ready');assert.equal(tool(f.root,'text-to-sql'),sibling);assert.equal(f.mounts.filter(id=>id==='database').length,2)
 assert.equal(f.requests.filter(request=>request.method==='tools/call').length,1)
}))
test('same verified identity replaces lease id, tokens and origin once after confirmed closure of the old SDK generation',async()=>fixture(async f=>{
 await f.runtime.tick();const old=tool(f.root,'database');await f.rotate();const before=f.requests.length
 await f.runtime.tick();assert.equal(f.runtime.snapshot().phase,'ready');assert.notEqual(tool(f.root,'database'),old)
 const all=f.requests.slice(before).filter(request=>request.method==='initialize');const fresh=all.filter(request=>!request.url.includes('/detection/'));const detection=all.filter(request=>request.url.includes('/detection/'));assert.equal(detection.length,1);assert.equal(detection[0].auth,'Bearer '+'4'.repeat(64));assert.equal(fresh.length,2);assert.ok(fresh.every(request=>request.url.startsWith('/'+'1'.repeat(32)+'/')));assert.deepEqual(new Set(fresh.map(request=>request.auth)),new Set(['Bearer '+'2'.repeat(64),'Bearer '+'3'.repeat(64)]))
 await f.runtime.tick();assert.equal(f.mounts.length,6)
}))
test('fixture setup failure after listening still closes owned server and Cordis resources',async()=>{let closed=false;await assert.rejects(fixture(async()=>{}, {failSetup:true,onClosed:()=>closed=true}));assert.equal(closed,true)})

test('ordinary first MCP negotiation failure closes cleanly and manual retry restores only that server',async()=>fixture(async f=>{
 f.refuseStartup(true);await f.runtime.tick();assert.equal(f.runtime.snapshot().phase,'degraded');assert.deepEqual(f.runtime.snapshot().unavailable,['database']);const sibling=tool(f.root,'text-to-sql')
 f.refuseStartup(false);await f.runtime.retry();assert.equal(f.runtime.snapshot().phase,'ready');assert.equal(tool(f.root,'text-to-sql'),sibling)
}))
test('production lazy detection import failure preserves data tools and explicit retry discovers the module without remounting siblings',async()=>{
 const home=mkdtempSync(join(tmpdir(),'somnus-runtime-module-'))
 try{await fixture(async f=>{
  writeFileSync(join(home,'somnus-runtime-tools.json'),JSON.stringify(f.contract))
  let missing=true;const routes=[];const original=f.loader.import
  f.loader.import=async specifier=>{if(specifier==='@local/somnus-detection'){if(missing)throw Error('fixture missing');return Detection}if(specifier==='@deepseek-ai/dsh-mcp-client')return McpClient;throw Error('unexpected module')}
  f.root.reflect.provide('webServer',{register(route){routes.push(route);return()=>{}}})
  try{
   const installed=installLiveRuntime(f.owner,{home,readGate:async()=>({authenticated:true,instance_id:'a'.repeat(32),generation:1,account_scope:'b'.repeat(64)})})
   await until(()=>installed.snapshot().phase==='degraded');assert.deepEqual(installed.snapshot().unavailable,['respiratory-detection']);const sibling=tool(f.root,'database');assert.ok(sibling)
   missing=false;const retry=routes.find(route=>route.path==='/somnus/runtime/retry');retry.handler({method:'POST',headers:{origin:'dsh-app://app'},socket:{}},{writeHead(){},end(){}})
   await until(()=>installed.snapshot().phase==='ready');assert.equal(tool(f.root,'database'),sibling);assert.equal(f.requests.filter(request=>request.method==='initialize'&&!request.url.includes('/detection/')).length,2)
  }finally{f.loader.import=original}
 })}finally{rmSync(home,{recursive:true,force:true})}
})

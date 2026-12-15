import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { apply } from './index.js'

test('authenticated proxy writes pass actual DesktopAccess and reject foreign browser origins', async () => {
 const directory=mkdtempSync(join(tmpdir(),'somnus-proxy-test-'))
 const token='a'.repeat(64); const backendRoot=resolve('company/backend')
 const program=`import sys,os,socket,json\nsys.path.insert(0,${JSON.stringify(backendRoot)})\nfrom fastapi import FastAPI,Request\nfrom fastapi.responses import JSONResponse\nfrom ai_assistant.project_access import DesktopAccess\nimport uvicorn\naccess=DesktopAccess()\napp=FastAPI()\napp.state.session_mode='shared'\n@app.get('/api/desktop-login/status')\nasync def status(): return {'authenticated':False}\n@app.get('/api/health')\nasync def health(): return {'ok':True}\n@app.post('/api/assistant/documents/import')\nasync def check(request:Request):\n allowed=access.allowed(request)\n return JSONResponse({'allowed':allowed,'body':await request.json()},status_code=200 if allowed else 403)\nsock=socket.socket();sock.bind(('127.0.0.1',0));sock.listen(100)\nopen(os.environ['TEST_READY'],'w').write(json.dumps({'port':sock.getsockname()[1]}))\nuvicorn.Server(uvicorn.Config(app,log_level='error')).run(sockets=[sock])\n`
 const readyFile=join(directory,'somnus-backend.json'); writeFileSync(join(directory,'somnus-native-token'),token)
 const child=spawn(process.env.SOMNUS_TEST_PYTHON??process.env.RESPIRATORY_VIEWER_PYTHON??'python',['-B','-c',program],{env:{...process.env,RESPIRATORY_VIEWER_PROJECT_TOKEN:token,TEST_READY:readyFile,PYTHONDONTWRITEBYTECODE:'1'},stdio:['ignore','pipe','pipe'],windowsHide:true})
 let childError='';child.stderr.on('data',bytes=>{childError+=bytes.toString()})
 const previousHome=process.env.DSH_HOME;process.env.DSH_HOME=directory
 const cleanups=[];const routes=[];let cancelled=0
 const ctx={inject(){},agents:{list:()=>[{cancel(){cancelled++}}]},on(){},effect(setup){const cleanup=setup();if(typeof cleanup==='function')cleanups.push(cleanup)},webServer:{register(route){routes.push(route);return ()=>{}}}}
 let proxy
 try {
  let origin
  for(let attempt=0;attempt<100;attempt++){
   try{const ready=JSON.parse((await import('node:fs/promises')).readFile ? await (await import('node:fs/promises')).readFile(readyFile,'utf8') : '');origin=`http://127.0.0.1:${ready.port}`;if((await fetch(origin+'/api/health')).ok)break}catch{}
   if(child.exitCode!==null)throw new Error(childError)
   await new Promise(resolve=>setTimeout(resolve,50))
  }
  assert.ok(origin,'backend announced port')
  apply(ctx);assert.ok(routes.every(route=>route.auth==='required'))
  const route=routes.find(route=>route.path==='/api/assistant')
  proxy=createServer((request,response)=>route.handler(request,response));proxy.listen(0,'127.0.0.1');await once(proxy,'listening')
  const base=`http://127.0.0.1:${proxy.address().port}`
  const response=await fetch(base+'/api/assistant/documents/import',{method:'POST',headers:{'content-type':'application/json',origin:base,'sec-fetch-site':'same-origin'},body:JSON.stringify({files:[]})})
  assert.equal(response.status,200,await response.clone().text());assert.deepEqual(await response.json(),{allowed:true,body:{files:[]}})
  const refused=await fetch(base+'/api/assistant/documents/import',{method:'POST',headers:{origin:'https://untrusted.example','content-type':'application/json'},body:'{}'})
  assert.equal(refused.status,403)
 } finally {
  try {
   const results=await Promise.allSettled([
    ...cleanups.reverse().map(cleanup=>Promise.resolve().then(cleanup)),
    (async()=>{proxy?.closeAllConnections();if(proxy?.listening)await new Promise(resolve=>proxy.close(resolve))})(),
    stopFixtureChild(child),
   ])
   const failures=results.filter(result=>result.status==='rejected');if(failures.length)throw new AggregateError(failures.map(result=>result.reason),'Fixture cleanup failed')
  }finally{
   if(previousHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=previousHome
   rmSync(directory,{recursive:true,force:true})
  }
 }
})

async function stopFixtureChild(child){
 if(child.exitCode!==null||child.signalCode!==null)return
 const exited=once(child,'exit');let timer
 try{child.kill();await Promise.race([exited,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('Fixture child did not exit')),2000))])}finally{clearTimeout(timer)}
}
test('cleanup of an already exited fixture child does not wait for a second exit event',async()=>{
 const child=spawn(process.execPath,['-e','process.exit(0)'],{windowsHide:true,stdio:'ignore'});await once(child,'exit');await stopFixtureChild(child)
})

/** Prepare the daily development build. The PowerShell entry owns the sole GUI launch. */
import { spawnSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureBackend } from './backend-build-state.mjs'
export function assertDevelopmentStopped({ home, expectedExecutable, run=spawnSync }) {
  const readyFile=join(home,'somnus-backend.json')
  const assertNoUnrecordedBackend=()=>{
    if(process.platform!=='win32')return
    const expected=resolve(expectedExecutable).replaceAll("'","''")
    const script=`$backendExpected='${expected}'; $backendCandidates=@(Get-Process -Name SomnusBackend -ErrorAction SilentlyContinue | Where-Object { -not $_.Path -or $_.Path -eq $backendExpected }); if($backendCandidates.Count){Write-Output 'running'}; exit 0`
    const result=run('powershell.exe',['-NoProfile','-Command',script],{encoding:'utf8',windowsHide:true,timeout:5000})
    if(result.error||result.status!==0)throw new Error('Cannot confirm that the previous backend exited; startup cancelled.')
    if(result.stdout.trim())throw new Error('Somnus is still running. Exit it from the tray, then rerun the same -Build command.')
  }
  let ready,modified
  try{ready=JSON.parse(readFileSync(readyFile,'utf8'));modified=statSync(readyFile).mtimeMs}catch{return assertNoUnrecordedBackend()}
  if(!Number.isSafeInteger(ready.pid)||ready.pid<=0)return assertNoUnrecordedBackend()
  if(process.platform!=='win32') { try{process.kill(ready.pid,0)}catch{return};throw new Error('Somnus is still running. Exit it from the tray, then rerun the same -Build command.') }
  // Explicit `exit 0`: powershell.exe -Command returns 1 when the last statement
  // produced no output, so a normally-exited Somnus was misread as "cannot confirm".
  const script=`$p=Get-Process -Id ${ready.pid} -ErrorAction SilentlyContinue; if($p){[pscustomobject]@{path=$p.Path;started=$p.StartTime.ToUniversalTime().ToString('o')} | ConvertTo-Json -Compress}; exit 0`
  const result=run('powershell.exe',['-NoProfile','-Command',script],{encoding:'utf8',windowsHide:true,timeout:5000})
  if(result.error||result.status!==0)throw new Error('Cannot confirm that the previous Somnus instance exited. Exit it from the tray, then retry -Build.')
  if(!result.stdout.trim())return assertNoUnrecordedBackend()
  const processInfo=JSON.parse(result.stdout)
  if(Date.parse(processInfo.started)>modified+1000)return assertNoUnrecordedBackend() // stale ready file, PID was reused
  const name=String(processInfo.path??'').toLowerCase()
  const sameBackend=name===resolve(expectedExecutable).toLowerCase() || /[\\/]python(?:w)?(?:\d+(?:\.\d+)*)?\.exe$/u.test(name)
  if(sameBackend||!name)throw new Error('Somnus is still running. Exit Somnus from the tray (closing the window may only hide it), then rerun D:\\dshdev\\dev.ps1 -Build.')
  assertNoUnrecordedBackend()
}
export function runDevelopmentBuild({projectRoot,storageRoot,home,sourceBackend=false,python=process.env.RESPIRATORY_VIEWER_PYTHON??(process.platform==='win32'?'python':'python3'),run=spawnSync,ensure=ensureBackend,checkRunning=assertDevelopmentStopped}) {
  const expectedExecutable=join(projectRoot,'company','backend','dist','SomnusBackend',process.platform==='win32'?'SomnusBackend.exe':'SomnusBackend')
  checkRunning({home,expectedExecutable,run})
  const backend=sourceBackend ? {sourceBackend:true,rebuilt:false} : ensure({projectRoot,storageRoot,python,run})
  // Preserve brand patches, plugin copies, Community Market, native builds and runtime preparation.
  const env={...process.env,SOMNUS_DEV_BUILD_ROOT:storageRoot}
  if(sourceBackend)delete env.SOMNUS_BACKEND_EXECUTABLE
  else env.SOMNUS_BACKEND_EXECUTABLE=backend.executable
  const command=process.platform==='win32'?(process.env.ComSpec??'cmd.exe'):'corepack'
  const args=process.platform==='win32'?['/d','/s','/c','corepack yarn fast:prepare:next']:['yarn','fast:prepare:next']
  const result=run(command,args,{cwd:projectRoot,stdio:'inherit',env,windowsHide:true})
  if(result.error)throw result.error
  if(result.status!==0)throw new Error('Development build or start failed; fix the error and rerun the same -Build command')
  return backend
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const projectRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..')
  runDevelopmentBuild({projectRoot,storageRoot:resolve(process.env.SOMNUS_DEV_BUILD_ROOT??join(projectRoot,'..','build')),home:process.env.DSH_DESKTOP_NEXT_HOME??process.env.DSH_HOME??join(projectRoot,'..','myapp-home'),sourceBackend:process.argv.includes('--source-backend')})
}

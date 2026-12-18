#!/usr/bin/env node
/** Freeze the local service into an isolated stage, then safely publish only SomnusBackend. */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { publishBackend } from '../../scripts/backend-publish.mjs'
const backendDir=dirname(fileURLToPath(import.meta.url))
const projectRoot=resolve(backendDir,'..','..')
const storageRoot=resolve(process.env.SOMNUS_DEV_BUILD_ROOT??join(projectRoot,'..','build'))
const inside=relative(projectRoot,storageRoot)
if(inside===''||(!inside.startsWith('..'+sep)&&inside!=='..'))throw new Error('Backend staging must stay outside the source checkout')
const stageRoot=join(storageRoot,'backend','staging')
mkdirSync(stageRoot,{recursive:true})
const stage=mkdtempSync(join(stageRoot,'freeze-'))
const flag=process.argv.indexOf('--python')
const python=flag>=0?process.argv[flag+1]:process.env.RESPIRATORY_VIEWER_PYTHON??(process.platform==='win32'?'python':'python3')
if(!python)throw new Error('Missing Python executable')
console.log('[freeze] Building the current backend in isolated staging')
const result=spawnSync(python,['-B','-m','PyInstaller','--noconfirm','--distpath',join(stage,'backend'),'--workpath',join(stage,'work'),'electron_backend.spec'],{
 cwd:backendDir,stdio:'inherit',windowsHide:true,
 env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',PYINSTALLER_CONFIG_DIR:join(storageRoot,'backend','pyinstaller-cache')},
})
if(result.error)throw result.error
if(result.status!==0)throw new Error(`PyInstaller failed (${String(result.status)}); the existing backend has been retained`)
const produced=join(stage,'backend','SomnusBackend')
if(!existsSync(join(produced,process.platform==='win32'?'SomnusBackend.exe':'SomnusBackend')))throw new Error('PyInstaller produced no backend executable')
// Validate the newly built runtime before publication or any trustworthy build stamp.
const selfTest=spawnSync(join(produced,process.platform==='win32'?'SomnusBackend.exe':'SomnusBackend'),['--self-test-excel-feedback'],{
 encoding:'utf8',windowsHide:true,timeout:30000,
})
if(selfTest.error||selfTest.status!==0)throw new Error('Frozen Excel feedback self-test failed; previous backend retained')
let verified
try{verified=JSON.parse(selfTest.stdout.trim())}catch{throw new Error('Frozen Excel feedback self-test returned invalid output; previous backend retained')}
if(verified.excel_parser!==true||verified.batch_store!==true||verified.rows!==1)throw new Error('Frozen Excel feedback modules unavailable; previous backend retained')
console.log('[freeze] Frozen Excel parser and batch modules verified in memory')
for(let round=1;round<=3;round++) {
const concurrentTest=spawnSync(join(produced,process.platform==='win32'?'SomnusBackend.exe':'SomnusBackend'),['--self-test-excel-concurrency'],{encoding:'utf8',windowsHide:true,timeout:20000})
if(concurrentTest.error||concurrentTest.status!==0)throw new Error('Frozen concurrent Excel/status/health test failed; previous backend retained')
let concurrentResult
try{concurrentResult=JSON.parse(concurrentTest.stdout.trim())}catch{throw new Error('Frozen concurrency test returned invalid output; previous backend retained')}
if(concurrentResult.runtime_concurrency!==true||concurrentResult.excel_rows!==1||concurrentResult.health_ok!==32||concurrentResult.status_ok!==32||concurrentResult.transport!=='loopback-http')throw new Error('Frozen concurrency result invalid; previous backend retained')
console.log('[freeze] Frozen first Excel parse plus 32 HTTP status/health requests verified round='+round)
}
const published=publishBackend({backendDir,produced,storageRoot})
console.log('[freeze] Published the new SomnusBackend; previous build retained as a backup')
// stage is a newly-created directory whose absolute parent was checked above.
if(dirname(stage)!==stageRoot)throw new Error('Invalid backend staging cleanup path')
rmSync(stage,{recursive:true,force:true})

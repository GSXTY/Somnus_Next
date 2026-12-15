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
const published=publishBackend({backendDir,produced,storageRoot})
console.log('[freeze] Published the new SomnusBackend; previous build retained as a backup')
// stage is a newly-created directory whose absolute parent was checked above.
if(dirname(stage)!==stageRoot)throw new Error('Invalid backend staging cleanup path')
rmSync(stage,{recursive:true,force:true})

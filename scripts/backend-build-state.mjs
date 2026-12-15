/** Content-addressed backend freshness; stamps and staging stay outside the source checkout. */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readdirSync, mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from 'node:path'
const EXCLUDED = new Set(['dist','build','.backend-build','node_modules','.venv','venv','__pycache__','.pytest_cache','tests','test','data','.git'])
const RUNTIME = ['server','ai_assistant','agent_core','data_gateway','deep_analysis','mcp_connectors','plugins','skills']
export function checkedWithin(root, candidate) {
  const base=resolve(root), path=resolve(candidate), rel=relative(base,path)
  if (!rel || isAbsolute(rel) || rel==='..' || rel.startsWith('..'+sep) || resolve(base,rel)!==path) throw new Error('Build path is outside its managed directory')
  return path
}
function filesUnder(root, accept=()=>true) {
  const files=[]
  function walk(path) {
    const stat=lstatSync(path)
    if (stat.isSymbolicLink()) throw new Error('Build inputs must not follow directory links')
    if (stat.isDirectory()) for(const entry of readdirSync(path).sort()) { if(!EXCLUDED.has(entry))walk(join(path,entry)) }
    else if(stat.isFile()&&accept(path))files.push(path)
  }
  if(existsSync(root))walk(root)
  return files
}
function digestFiles(root, files, metadata) {
  const hash=createHash('sha256').update(JSON.stringify(metadata))
  for(const path of [...new Set(files)].sort()) {
    hash.update(relative(root,path).split(sep).join('/'));hash.update('\0');hash.update(readFileSync(path));hash.update('\0')
  }
  return hash.digest('hex')
}
export function backendFingerprint({ backendDir, pythonIdentity }) {
  const root=resolve(backendDir), inputs=[]
  for(const entry of readdirSync(root)) if(entry.endsWith('.py')||entry.endsWith('.spec')||entry==='freeze.mjs') inputs.push(join(root,entry))
  for(const dir of RUNTIME)inputs.push(...filesUnder(join(root,dir),path=>path.endsWith('.py')))
  const spec=readFileSync(join(root,'electron_backend.spec'),'utf8')
  // This spec declares its bundled resources as ROOT / 'relative/path'. Fail if a declared file is absent.
  for(const match of spec.matchAll(/ROOT\s*\/\s*['"]([^'"]+)['"]/gu)) {
    const path=checkedWithin(root,join(root,match[1]))
    if(!existsSync(path))throw new Error(`Missing backend build resource: ${match[1]}`)
    inputs.push(...filesUnder(path))
  }
  for(const file of ['backend-publish.mjs','backend-build-state.mjs'])inputs.push(join(root,'..','..','scripts',file))
  return digestFiles(root,inputs,{schema:1,pythonIdentity})
}
export function artifactFingerprint(outputDir) {
  if(!existsSync(outputDir))return undefined
  // All binary/data contents matter; the output must not inherit source exclusions.
  const files=[]
  function walk(path){const stat=lstatSync(path);if(stat.isSymbolicLink())throw new Error('Backend output must not contain links');if(stat.isDirectory())for(const name of readdirSync(path).sort())walk(join(path,name));else if(stat.isFile())files.push(path)}
  walk(outputDir)
  return digestFiles(outputDir,files,{schema:1})
}
export function pythonBuildIdentity(python, run=spawnSync) {
  const code="import sys,json,platform,importlib.metadata as m;print(json.dumps({'executable':sys.executable,'version':sys.version,'platform':platform.platform(),'packages':sorted((d.metadata.get('Name','').lower(),d.version) for d in m.distributions())},sort_keys=True))"
  const result=run(python,['-B','-c',code],{encoding:'utf8',windowsHide:true,timeout:30000,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}})
  if(result.error)throw result.error
  if(result.status!==0)throw new Error('Cannot inspect the Python build environment; no old backend will be started')
  return JSON.parse(result.stdout.trim())
}
export function ensureBackend({ projectRoot, storageRoot, python, getPythonIdentity=pythonBuildIdentity, pythonIdentity=getPythonIdentity(python), run=spawnSync, log=console.log }) {
  const backendDir=join(projectRoot,'company','backend'), outputDir=join(backendDir,'dist','SomnusBackend')
  const executable=join(outputDir,process.platform==='win32'?'SomnusBackend.exe':'SomnusBackend')
  const stampFile=join(storageRoot,'backend','current-build.json')
  const source=backendFingerprint({backendDir,pythonIdentity})
  let stamp
  try{stamp=JSON.parse(readFileSync(stampFile,'utf8'))}catch{}
  if(existsSync(executable)&&stamp?.schema===1&&stamp.source===source&&stamp.artifact===artifactFingerprint(outputDir)) {
    log('[backend] Current source and frozen backend match; reusing verified build')
    return {executable,rebuilt:false,source}
  }
  log('[backend] Source, resources or build environment changed; freezing current backend')
  const result=run(process.execPath,[join(backendDir,'freeze.mjs'),'--python',python],{
    cwd:projectRoot,stdio:'inherit',env:{...process.env,SOMNUS_DEV_BUILD_ROOT:storageRoot},windowsHide:true,
  })
  if(result.error)throw result.error
  if(result.status!==0)throw new Error('Backend freeze failed; startup cancelled (old backend was not launched)')
  if(!existsSync(executable))throw new Error('Backend freeze produced no executable; startup cancelled')
  if(backendFingerprint({backendDir,pythonIdentity:getPythonIdentity(python)})!==source)throw new Error('Backend inputs changed while freezing; rerun the same -Build command')
  const artifact=artifactFingerprint(outputDir)
  mkdirSync(dirname(stampFile),{recursive:true})
  const temporary=stampFile+'.pending'
  writeFileSync(temporary,JSON.stringify({schema:1,source,artifact,builtAt:new Date().toISOString()},null,2)+'\n',{mode:0o600})
  renameSync(temporary,stampFile)
  return {executable,rebuilt:true,source}
}

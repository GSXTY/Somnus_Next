import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { runBounded } from '../../scripts/test-somnus.mjs'
const root=dirname(dirname(fileURLToPath(import.meta.url)))
const temporary=await mkdtemp(join(tmpdir(),'somnus-native-startup-budget-'))
try {
 const script=join(temporary,'fixture.mjs')
 await build({entryPoints:[join(root,'scripts/renderer-startup-budget-fixture.mjs')],outfile:script,bundle:true,format:'esm',platform:'node',external:['electron']})
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE
 await runBounded(electron,[script,`--user-data-dir=${join(temporary,'user-data')}`],{cwd:root,env,timeoutMs:50000,label:'isolated native renderer startup budget'})
} finally { await rm(temporary,{recursive:true,force:true}) }

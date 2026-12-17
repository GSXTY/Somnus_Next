/** Explicit isolated Chromium integration check; never uses the user's profile or network. */
import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { runBounded } from '../../scripts/test-somnus.mjs'
const root=dirname(dirname(fileURLToPath(import.meta.url)))
const temporary=await mkdtemp(join(tmpdir(),'somnus-application-proxy-'))
try {
 const script=join(temporary,'fixture.mjs')
 await build({entryPoints:[join(root,'scripts/application-proxy-fixture.mjs')],outfile:script,bundle:true,format:'esm',platform:'node',external:['electron']})
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE
 await runBounded(electron,[script,`--user-data-dir=${join(temporary,'user-data')}`],{cwd:root,env,timeoutMs:20000,label:'isolated Chromium proxy'})
} finally { await rm(temporary,{recursive:true,force:true}) }

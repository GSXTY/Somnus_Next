import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runBounded, nodeGroups, projectRoot } from './test-somnus.mjs'

test('bounded runner preserves cwd/env and successful completion', async () => {
  await runBounded(process.execPath, ['-e', 'if(process.cwd()!==process.env.EXPECTED_CWD)process.exit(7)'], { cwd: projectRoot, env: { ...process.env, EXPECTED_CWD: projectRoot }, timeoutMs: 3000, stdio: 'ignore' })
})
test('bounded runner propagates failure and spawn errors', async () => {
  await assert.rejects(runBounded(process.execPath, ['-e', 'process.exit(23)'], { stdio: 'ignore' }), /23/)
  await assert.rejects(runBounded('somnus-nonexistent-test-command', [], { stdio: 'ignore' }), /ENOENT/)
})
test('leaked handle is terminated within a finite deadline instead of force-passing', async () => {
  const start = Date.now()
  await assert.rejects(runBounded(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 250, stdio: 'ignore', label: 'synthetic leak' }), /timed out/)
  assert.ok(Date.now() - start < 7000)
})
test('default gates include Somnus and source discovery covers actual backend integration files', () => {
  const scripts = JSON.parse(readFileSync(join(projectRoot, 'package.json'))).scripts
  for (const gate of ['test', 'check', 'check:next']) assert.match(scripts[gate], /yarn test:somnus/)
  const groups = nodeGroups()
  assert.ok(groups.backend.some(file => file.endsWith('runtime-cordis.integration.test.mjs')))
  assert.ok(groups.frontend.some(file => file.endsWith('monitor-lifecycle.test.mjs')))
  assert.ok(groups.deletion.some(file => file.endsWith('codex-flow.integration.test.mjs')))
  for (const files of Object.values(groups)) for (const file of files) assert.ok(!file.includes('node_modules'))
})
import { mkdtempSync, readFileSync as read, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

test('timeout cleans a descendant and an interrupted runner removes its signal listeners', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'somnus-runner-'))
  const marker = join(dir, 'pid')
  const script = `const {spawn}=require('node:child_process');const fs=require('node:fs');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(process.env.MARKER,String(c.pid));setInterval(()=>{},1000)`
  try {
    await assert.rejects(runBounded(process.execPath, ['-e', script], { env: { ...process.env, MARKER: marker }, timeoutMs: 800, stdio: 'ignore' }), /timed out/)
    assert.ok(existsSync(marker), 'descendant started')
    const pid = Number(read(marker, 'utf8'))
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.throws(() => process.kill(pid, 0), /ESRCH/)
    const fixture = `const {runBounded}=await import(${JSON.stringify(pathToFileURL(join(projectRoot,'scripts/test-somnus.mjs')).href)});const before=process.listenerCount('SIGTERM');setTimeout(()=>process.emit('SIGTERM'),300);try{await runBounded(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});process.exitCode=8}catch(e){if(!/interrupted/.test(e.message)||process.listenerCount('SIGTERM')!==before)process.exitCode=9}`
    await runBounded(process.execPath, ['--input-type=module', '-e', fixture], { timeoutMs: 6000, stdio: 'inherit' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

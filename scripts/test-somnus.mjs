import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve, dirname, join } from 'node:path'
import { readdirSync, lstatSync, existsSync } from 'node:fs'

export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
async function terminateTree(child) {
  if (!child.pid) throw new Error('no child PID; tree cleanup unavailable')
  if (process.platform !== 'win32') {
    process.kill(-child.pid, 'SIGKILL')
    return
  }
  await new Promise((done, fail) => {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    const timer = setTimeout(() => { killer.kill(); child.kill(); fail(new Error('taskkill exceeded 3s; descendant cleanup not confirmed')) }, 3000)
    killer.once('error', error => { clearTimeout(timer); child.kill(); fail(error) })
    killer.once('close', code => { clearTimeout(timer); code === 0 ? done() : fail(new Error('taskkill exit ' + code + '; descendant cleanup not confirmed')) })
  })
}
export function runBounded(command, args, { cwd = projectRoot, env = process.env, timeoutMs = 120000, label = command, stdio = 'inherit' } = {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env, stdio, windowsHide: true, detached: process.platform !== 'win32' })
    let reason = '', settled = false, fallback, cleanup
    const finish = async (error, code) => {
      if (settled) return
      settled = true; clearTimeout(timer); clearTimeout(fallback)
      process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt)
      try { if (cleanup) await cleanup } catch (failure) { error = new Error(label + ': ' + reason + '; ' + failure.message) }
      if (error) reject(error)
      else if (reason) reject(new Error(label + ' ' + reason))
      else if (code !== 0) reject(new Error(label + ' failed with exit code ' + code))
      else resolveRun()
    }
    const stop = why => {
      if (settled || cleanup) return
      reason = why
      cleanup = terminateTree(child)
      // Observe immediately; finish still reports any cleanup failure.
      cleanup.catch(() => {})
      fallback = setTimeout(() => { child.kill(); child.unref(); finish(new Error(label + ' ' + reason + '; process did not close within 5s')) }, 5000)
    }
    const interrupt = () => stop('interrupted')
    process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt)
    const timer = setTimeout(() => stop('timed out after ' + timeoutMs + 'ms'), timeoutMs)
    child.once('error', error => finish(new Error(label + ': ' + error.message)))
    child.once('close', code => finish(null, code))
  })
}

const directories = {
  backend: ['somnus-backend'],
  frontend: ['somnus-login', 'somnus-status', 'somnus-tools', 'somnus-feedback', 'somnus-account', 'somnus-documents', 'tools/sql-query', 'tools/deep-analysis'],
  detection: ['somnus-detection', 'tools/waveform-detector/src'],
  deletion: ['somnus-session-delete'],
}
function sourceTests(directory) {
  const result = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || ['node_modules', 'dist', '.git'].includes(entry.name)) continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) result.push(...sourceTests(path))
    else if (entry.name.endsWith('.test.mjs')) result.push(path)
  }
  return result.sort()
}
export function nodeGroups(root = projectRoot) {
  return Object.fromEntries(Object.entries(directories).map(([name, dirs]) => {
    const files = dirs.flatMap(dir => sourceTests(join(root, 'company/plugins-ui', dir)))
    if (!files.length) throw new Error(`No source tests found for ${name}`)
    return [name, files]
  }).concat([['startup', ['backend-build-state.test.mjs', 'dev-build.test.mjs', 'dev-prepare.test.mjs', 'test-somnus.test.mjs', 'somnus-boot-patch.test.mjs'].map(file => join(root, 'scripts', file))]]))
}
export async function main(args = process.argv.slice(2)) {
  const [major, minor, patch] = process.versions.node.split('.').map(Number)
  if (major !== 24 || minor < 22 || (minor === 22 && patch < 3)) throw new Error('Somnus checks require Node 24.22.3 or later in the Node 24 series (see AGENTS.md).')
  const groups = nodeGroups()
  const group = args.length ? (args.length === 2 && args[0] === '--group' ? args[1] : '') : 'all'
  if (!['all', 'python', ...Object.keys(groups)].includes(group)) throw new Error('Usage: node scripts/test-somnus.mjs [--group backend|frontend|detection|deletion|startup|python]')
  const python = process.env.SOMNUS_TEST_PYTHON || process.env.RESPIRATORY_VIEWER_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
  const env = { ...process.env, SOMNUS_TEST_PYTHON: python, PYTHONDONTWRITEBYTECODE: '1' }
  // An explicit executable is also used by legacy integration fixtures that invoke python by name.
  if (python.includes('/') || python.includes('\\')) env.PATH = `${dirname(resolve(python))}${process.platform === 'win32' ? ';' : ':'}${env.PATH || ''}`
  if (group === 'all' || group === 'backend' || group === 'python') {
    await runBounded(python, ['-B', '-c', 'import sys; assert sys.version_info >= (3, 10); import fastapi, uvicorn, httpx, openpyxl, defusedxml'], { env, timeoutMs: 15000, label: 'Python prerequisite check (set SOMNUS_TEST_PYTHON or RESPIRATORY_VIEWER_PYTHON; install backend requirements)' })
  }
  for (const [name, files] of Object.entries(groups)) {
    if (group !== 'all' && group !== name) continue
    for (const file of files) if (!existsSync(file) || !lstatSync(file).isFile()) throw new Error(`Missing source test: ${file}`)
    console.log(`\n[Somnus ${name}] ${files.length} source test files`)
    await runBounded(process.execPath, ['--test', '--test-timeout=30000', ...files], { env, label: `Somnus ${name}` })
  }
  if (group === 'all' || group === 'python') {
    const cwd = join(projectRoot, 'company/backend')
    for (const file of ['test_detection_contract.py', 'test_detection_account_scope.py', 'tests/test_account_revocation.py']) if (!existsSync(join(cwd, file))) throw new Error('Missing Python source test: ' + file)
    await runBounded(python, ['-B', '-m', 'unittest', 'test_detection_contract', 'test_detection_account_scope'], { cwd, env, label: 'Somnus Python detection' })
    await runBounded(python, ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_account_revocation.py'], { cwd, env, label: 'Somnus Python account revocation' })
    for (const pattern of ['test_sql_responsiveness.py', 'test_expert_responsiveness.py', 'test_detection_sessions_concurrency.py', 'test_feedback_mcp.py', 'test_feedback_async_authorization.py', 'test_feedback_excel_import.py', 'test_feedback_excel_batches.py', 'test_excel_runtime_startup.py', 'test_excel_real_gateway_flow.py', 'test_excel_batch_list.py', 'test_unified_feedback_drafts.py', 'test_feedback_query_mcp.py']) {
      if (!existsSync(join(cwd, 'tests', pattern))) throw new Error('Missing Python source test: tests/' + pattern)
      await runBounded(python, ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-p', pattern], { cwd, env, label: 'Somnus Python responsiveness: ' + pattern })
    }
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(`[Somnus checks] ${error.message}`); process.exitCode = 1 })

/**
 * Owns the product's Python backend for the lifetime of the desktop shell.
 *
 * The backend is a separate process: it answers the product API the client plugins
 * call, and it holds the account session. Two facts have to reach the Host before
 * its plugins can proxy a single request — the listening origin and the per-launch
 * native secret — but the Host is constructed synchronously, long before the
 * backend prints its port.
 *
 * This module resolves that by publishing both through files in the DSH home:
 * `somnus-backend.json` (written by the backend's `--ready-file`) and
 * `somnus-native-token` (written here). The proxy plugin reads them lazily, so no
 * start-up ordering is required and a backend restart is picked up automatically.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** File the backend writes its own pid and port into. */
export const BACKEND_READY_FILE = 'somnus-backend.json'
/** File carrying the per-launch secret the backend requires for native calls. */
export const BACKEND_TOKEN_FILE = 'somnus-native-token'

/** How long to wait before restarting a backend that exited on its own. */
const RESTART_DELAY_MS = 2000
/** Upper bound on automatic restarts, so a crash loop cannot spin forever. */
const MAX_RESTARTS = 3

export interface ProductBackendOptions {
  /** DSH home; the two contract files live at its root. */
  home: string
  /** Directory of the Next package, used to locate the source entry. */
  packageRoot: string
  /** Whether the shell is packaged. */
  packaged: boolean
  /** Electron's resources directory when packaged. */
  resourcesPath: string
  /** Where the backend's own stdout and stderr go. */
  logFile: string
  /** Reports spawn and exit problems without stopping the shell. */
  report: (message: string) => void
}

export interface ProductBackend {
  stop: () => Promise<void>
}

/**
 * The command that starts the backend for this installation.
 * @param options - shell identity.
 * @returns executable, arguments, working directory.
 */
function backendCommand(options: ProductBackendOptions): { executable: string, args: string[], cwd: string } {
  // Lets a development launch exercise the frozen build the installer will ship.
  const override = process.env.SOMNUS_BACKEND_EXECUTABLE
  if (override !== undefined && override !== '') {
    return { executable: override, args: [], cwd: dirname(override) }
  }
  if (options.packaged) {
    const directory = join(options.resourcesPath, 'backend')
    const executable = join(directory, process.platform === 'win32' ? 'SomnusBackend.exe' : 'SomnusBackend')
    return { executable, args: [], cwd: directory }
  }
  const sourceRoot = join(options.packageRoot, '..', 'company', 'backend')
  const python = process.env.RESPIRATORY_VIEWER_PYTHON
    ?? (process.platform === 'win32' ? 'python' : 'python3')
  return { executable: python, args: [join(sourceRoot, 'launcher.py')], cwd: sourceRoot }
}

/**
 * Start the backend and keep it alive until the shell exits.
 *
 * `--ready-file` together with `--shutdown-on-stdin-close` is also what makes the
 * backend install its account gate: its CLI derives `managed_desktop` from exactly
 * those two flags.
 * @param options - shell identity and log destination.
 * @returns a handle whose `stop` ends the process tree.
 */
export function startProductBackend(options: ProductBackendOptions, dependencies: {
  spawn?: typeof spawn, restartDelayMs?: number, stopGraceMs?: number,
} = {}): ProductBackend {
  mkdirSync(options.home, { recursive: true })
  const readyFile = join(options.home, BACKEND_READY_FILE)
  const tokenFile = join(options.home, BACKEND_TOKEN_FILE)
  const token = randomBytes(32).toString('hex')
  writeFileSync(tokenFile, token, { mode: 0o600 })
  const command = backendCommand(options)
  let current: { child: ChildProcess, exited: boolean } | undefined
  let stopping = false
  let restarts = 0
  let restartTimer: ReturnType<typeof setTimeout> | undefined
  let stopPromise: Promise<void> | undefined
  const clearReady = () => { rmSync(readyFile, { force: true }) }
  const retry = () => {
    if (stopping) return
    clearReady()
    if (restarts >= MAX_RESTARTS) {
      options.report('Product backend restart limit reached; product pages stay unavailable')
      return
    }
    restarts++
    restartTimer = setTimeout(() => {
      restartTimer = undefined
      if (!stopping) launch()
    }, dependencies.restartDelayMs ?? RESTART_DELAY_MS)
  }
  const launch = () => {
    if (stopping) return
    clearReady()
    try {
      mkdirSync(dirname(options.logFile), { recursive: true })
      const log = openSync(options.logFile, 'a')
      let child: ChildProcess
      try {
        child = (dependencies.spawn ?? spawn)(command.executable, [
          ...command.args, '--host', '127.0.0.1', '--port', '0', '--no-window', '--no-browser',
          '--ready-file', readyFile, '--shutdown-on-stdin-close',
        ], { cwd: command.cwd, windowsHide: true, stdio: ['pipe', log, log], env: {
          ...process.env, RESPIRATORY_VIEWER_PROJECT_TOKEN: token, SOMNUS_NATIVE_TOKEN: token,
          AI_AGENT_DATA_DIR: join(options.home, 'somnus-data'),
        } })
      } finally { closeSync(log) }
      const record = { child, exited: false }
      current = record
      const ended = (message: string) => {
        if (record.exited) return
        record.exited = true
        if (stopping || current !== record) return
        options.report(message)
        retry()
      }
      child.once('error', () => ended('Product backend failed to start'))
      child.once('exit', (code, signal) => ended(`Product backend exited (${signal ?? String(code)})`))
      child.stdin?.on('error', () => {})
    } catch {
      options.report('Product backend could not start')
      retry()
    }
  }
  launch()
  return { stop() {
    if (stopPromise) return stopPromise
    stopping = true
    if (restartTimer !== undefined) clearTimeout(restartTimer)
    const record = current
    stopPromise = (async () => {
      if (!record || record.exited || record.child.exitCode !== null || record.child.signalCode !== null) { clearReady(); return }
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        let forced: ReturnType<typeof setTimeout> | undefined
        const done = (error?: Error) => {
          clearTimeout(timer); clearTimeout(forced); record.child.removeListener('exit', exited)
          if (error) { options.report(error.message); reject(error) } else resolve()
        }
        const exited = () => done()
        record.child.once('exit', exited)
        timer = setTimeout(() => {
          forced = setTimeout(() => done(new Error('Product backend did not exit after forced shutdown')), 1000)
          try {
            if (!record.child.kill('SIGKILL')) done(new Error('Product backend forced shutdown was refused'))
          } catch { done(new Error('Product backend forced shutdown failed')) }
        }, dependencies.stopGraceMs ?? 3000)
        try { record.child.stdin?.end() } catch {}
      })
      clearReady()
    })()
    return stopPromise
  } }
}

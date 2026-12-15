import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'

const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
const begin = source.indexOf('      const starting = runtime.start().then(')
const end = source.indexOf('\n    })()', begin)
if (begin < 0 || end < 0) throw new Error('Startup branch anchor missing')
const branch = source.slice(begin, end)
function fixture(background = false, safe = false, tray = true) {
  const calls: string[] = []
  let resolve!: () => void
  let reject!: (error: Error) => void
  const host = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  const context = {
    runtime: { safeMode: safe, start: () => { calls.push('host-start'); return host } },
    startupPhase: (phase: string) => calls.push(phase),
    process: { argv: background ? ['--background'] : [] }, BACKGROUND_ARGUMENT: '--background',
    openMain: () => calls.push('open-main'), native: { available: tray },
    lifecycle: { tick: async () => {}, dispose: async () => {} },
    accountAbort: { abort: vi.fn() }, setInterval: () => ({ unref() {} }), clearInterval: vi.fn(),
    app: { once: vi.fn() }, console, disposeSomnusAccount: undefined,
  }
  const done = runInNewContext(`(async () => { ${branch} })()`, context)
  return { calls, resolve, reject, done }
}
it('warms the actual guarded foreground branch before Host completion exactly once', async () => {
  const f = fixture(); expect(f.calls).toEqual(['host-start', 'open-main'])
  f.resolve(); await f.done; expect(f.calls).toEqual(['host-start', 'open-main', 'host-start-complete'])
})
it('does not reopen or refocus a window hidden, closed or minimized while Host starts', async () => {
  const f = fixture(); f.calls.push('user-hid-window'); f.resolve(); await f.done
  expect(f.calls.filter(value => value === 'open-main')).toHaveLength(1)
})
it('preserves background, tray fallback and safe-mode opening decisions', async () => {
  for (const [background, safe, tray, expected] of [[true, false, true, 0], [true, false, false, 1], [false, true, true, 1]] as const) {
    const f = fixture(background, safe, tray); expect(f.calls).toEqual(['host-start'])
    f.resolve(); await f.done; expect(f.calls.filter(value => value === 'open-main')).toHaveLength(expected)
  }
})
it('Host failure never performs a second foreground opening', async () => {
  const f = fixture(); f.reject(new Error('synthetic Host failure')); await f.done
  expect(f.calls).toEqual(['host-start', 'open-main'])
})

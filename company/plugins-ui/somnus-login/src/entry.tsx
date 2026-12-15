import { startupSurfaceBootstrap } from '../../../startup-surface.mjs'
/** One gate remains mounted while the backend and Host complete a verified startup. */
import { installClientApi, accountChangingEvent, accountChangedEvent } from './client-api.mjs'
import { createGateController, publishGateState, publishServiceRecovery, accountReadyEvent } from './gate-controller.mjs'
import { createRoot } from 'react-dom/client'
import { LoginScreen } from '../../../page_design/frontend/src/login/LoginScreen'
import loginCss from '../../../page_design/frontend/src/login/login.css'
const HOST_ID = 'somnus-login-gate'
const POLL_MS = 3000
export async function readStartupJson(path, init = {}, signal) {
  const timeout = AbortSignal.timeout(8000)
  const response = await fetch(path, { ...init, cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  if (!response.ok) throw new Error(`Startup check returned ${response.status}`)
  return response.json()
}
export function apply(ctx) {
  const existingSurface = (window as any).__SOMNUS_STARTUP_SURFACE__
  const surface = existingSurface || startupSurfaceBootstrap(window)
  if (!existingSurface) surface.setBoot({ phase: 'ready' })
  if (surface.panel.dataset.somnusGateMounted === 'true') return
  surface.panel.dataset.somnusGateMounted = 'true'
  const token = surface.claimGate()
  ctx.effect(() => installClientApi(window), 'Somnus same-origin API')
  const style = document.createElement('style'); style.dataset.somnusLogin = ''; style.textContent = loginCss; document.head.append(style)
  const host = surface.panel; host.id = HOST_ID
  const root = createRoot(host)
  let lastView = ''
  const controller = createGateController({
    bootReady: (window as any).__DSH_BOOT_READY__?.promise ?? Promise.resolve(),
    readGate: signal => readStartupJson('/api/desktop-login/status', {}, signal),
    verify: signal => readStartupJson('/api/desktop-login/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }, signal),
    retryRuntime: signal => readStartupJson('/somnus/runtime/retry', { method: 'POST' }, signal),
    readRuntime: signal => readStartupJson('/somnus/runtime/status', {}, signal),
    readConnection: signal => readStartupJson('/api/assistant/business-server/status', {}, signal),
    onState: state => render(state),
    onRecovery: () => publishServiceRecovery(window),
    onReady: state => { window.sessionStorage.setItem('somnus-account-scope', state.accountScope); window.dispatchEvent(new CustomEvent(accountReadyEvent, { detail: state })) },
  })
  function render(state) {
    if (state.accountScope && !state.accountChanged && (state.phase !== 'login' || state.settings)) window.sessionStorage.setItem('somnus-account-scope', state.accountScope)
    else window.sessionStorage.removeItem('somnus-account-scope')
    // Publish before revealing the workspace so no prior account surface remains mounted.
    publishGateState(window, state)
    surface.setGate(token, state)
    const view = JSON.stringify([state.phase, state.message, state.settings])
    if (lastView === view) return
    lastView = view
    root.render(state.phase === 'ready' ? null : state.phase === 'login' ? <LoginScreen onReturn={state.settings ? () => void controller.resume() : undefined} /> : state.phase === 'error' ? <div><button type="button" onClick={() => void controller.retry()}>重试</button><button type="button" onClick={() => controller.showLogin()}>登录与服务器设置</button></div> : null)
  }
  const changing = () => controller.changing(((window as any).__somnusAccountMutations ?? 0) > 0)
  const changed = () => { if (((window as any).__somnusAccountMutations ?? 0) === 0) void controller.changed() }
  window.addEventListener(accountChangingEvent, changing)
  window.addEventListener(accountChangedEvent, changed)
  render(controller.state())
  void controller.tick()
  const timer = window.setInterval(() => void controller.tick(), POLL_MS)
  ctx.effect(() => () => { controller.dispose(); window.removeEventListener(accountChangingEvent, changing); window.removeEventListener(accountChangedEvent, changed); window.clearInterval(timer); root.unmount(); delete host.dataset.somnusGateMounted; surface.releaseGate(token); style.remove() }, 'Somnus verified startup gate')
}

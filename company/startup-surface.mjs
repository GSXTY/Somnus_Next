/** Serialized into the product boot patch; keep this function self-contained. */
export function startupSurfaceBootstrap(win = globalThis) {
  if (win.__SOMNUS_STARTUP_SURFACE__?.version === 1) return win.__SOMNUS_STARTUP_SURFACE__
  const doc = win.document
  const style = doc.createElement('style')
  style.id = 'somnus-startup-style'
  style.textContent = `
html[data-somnus-startup-surface] [data-dsh-boot]{visibility:hidden!important;pointer-events:none!important}
#somnus-startup-surface{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:safe center;overflow:auto;box-sizing:border-box;background:light-dark(#fff,#121212);color:light-dark(#18231f,#f5f7f6);font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;text-align:center;padding:24px}
#somnus-startup-surface[data-visible="false"]{visibility:hidden;pointer-events:none}
#somnus-startup-surface>.somnus-startup-card{box-sizing:border-box;display:flex;flex:none;flex-direction:column;align-items:center;gap:16px;max-width:540px;margin:0;padding:0}
#somnus-startup-surface>.somnus-startup-card>[hidden]{display:none!important}
#somnus-startup-surface .somnus-startup-title{display:block;margin:0;padding:0;font:600 20px/28px -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}
#somnus-startup-surface .somnus-startup-message{margin:0;padding:0;font:14px/23px -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;white-space:pre-wrap;color:light-dark(#61666b,#cfd3d6);overflow-wrap:anywhere}
#somnus-startup-surface [data-somnus-startup-spinner]{display:block;flex:0 0 26px;width:26px;min-width:26px;max-width:26px;height:26px;min-height:26px;max-height:26px;box-sizing:border-box;margin:0;padding:0;aspect-ratio:1;border:3px solid light-dark(#d7e8e0,#365b4b);border-top-color:light-dark(#2f7d6b,#86cdbd);border-radius:50%;corner-shape:round;transform-origin:center;animation:somnus-startup-spin .8s linear infinite}
#somnus-startup-surface[data-phase="error"] [data-somnus-startup-spinner],#somnus-startup-surface[data-phase="login"] [data-somnus-startup-spinner]{visibility:hidden}
#somnus-startup-surface[data-phase="login"] .somnus-startup-card{visibility:hidden}
.somnus-startup-panel[data-login="true"]{visibility:visible;position:absolute;inset:0;text-align:left}
.somnus-startup-panel:empty{display:none}
.somnus-startup-panel[data-login="false"] button,.somnus-startup-boot-error button{padding:8px 16px;margin:8px 5px 0;border:1px solid var(--dsw-alias-border-l2,#c4d9cd);background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;border-radius:8px;font:inherit;cursor:pointer}
#somnus-startup-surface button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2f7d6b);outline-offset:2px}
@keyframes somnus-startup-spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){#somnus-startup-surface [data-somnus-startup-spinner]{animation-duration:2.4s}}

`
  doc.head.append(style)
  const root = doc.createElement('div'); root.id = 'somnus-startup-surface'
  const card = doc.createElement('div'); card.className = 'somnus-startup-card'
  const title = doc.createElement('strong'); title.className = 'somnus-startup-title'; title.textContent = 'Somnus'
  const spinner = doc.createElement('span'); spinner.dataset.somnusStartupSpinner = ''; spinner.setAttribute('aria-hidden', 'true')
  const message = doc.createElement('p'); message.className = 'somnus-startup-message'
  const panel = doc.createElement('div'); panel.className = 'somnus-startup-panel'
  const failure = doc.createElement('div'); failure.className = 'somnus-startup-boot-error'
  const retry = doc.createElement('button'); retry.type = 'button'; retry.textContent = '重试启动'
  failure.append(retry); card.append(title, spinner, message, failure, panel); root.append(card); doc.body.append(root)
  doc.documentElement.dataset.somnusStartupSurface = '1'
  let workspace, workspaceInert
  function lockWorkspace(locked) {
    const next = doc.getElementById('root')
    if (workspace && (workspace !== next || !locked)) { workspace.inert = workspaceInert; workspace = undefined }
    if (locked && next && !workspace) { workspace = next; workspaceInert = next.inert; workspace.inert = true }
  }
  let boot = { phase: 'waiting-host', message: '正在等待本地服务…' }, gate, owner, bootTimer, hostNoticeTimer, announcedPhase, claimed = false, disposed = false
  function render() {
    if (disposed) return
    const bootFailed = boot.phase === 'error'
    const current = bootFailed ? boot : gate || boot
    const visible = bootFailed || boot.phase !== 'ready' || Boolean(claimed && gate?.phase !== 'ready')
    lockWorkspace(visible)
    root.dataset.visible = String(visible); root.dataset.phase = current.phase
    root.setAttribute('role', current.phase === 'error' ? 'alert' : 'status')
    root.setAttribute('aria-hidden', String(!visible))
    message.textContent = current.message || (boot.phase === 'ready' ? '正在准备工作台…' : '正在启动…')
    panel.hidden = bootFailed || !owner
    panel.dataset.login = String(current.phase === 'login')
    failure.hidden = !bootFailed
    retry.disabled = typeof boot.retry !== 'function'
  }
  retry.addEventListener('click', () => { if (boot.phase === 'error' && typeof boot.retry === 'function') boot.retry() })
  const api = {
    version: 1, panel, root, spinner,
    snapshot() { return { bootPhase: boot.phase, activationTimeout: boot.activationTimeout === true } },
    setBoot(state) {
      if (disposed || (boot.phase === 'error' && state.phase !== 'error' && !(boot.activationTimeout === true && state.phase === 'ready'))) return
      if (state.phase === 'waiting-host' && ['activating-client','ready'].includes(boot.phase)) return
      if (['waiting-host','activating-client'].includes(state.phase) && announcedPhase !== state.phase) {
        announcedPhase = state.phase
        try { Promise.resolve(win.dshDesktopBoot?.phase?.(state.phase)).catch(error => win.console.error(error)) } catch (error) { win.console.error(error) }
      }
      if (state.phase !== 'waiting-host') { win.clearTimeout(hostNoticeTimer); hostNoticeTimer = undefined }
      else if (hostNoticeTimer === undefined) hostNoticeTimer = win.setTimeout(() => {
        hostNoticeTimer = undefined
        if (!disposed && boot.phase === 'waiting-host') { boot = { ...boot, message: '本地服务仍在启动，将继续等待。可从托盘菜单打开“恢复助手”查看诊断。' }; render() }
      }, 60000)
      boot = { ...boot, ...state, activationTimeout: state.phase === 'error' && state.activationTimeout === true }
      if (boot.phase !== 'activating-client') { win.clearTimeout(bootTimer); bootTimer = undefined }
      else if (bootTimer === undefined) bootTimer = win.setTimeout(() => {
        const detail = '启动组件准备较久，仍在等待完成；也可以重试启动。'
        api.setBoot({ phase: 'error', activationTimeout: true, message: detail, retry: () => win.location.reload() })
        Promise.resolve(win.dshDesktopBoot?.failed(detail, { handled: true, reason: 'activation-timeout' })).catch(error => win.console.error(error))
      }, 25000)
      render()
    },
    claimGate() { if (disposed) throw new Error('Startup surface disposed'); claimed = true; owner = {}; gate = { phase: 'checking', message: '正在准备工作台…' }; render(); return owner },
    setGate(token, state) { if (owner !== token || disposed) return; gate = state; render() },
    releaseGate(token) { if (owner !== token || disposed) return; owner = undefined; if (gate?.phase !== 'ready') gate = { phase: 'checking', message: '正在准备工作台…' }; panel.replaceChildren(); render() },
    dispose() { if (disposed) return; disposed = true; win.clearTimeout(bootTimer); win.clearTimeout(hostNoticeTimer); lockWorkspace(false); root.remove(); style.remove(); delete doc.documentElement.dataset.somnusStartupSurface; if (win.__SOMNUS_STARTUP_SURFACE__ === api) delete win.__SOMNUS_STARTUP_SURFACE__ },
  }
  win.__SOMNUS_STARTUP_SURFACE__ = api
  render()
  return api
}

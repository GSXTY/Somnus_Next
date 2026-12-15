import '../../../page_design/frontend/src/shared/somnus-ui.css'
import { activeFetch, markFetchLayer, retireFetchLayer } from '../../somnus-login/src/fetch-layer.mjs'
import { createHealthPresentation, createHealthMonitor, readDiagnosticJson } from './health-state.mjs'
import { gateStateEvent, publishServiceRecovery } from '../../somnus-login/src/gate-controller.mjs'
/**
 * Local-service health banner and the diagnostics page.
 *
 * Two failures look identical to a user: the window is fine but no data arrives. The
 * banner names which one happened — the local service is still starting, or it stopped —
 * and offers a retry, while the diagnostics page collects every fact a report needs.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

/** Required service: the UI slot registry. */
export const inject = ['slots']

const HEALTH_PATH = '/api/health'
const BANNER_ID = 'somnus-health-banner'

/** How often the banner re-checks the local service. */
const CHECK_MS = 5000

type Health = {
  app_id?: string
  app_version?: string
  framework?: string
  runtime?: { session_mode?: string, assistant_scope?: string, database_connected?: boolean }
}

type Connection = {
  url?: string
  auth_mode?: string
  certificate_name?: string
  certificate_sha256?: string
  data_routing?: { code?: string, checked_at?: number | null }
  account?: {
    saved?: boolean
    authenticated?: boolean
    needs_login?: boolean
    expires_at?: number
    user?: { username?: string, display_name?: string, role?: string }
  }
}

type Gate = {
  authenticated?: boolean
  reason?: string
  valid_for_seconds?: number
  retryable?: boolean
}

/** Ask the local service whether it is up. */
async function probe(signal?: AbortSignal): Promise<'up' | 'starting' | 'down'> {
  const body = await readDiagnosticJson(HEALTH_PATH, fetch, signal, 5000) as Health | undefined
  if (!body) return 'down'
  return body.app_id === undefined && body.app_version === undefined ? 'starting' : 'up'
}

/** Install the banner in the window, outside React so it survives every route. */
export function installBanner(): () => void {
  const host = document.createElement('div')
  host.id = BANNER_ID
  host.setAttribute('role', 'status')
  host.style.cssText = [
    'position:fixed', 'top:var(--dsh-frame-chrome-top, var(--dsh-windows-titlebar-height, 0px))', 'left:0', 'right:0', 'z-index:2147482900', '-webkit-app-region:no-drag',
    'display:none', 'align-items:center', 'gap:12px',
    'padding:10px 16px', 'font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif',
    'background:#fdf6e6', 'color:#6b4e13', 'border-bottom:1px solid #eeddb4',
    'box-shadow:0 1px 3px rgba(23,40,36,.06)',
  ].join(';')
  const text = document.createElement('span')
  text.style.cssText = 'flex:1;min-width:0'
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = '重试'
  retry.style.cssText = [
    'flex:none', 'padding:5px 14px', 'border:1px solid #dcc68f', 'border-radius:7px',
    'background:#fff', 'color:#6b4e13', 'font:inherit', 'font-weight:550', 'cursor:pointer',
  ].join(';')
  host.append(text, retry)
  document.body.append(host)

  let stopped = false, retrying = false, operationError = '', lastOwner = '', retryEpoch = 0
  let retryControl: AbortController | undefined
  const lifetime = new AbortController()
  let lastProbe: 'up' | 'starting' | 'down' = 'starting'
  let everUp = false
  let presentation = createHealthPresentation()
  const gate = () => (window as any).__somnusGateState
  const render = () => {
    if (stopped) return
    const state = presentation(lastProbe, gate())
    host.style.display = state.visible ? 'flex' : 'none'
    text.textContent = operationError || state.text || ''
    retry.disabled = retrying
    retry.textContent = retrying ? '正在检查…' : gate()?.degraded ? '重新连接工具' : '重新检查'
    host.style.top = document.documentElement.hasAttribute('data-fullscreen') ? '0px' : 'var(--dsh-frame-chrome-top, var(--dsh-windows-titlebar-height, 0px))'
  }
  const monitor = createHealthMonitor({ read: probe, getGate: gate, onResult: next => {
    if (next === 'up' && everUp && lastProbe !== 'up') publishServiceRecovery(window)
    lastProbe = next; if (next === 'up') { everUp = true; operationError = '' }; render()
  } })
  const check = () => monitor.check()
  const gateChanged = () => {
    const state = gate(), owner = String(state?.accountKey || '')
    if (state?.phase !== 'ready' || owner !== lastOwner) {
      retryEpoch++; retryControl?.abort(); retryControl = undefined; retrying = false
      monitor.invalidate(); lastProbe = 'starting'; everUp = false; operationError = ''; presentation = createHealthPresentation()
    }
    lastOwner = owner; render()
    if (state?.phase === 'ready') void monitor.check(true)
  }
  const retryCheck = async () => {
    if (stopped || retrying) return
    retrying = true; operationError = ''; render()
    const captured = gate()?.accountKey, token = ++retryEpoch, attempt = new AbortController(); retryControl = attempt
    try {
      if (gate()?.phase === 'ready' && gate()?.degraded) {
        const response = await fetch('/somnus/runtime/retry', { method: 'POST', signal: AbortSignal.any([lifetime.signal, attempt.signal, AbortSignal.timeout(8000)]) })
        if (!response.ok) throw new Error('runtime retry failed')
      }
      if (stopped || token !== retryEpoch || gate()?.phase !== 'ready' || gate()?.accountKey !== captured) return
      await monitor.check(true)
    } catch {
      if (!stopped && token === retryEpoch && gate()?.phase === 'ready' && gate()?.accountKey === captured) operationError = '重新检查未能完成，请稍后重试或打开设置 → 诊断。'
    } finally { attempt.abort(); if (token === retryEpoch) { retryControl = undefined; retrying = false; render() } }
  }
  retry.addEventListener('click', () => void retryCheck())
  window.addEventListener(gateStateEvent, gateChanged)
  const resizeObserver = new MutationObserver(render)
  resizeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-fullscreen'] })
  gateChanged()
  const timer = window.setInterval(() => void check(), CHECK_MS)
  return () => { stopped = true; retryEpoch++; retryControl?.abort(); monitor.dispose(); lifetime.abort(); resizeObserver.disconnect(); window.removeEventListener(gateStateEvent, gateChanged); window.clearInterval(timer); host.remove() }
}
/** Download the log bundle the Host assembles, for sending to whoever maintains this. */
export async function downloadLogs(signal?:AbortSignal):Promise<void> {
  const response=await fetch('/somnus/diagnostics/bundle',{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000),cache:'no-store'})
  if(!response.ok)throw Error('日志导出未能完成，请检查本地服务后重试。')
  const blob=await response.blob();signal?.throwIfAborted()
  const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='somnus-diagnostics.zip';link.rel='noopener';document.body.append(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000)
}

/** One labelled row inside the diagnostics page. */function Row({ label, value, tone }: { label: string, value: string, tone?: 'ok' | 'warn' }) {
  return (
    <div className="somnus-diag-row">
      <dt>{label}</dt>
      <dd className={tone === undefined ? undefined : `somnus-diag-${tone}`}><span className="somnus-diag-value">{tone&&<span aria-hidden="true" className="somnus-diag-state-icon">{tone==='ok'?'✓':'!'}</span>}{value}</span></dd>
    </div>
  )
}

/** Every fact a bug report needs, gathered from the public endpoints. */
export function Diagnostics() {
  const [health, setHealth] = useState<Health>()
  const [connection, setConnection] = useState<Connection>()
  const [gate, setGate] = useState<Gate>()
  const [reachable, setReachable] = useState<boolean>()
  const [copied, setCopied] = useState(false)
  const [loading, setLoading] = useState(true)
  const [exporting,setExporting]=useState(false),[operationError,setOperationError]=useState(''),[operationNotice,setOperationNotice]=useState('')
  const exportControl=useRef<AbortController>(),exportLock=useRef(false)

  const current = useRef(0), lifetime = useRef<AbortController>(), copyTimer = useRef<number>()
  const read = useCallback(async () => {
    const epoch = ++current.current
    lifetime.current?.abort()
    const controller = new AbortController(); lifetime.current = controller
    setLoading(true)
    const [nextHealth, nextConnection, nextGate] = await Promise.all([
      readDiagnosticJson(HEALTH_PATH, window.fetch.bind(window), controller.signal),
      readDiagnosticJson('/api/assistant/business-server/status', window.fetch.bind(window), controller.signal),
      readDiagnosticJson('/api/desktop-login/status', window.fetch.bind(window), controller.signal),
    ])
    if (controller.signal.aborted || current.current !== epoch) return
    setReachable(Boolean(nextHealth && (nextHealth.app_version || nextHealth.app_id)))
    setHealth(nextHealth); setConnection(nextConnection); setGate(nextGate); setLoading(false)
  }, [])
  useEffect(() => {
    let key = (window as any).__somnusGateState?.accountKey
    const clearAccount = () => { current.current++; lifetime.current?.abort(); setConnection(undefined); setGate(undefined); setCopied(false); setLoading(false);exportControl.current?.abort();exportControl.current=undefined;exportLock.current=false;setExporting(false);setOperationError('');setOperationNotice('') }
    const changed = () => {
      const state = (window as any).__somnusGateState
      if (state?.phase !== 'ready') { clearAccount(); key = undefined; return }
      if (state.accountKey !== key) { key = state.accountKey; void read() }
    }
    window.addEventListener(gateStateEvent, changed)
    window.addEventListener('somnus:account-changing', clearAccount)
    void read()
    return () => { current.current++; exportControl.current?.abort();exportControl.current=undefined; lifetime.current?.abort(); if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current); window.removeEventListener(gateStateEvent, changed); window.removeEventListener('somnus:account-changing', clearAccount) }
  }, [read])
  const account = connection?.account
  const expiry = account?.expires_at === undefined ? undefined : new Date(account.expires_at * 1000)
  const facts = {
    本地服务: reachable === true ? '正常' : reachable === false ? '不可用' : '检查中',
    后端版本: health?.app_version ?? '未知',
    会话模式: health?.runtime?.session_mode ?? '未知',
    业务服务器: connection ? connection.url || '未配置' : '未知（尚未读取）',
    证书: connection ? connection.certificate_name || '未配置' : '未知',
    数据路由: connection?.data_routing?.code ?? '未知',
    登录账号: !account ? '未知' : account.authenticated!==true ? '未登录' : account.user === undefined ? '身份信息未知' : `${account.user.display_name ?? account.user.username ?? ''} (${account.user.role ?? ''})`,
    账号会话: account?.authenticated === true ? '有效' : account?.needs_login === true ? '需要重新登录' : '未知',
    会话到期: expiry === undefined ? '未知' : expiry.toLocaleString(),
    桌面租约: gate?.reason === undefined ? '未知' : `${gate.reason}（剩余 ${String(gate.valid_for_seconds ?? 0)} 秒）`,
    运行环境: typeof navigator === 'undefined' ? '未知' : navigator.userAgent,
    窗口尺寸: typeof window === 'undefined' ? '未知' : `${String(window.innerWidth)}×${String(window.innerHeight)}`,
    数据目录: '由本机工作台管理，可在托盘“恢复助手”查看实际位置',
  }

  const exportLogs=async()=>{if(exportLock.current)return;exportLock.current=true;const controller=new AbortController();exportControl.current=controller;setExporting(true);setOperationError('');setOperationNotice('');try{await downloadLogs(controller.signal);if(!controller.signal.aborted)setOperationNotice('已发起日志下载；保存位置由系统下载设置决定。')}catch{if(!controller.signal.aborted)setOperationError('日志导出未能完成，请检查本地服务后重试。')}finally{if(exportControl.current===controller){exportLock.current=false;setExporting(false)}}}
  const copy = async () => {
    const epoch=current.current
    const text = Object.entries(facts).map(([key, value]) => `${key}: ${value}`).join('\n')
    try {
      await navigator.clipboard.writeText(text)
      if(current.current!==epoch||lifetime.current?.signal.aborted)return
      setOperationError('');setCopied(true)
      if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000)
    } catch { if(current.current!==epoch||lifetime.current?.signal.aborted)return;setCopied(false);setOperationError('复制失败，请重试或使用导出日志。') }
  }

  return (
    <div className="somnus-diagnostics somnus-ui">
      <div className="somnus-diag-head">
        <div>
          <h3>运行状态</h3>
          <p>同事反馈问题时，把这页内容复制发给维护者就能定位大部分原因。</p>
        </div>
        <div className="somnus-diag-actions">
          <button type="button" onClick={() => void read()} disabled={loading}>{loading ? '读取中…' : '刷新'}</button>
          <button type="button" disabled={exporting} onClick={() => void exportLogs()}>{exporting?'正在导出…':'导出日志'}</button>
          <button type="button" className="somnus-diag-primary" onClick={() => void copy()}>{copied ? '已复制' : '复制诊断信息'}</button>
        </div>
      </div>
      {operationError&&<p role="alert" className="somnus-status-note" data-tone="error">{operationError}</p>}
      {operationNotice&&<p role="status" className="somnus-status-note">{operationNotice}</p>}
      <h4 className="somnus-diag-section-title">服务与连接</h4>
      <dl className="somnus-diag-list">
        <Row label="本地服务" value={facts.本地服务} tone={reachable === true ? 'ok' : reachable === false ? 'warn' : undefined} />
        <Row label="后端版本" value={facts.后端版本} />
        <Row label="会话模式" value={facts.会话模式} />
        <Row label="业务服务器" value={facts.业务服务器} />
        <Row label="证书" value={facts.证书} />
        <Row label="数据路由" value={facts.数据路由} />
      </dl><h4 className="somnus-diag-section-title">账号与授权</h4><dl className="somnus-diag-list">
        <Row label="登录账号" value={facts.登录账号} />
        <Row label="账号会话" value={facts.账号会话} tone={account?.authenticated === true ? 'ok' : 'warn'} />
        <Row label="会话到期" value={facts.会话到期} />
        <Row label="桌面租约" value={facts.桌面租约} />
      </dl><h4 className="somnus-diag-section-title">本机环境</h4><dl className="somnus-diag-list">
        <Row label="窗口尺寸" value={facts.窗口尺寸} />
        <Row label="数据目录" value={facts.数据目录} />
        <Row label="运行环境" value={facts.运行环境} />
      </dl>
    </div>
  )
}

/** Styling for the diagnostics page. */
export const CSS = `
.somnus-diagnostics{width:100%;min-width:0;padding:var(--somnus-space-5);font:var(--somnus-font-body)/1.65 var(--dsw-font-family,system-ui);color:var(--somnus-ink)}
.somnus-diag-head{display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:16px;margin-bottom:24px}
.somnus-diag-head h3{margin:0 0 6px;font-size:var(--somnus-font-title);font-weight:600;letter-spacing:-.2px}
.somnus-diag-head p{margin:0;color:var(--somnus-muted);font-size:var(--somnus-font-body);max-width:48em}
.somnus-diag-actions{display:flex;flex-wrap:wrap;gap:8px;min-width:0}
.somnus-diag-actions button{min-height:36px;padding:7px 14px;border:1px solid var(--somnus-border);border-radius:var(--somnus-radius-control);background:var(--somnus-surface);color:var(--somnus-ink);font:inherit;cursor:pointer}
.somnus-diag-actions button:hover:not(:disabled){background:var(--somnus-accent-soft);border-color:var(--somnus-accent)}
.somnus-diag-actions button:disabled{opacity:.6;cursor:default}
.somnus-diag-actions .somnus-diag-primary{background:var(--somnus-accent);border-color:var(--somnus-accent);color:var(--somnus-surface)}
.somnus-diag-section-title{font-size:var(--somnus-font-section);margin:24px 0 12px;font-weight:600}
.somnus-diag-list{margin:0;padding:0;border:1px solid var(--somnus-border);border-radius:var(--somnus-radius-card);overflow:hidden;background:var(--somnus-surface)}
.somnus-diag-row{display:grid;grid-template-columns:136px minmax(0,1fr);gap:16px;padding:12px 16px;border-bottom:1px solid var(--somnus-border)}
.somnus-diag-row:last-child{border-bottom:0}.somnus-diag-row dt{color:var(--somnus-muted);font-size:var(--somnus-font-secondary)}
.somnus-diag-row dd{margin:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.somnus-diag-value{display:flex;gap:8px;align-items:center}.somnus-diag-state-icon{display:inline-grid;place-items:center;flex:none;width:18px;height:18px;border:1px solid currentColor;border-radius:50%;font-size:12px}
.somnus-diag-ok{color:var(--somnus-success);font-weight:550}.somnus-diag-warn{color:var(--somnus-warning);font-weight:550}
@media(max-width:640px){.somnus-diagnostics{padding:16px}.somnus-diag-row{grid-template-columns:1fr;gap:4px}.somnus-diag-head{flex-direction:column}.somnus-diag-actions{width:100%}.somnus-diag-actions button{flex:1;white-space:normal}}
`

/**
 * Human-readable meaning of the status codes the product API can answer with.
 *
 * 404 is deliberately absent: DSH itself owns the `/api` prefix and answers unknown paths
 * with a plain-text 404, so reporting it caught the framework's own RPC traffic rather
 * than a product failure. Same for anything that is not a JSON answer.
 */
const API_FAILURES: Record<number, string> = {
  401: '登录状态已失效，请重新登录后重试。',
  403: '当前账号没有访问这项数据的权限。',
  429: '请求过于频繁，请稍等几秒再试。',
  502: '本地服务暂时未响应，请稍后重新检查。',
  503: '本地服务正在启动，数据稍后可用。',
  504: '服务器响应超时，请检查网络后重试。',
}

/** Shown when the browser could not reach the service at all. */
const UNREACHABLE = '无法连接本地服务，请稍候重试；如果持续出现，请打开设置 → 诊断。'

/** Same failure reported twice within this window is one toast. */
const TOAST_DEDUPE_MS = 6000
/** How long a toast stays on screen. */
const TOAST_MS = 9000

/**
 * Explain failed product requests in the user's terms.
 *
 * Every product page reads the same `/api` surface, so watching it here covers all of
 * them at once; a page that hard-codes its own wording cannot drift out of sync with
 * this. Nothing is retried and no request is altered — this only reports.
 * @returns a disposer that restores the original fetch.
 */
function installApiMonitor(): () => void {
  const host = document.createElement('div')
  host.id = 'somnus-api-toast'
  host.setAttribute('role', 'status')
  host.setAttribute('aria-live', 'polite')
  host.style.cssText = [
    'position:fixed', 'right:18px', 'bottom:18px', 'z-index:2147482950',
    'display:none', 'max-width:360px',
    'font:13px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif',
  ].join(';')
  document.body.append(host)

  const original = window.fetch
  let timer: number | undefined
  let lastText = ''
  let lastAt = 0
  let stopped = false

  const show = (text: string) => {
    if (stopped) return
    if ((window as any).__somnusGateState && (window as any).__somnusGateState.phase !== 'ready') return
    const now = Date.now()
    if (text === lastText && now - lastAt < TOAST_DEDUPE_MS) return
    lastText = text
    lastAt = now
    host.textContent = text
    host.style.cssText += ';display:block;padding:12px 14px;border-radius:10px;' +
      'background:#fff6f5;border:1px solid #f0cfcb;color:#8a2f26;box-shadow:0 4px 16px rgba(23,40,36,.10)'
    if (timer !== undefined) window.clearTimeout(timer)
    timer = window.setTimeout(() => { host.style.display = 'none' }, TOAST_MS)
  }

  const watched = (input: RequestInfo | URL): boolean => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let path: string
    try { path = new URL(url, window.location.href).pathname } catch { return false }
    if (['/api/health', '/api/desktop-login/status', '/api/desktop-login/verify', '/somnus/runtime/status'].includes(path)) return false
    return path.startsWith('/api/')
  }

  const monitoredFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (stopped || (init as RequestInit & {somnusErrorHandled?:boolean})?.somnusErrorHandled === true || !watched(input)) return activeFetch(original).call(window, input, init)
    const startedState = (window as any).__somnusGateState
    const belongsToCurrent = () => { const current = (window as any).__somnusGateState; return !stopped && current?.phase === 'ready' && current.accountKey === startedState?.accountKey }
    let response: Response
    try {
      response = await activeFetch(original).call(window, input, init)
    } catch (error) {
      // A rejected fetch means the Host or the backend is gone, which the health banner
      // also covers; only the message is useful here.
      if (belongsToCurrent() && (error as { name?: string })?.name !== 'AbortError') show(UNREACHABLE)
      throw error
    }
    const text = API_FAILURES[response.status]
    // Only a JSON answer comes from the product backend; anything else is another layer
    // sharing the `/api` prefix and its status says nothing about the business data.
    const fromBackend = (response.headers.get('content-type') ?? '').includes('application/json')
    if (belongsToCurrent() && text !== undefined && fromBackend) show(text)
    return response
  }

  const resetToast = () => { if ((window as any).__somnusGateState?.phase !== 'ready') { host.style.display = 'none'; lastText = ''; if (timer !== undefined) window.clearTimeout(timer) } }
  window.addEventListener(gateStateEvent, resetToast)
  const fetchLayer = markFetchLayer(monitoredFetch, original)
  window.fetch = monitoredFetch
  return () => {
    stopped = true
    window.removeEventListener(gateStateEvent, resetToast)
    retireFetchLayer(window, monitoredFetch, fetchLayer)
    if (timer !== undefined) window.clearTimeout(timer)
    host.remove()
  }
}

/**
 * Register the banner, the request monitor and the diagnostics page.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Client root context.
 */
export function apply(ctx) {
  const style = document.createElement('style')
  style.dataset.somnusStatus = ''
  style.textContent = CSS
  document.head.append(style)

  const removeBanner = document.getElementById(BANNER_ID) === null ? installBanner() : () => {}
  const removeMonitor = document.getElementById('somnus-api-toast') === null ? installApiMonitor() : () => {}

  ctx.effect(() => () => {
    removeMonitor()
    removeBanner()
    style.remove()
  }, 'Health banner')

  ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'somnus-diagnostics',
    order: 6,
    label: () => '诊断',
  }, Diagnostics)), 'Diagnostics section')
}

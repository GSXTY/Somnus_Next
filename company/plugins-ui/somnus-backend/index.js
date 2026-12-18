/**
 * Proxy the product's API surface to the local Somnus backend.
 *
 * The client plugins call `/api/workbench`, `/api/sql/*`, `/api/desktop-login/*` and
 * so on as same-origin relative URLs. DSH already owns `/api` for its own RPC
 * endpoints, so this plugin registers only the prefixes this product actually uses
 * and forwards them to the Python service.
 *
 * The backend's origin and the per-launch native secret are published by the desktop
 * shell into the DSH home as `somnus-backend.json` and `somnus-native-token`. Reading
 * them per request instead of at start-up keeps the Host constructible before the
 * backend has picked its port, and lets a backend restart be picked up without one.
 */
import { readFileSync, statSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { join } from 'node:path'
import { createAccountGuard } from './account-guard.mjs'
import { installLiveRuntime } from './runtime-host.mjs'
import { accountKey } from './runtime-tools.mjs'
import { installFeedbackImport } from './feedback-import-host.mjs'

/** Required service: the Host HTTP server that owns route registration. */
export const inject = ['webServer', 'agents']

/** File the backend writes its pid and port into. */
const READY_FILE = 'somnus-backend.json'
/** File carrying the per-launch secret the backend requires for native calls. */
const TOKEN_FILE = 'somnus-native-token'

/**
 * Prefixes forwarded to the backend. Each must be a path DSH itself does not serve.
 * Keep this list in step with the client plugins' fetch calls.
 */
const API_PREFIXES = [
  '/api/workbench',
  '/api/dashboard',
  '/api/assistant',
  '/api/desktop-login',
  '/api/expert',
  '/api/remote-data',
  '/api/sql',
  '/api/deep-analysis',
  '/api/plugins',
]

/** Paths answered without a prefix match. */
const API_EXACT = ['/api/health']

/** Route that returns the recent log text, for the diagnostics page's export button. */
const DIAGNOSTICS_PATH = '/somnus/diagnostics/bundle'
/** Bytes kept from the end of each log; a report needs the failure, not the history. */
const DIAGNOSTICS_LIMIT = 300 * 1024

/**
 * Read the tail of a file without loading the whole thing.
 * @param {string} file - absolute path.
 * @param {number} limit - maximum bytes returned.
 * @returns {string} the tail, or a placeholder when the file is absent.
 */
function readTail(file, limit) {
  try {
    const text = readFileSync(file, 'utf8')
    return text.length <= limit ? text : text.slice(text.length - limit)
  } catch {
    return '(未找到)'
  }
}

/**
 * Collect the logs a maintainer needs to diagnose a report.
 *
 * Deliberately plain text: it has to be readable when pasted into a chat, and the
 * person sending it should not need to install anything.
 * @returns {{ body: string, filename: string }}
 */
function diagnosticsBundle() {
  const home = process.env.DSH_HOME
  if (home === undefined || home === '') return { body: 'DSH_HOME is not set\n', filename: 'somnus-diagnostics.txt' }
  const logs = join(home, 'logs')
  const parts = [
    `生成时间: ${new Date().toISOString()}`,
    `数据目录: ${home}`,
    '',
    '===== desktop-next.log (末尾) =====',
    readTail(join(logs, 'desktop-next.log'), DIAGNOSTICS_LIMIT),
    '',
    '===== somnus-backend.log (末尾) =====',
    readTail(join(logs, 'somnus-backend.log'), DIAGNOSTICS_LIMIT),
  ]
  const stamp = new Date().toISOString().replaceAll(':', '-').slice(0, 19)
  return { body: parts.join('\n'), filename: `somnus-diagnostics-${stamp}.txt` }
}

/**
 * Answer the diagnostics export request.
 * @param {import('node:http').IncomingMessage} request - Host request.
 * @param {import('node:http').ServerResponse} response - Host response.
 */
function serveDiagnostics(request, response) {
  const { body, filename } = diagnosticsBundle()
  response.writeHead(200, {
    'content-type': 'text/plain; charset=utf-8',
    'content-disposition': `attachment; filename="${filename}"`,
    'cache-control': 'no-store',
  })
  response.end(body)
}

/** How often a GET is replayed while the account session is still being verified. */
const AUTH_RETRIES = 3
/** Gap between those replays. */
const AUTH_RETRY_DELAY_MS = 700

/** Last resolved contract, keyed by the ready file's identity. */
let cached

/**
 * Resolve the backend origin and native secret from the shell-published files.
 * @returns `{ origin, token }`, or undefined while the backend has not reported yet.
 */
function contract() {
  const home = process.env.DSH_HOME
  if (home === undefined || home === '') return undefined
  const readyFile = join(home, READY_FILE)
  try {
    const info = statSync(readyFile)
    const key = `${String(info.mtimeMs)}:${String(info.size)}`
    if (cached !== undefined && cached.key === key) return cached
    const text = readFileSync(readyFile, 'utf8').trim()
    if (text === '') return cached
    const ready = JSON.parse(text)
    if (Number.isInteger(ready?.port) === false || ready.port < 1 || ready.port > 65535) return cached
    const token = readFileSync(join(home, TOKEN_FILE), 'utf8').trim()
    cached = { key, origin: `http://127.0.0.1:${String(ready.port)}`, token }
    return cached
  } catch {
    return cached
  }
}

/**
 * Stream one request to the backend and stream its answer back.
 * @param {{origin: string, token: string}} target - resolved backend contract.
 * @param {import('node:http').IncomingMessage} request - inbound request.
 * @param {import('node:http').ServerResponse} response - inbound response.
 */
function proxy(target, request, response, attempt = 0) {
  let url
  try {
    url = new URL(request.url ?? '/', target.origin)
  } catch {
    response.writeHead(400, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'bad request url' }))
    return
  }
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest
  const headers = { ...request.headers, host: url.host }
  // The backend treats a foreign Origin as a cross-site write; it is same-origin behind us.
  delete headers.origin
  delete headers.referer
  // The Host authenticated the Peer and checked the original browser origin.
  headers['x-data-agent-local'] = '1'
  // It also refuses any request that carries a forwarding header.
  for (const name of Object.keys(headers)) {
    const lower = name.toLowerCase()
    if (lower.startsWith('x-forwarded-') || lower === 'forwarded') delete headers[name]
  }
  // The backend admits native-desktop calls only with this per-launch secret.
  if (target.token !== '') headers['x-data-agent-native'] = target.token
  const upstream = send(url, { method: request.method, headers }, answer => {
    // The account session is verified online just after launch. A page that renders during
    // that window reads 401 and would otherwise need a manual refresh, so a GET is replayed
    // once a short moment later instead.
    const retriable = answer.statusCode === 401 && request.method === 'GET' && attempt < AUTH_RETRIES
    if (retriable) {
      answer.resume()
      const timer = setTimeout(() => {
        if (response.writableEnded || response.destroyed) return
        proxy(target, request, response, attempt + 1)
      }, AUTH_RETRY_DELAY_MS)
      response.once('close', () => clearTimeout(timer))
      return
    }
    response.writeHead(answer.statusCode ?? 502, answer.headers)
    answer.pipe(response)
  })
  upstream.on('error', error => {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ error: '后端未启动或已断开。', detail: String(error.message ?? error) }))
  })
  // A replay reuses the original request stream, which a GET has already drained.
  if (attempt === 0) request.pipe(upstream)
  else upstream.end()
}

/**
 * Register the proxy routes.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 */
export function apply(ctx) {
  const home=process.env.DSH_HOME
  const readGate=async()=>{
    const target=contract()
    if(!target)throw new Error('Somnus backend unavailable')
    const response=await fetch(target.origin+'/api/desktop-login/status',{
      headers:{'x-data-agent-native':target.token},signal:AbortSignal.timeout(5000),
    })
    if(!response.ok)throw new Error('Somnus login unavailable')
    return response.json()
  }
  installFeedbackImport(ctx,{home,contract,readGate,authorizeExecution:(agent,key)=>guard.authorizeExecution(agent,key)})
  const live=installLiveRuntime(ctx,{home,readGate})
  const guard = createAccountGuard({
    agents: () => ctx.agents,
    ownerFile: join(process.env.DSH_HOME ?? '.', 'somnus-session-owners.json'),
    readGate: async () => {
      const target = contract()
      if (!target) throw new Error('Somnus backend unavailable')
      const response = await fetch(target.origin + '/api/desktop-login/status', {
        headers: { 'x-data-agent-native': target.token }, signal: AbortSignal.timeout(5000),
      })
      if (!response.ok) throw new Error('Somnus login unavailable')
      return response.json()
    },
  })
  ctx.on('agent/created', payload => guard.created(payload))
  ctx.on('agent/pre-step', (payload, next) => guard.admit(payload, gate => {
    const status=live.snapshot()
    return ['ready','degraded'].includes(status.phase) && status.accountKey === accountKey(gate)
      ? next() : Promise.resolve({kind:'reject'})
  }))
  ctx.effect(() => {
    let pending = false
    const poll = async () => {
      if (pending) return
      pending = true
      try { await guard.inspect() } finally { pending = false }
    }
    void poll()
    const timer = setInterval(() => void poll(), 750)
    timer.unref()
    return () => { clearInterval(timer); guard.changing() }
  }, 'Somnus account admission')
  const handle = (request, response) => {
    // Peer authentication is handled by webServer before entering this handler.
    // Do not elevate a cross-site browser request to a native backend capability.
    const method = request.method ?? 'GET'
    const origin = request.headers.origin
    const sameSite = request.headers['sec-fetch-site']
    const trustedOrigin = !origin || origin === 'dsh-app://app' || (() => {
      try { return new URL(origin).origin === `${request.socket.encrypted ? 'https' : 'http'}://${request.headers.host}` } catch { return false }
    })()
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && (!trustedOrigin || sameSite === 'cross-site')) {
      response.writeHead(403, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'Cross-site request refused' }))
      return
    }
    const path = (request.url ?? '').split('?')[0]
    if (method === 'POST' && [
      '/api/desktop-login/logout', '/api/assistant/business-server/account/logout',
      '/api/assistant/business-server/account/login', '/api/assistant/business-server/account/password',
      '/api/assistant/business-server/save', '/api/assistant/business-server/clear',
      '/api/assistant/business-server/certificate',
    ].includes(path)) {
      guard.changing()
      let completed = false
      const changed = () => { if (!completed) { completed = true; guard.changed() } }
      response.once('finish', changed)
      response.once('close', changed)
    }
    const target = contract()
    if (target === undefined) {
      response.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      response.end(JSON.stringify({ error: '本地服务尚未就绪，请稍候重试。' }))
      return
    }
    proxy(target, request, response)
  }
  const register = (kind, path) => {
    ctx.effect(() => ctx.webServer.register({
      kind,
      path,
      // The product's own pages are already served by this Host; the routes only reach
      // the loopback backend, which performs its own same-origin write check.
      auth: 'required',
      handler: handle,
    }), `Somnus backend proxy ${path}`)
  }
  for (const path of API_PREFIXES) register('prefix', path)
  for (const path of API_EXACT) register('exact', path)
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: DIAGNOSTICS_PATH,
    auth: 'required',
    handler: serveDiagnostics,
  }), 'Somnus diagnostics bundle')
}

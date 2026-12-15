import { activeFetch, markFetchLayer, retireFetchLayer } from './fetch-layer.mjs'
/** Same-origin compatibility API; never exports native credentials. */
const BRIDGE = Symbol.for('somnus.api.bridge')
const PREFIXES = ['/api/workbench', '/api/dashboard', '/api/assistant', '/api/desktop-login',
  '/api/expert', '/api/remote-data', '/api/sql', '/api/deep-analysis', '/api/plugins']
export const accountChangingEvent = 'somnus:account-changing'
export const accountChangedEvent = 'somnus:account-changed'
export function isAccountMutation(path, method = 'GET') {
  return method.toUpperCase() === 'POST' && [
    '/api/desktop-login/logout', '/api/assistant/business-server/account/logout',
    '/api/assistant/business-server/account/login', '/api/assistant/business-server/account/password',
    '/api/assistant/business-server/save', '/api/assistant/business-server/certificate',
    '/api/assistant/business-server/clear',
  ].includes(path)
}
export function apiPath(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || /[\\#]/u.test(path)) throw new Error('Invalid Somnus API path')
  const parsed = new URL(path, 'https://somnus.invalid')
  if (parsed.pathname !== path.split('?')[0]) throw new Error('Invalid Somnus API path')
  if (parsed.pathname !== '/api/health' && !PREFIXES.some(prefix => parsed.pathname === prefix || parsed.pathname.startsWith(prefix + '/'))) throw new Error('Unsupported Somnus API path')
  return parsed.pathname + parsed.search
}
export function gateKey(gate) {
  return gate?.authenticated === true && typeof gate.instance_id === 'string' && /^[a-f0-9]{32}$/u.test(gate.instance_id)
    && Number.isSafeInteger(gate.generation) && gate.generation >= 0
    && typeof gate.account_scope === 'string' && /^[a-f0-9]{64}$/u.test(gate.account_scope)
    ? `${gate.instance_id}:${gate.generation}:${gate.account_scope}` : ''
}
export function installClientApi(target) {
  const previous = target.somnusApi
  const originalFetch = target.fetch
  const fetchApi = (input, init) => activeFetch(originalFetch).call(target, input, init)
  let active = true
  const wrapped = (input, init) => {
    if (!active) return fetchApi(input, init)
    let url
    try { url = new URL(typeof input === 'string' ? input : input.url ?? String(input), target.location.href) } catch { /* fetch reports invalid input */ }
    const method = init?.method ?? input?.method ?? 'GET'
    if (url && !url.username && !url.password && url.protocol === new URL(target.location.href).protocol && url.host === new URL(target.location.href).host && isAccountMutation(url.pathname, method)) {
      target.__somnusAccountMutations = (target.__somnusAccountMutations ?? 0) + 1
      target.dispatchEvent(new target.Event(accountChangingEvent))
      return Promise.resolve().then(() => fetchApi(input, init)).finally(() => {
        target.__somnusAccountMutations = Math.max(0, target.__somnusAccountMutations - 1)
        if (active) target.dispatchEvent(new target.Event(accountChangedEvent))
      })
    }
    return fetchApi(input, init)
  }
  const layer = markFetchLayer(wrapped, originalFetch)
  target.fetch = wrapped
  const bridge = {
    origin: async () => {
      const url = new URL(target.location.href)
      return url.origin === 'null' ? `${url.protocol}//${url.host}` : url.origin
    },
    async request(path, init = {}) {
      const response = await activeFetch(target.fetch).call(target, apiPath(path), { ...init, cache: 'no-store' })
      return { status: response.status, headers: Object.fromEntries(response.headers), body: await response.arrayBuffer() }
    },
  }
  Object.defineProperty(bridge, BRIDGE, { value: { previous, active: () => active } })
  target.somnusApi = bridge
  return () => {
    active = false
    if (target.somnusApi === bridge) {
      let restore = previous
      while (restore?.[BRIDGE] && !restore[BRIDGE].active()) restore = restore[BRIDGE].previous
      if (restore === undefined) delete target.somnusApi
      else target.somnusApi = restore
    }
    retireFetchLayer(target, wrapped, layer)
  }
}

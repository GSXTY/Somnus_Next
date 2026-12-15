import { setTimeout as delay } from 'node:timers/promises'
/**
 * Hands the product's data tools to the Host as MCP servers.
 *
 * The Python backend serves an MCP endpoint per data server — `database`,
 * `text-to-sql`, `feedback-records` — but only behind a per-launch runtime lease.
 * Without this step the agent has no data tool at all and falls back to searching
 * the disk for CSV files, which is both slow and wrong.
 *
 * The lease id changes on every launch, so the rows are rewritten each start. They
 * live in a marked block of the Profile patch: anything outside the markers belongs
 * to the user and is left untouched.
 */
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { atomicJson } from './private-files.ts'
import { join } from 'node:path'
import { BACKEND_READY_FILE, BACKEND_TOKEN_FILE } from './somnus-backend.ts'

/** Marks the generated block so it can be replaced without touching user rows. */
const BLOCK_START = '# >>> somnus-data-mcp (generated at launch; do not edit)'
const BLOCK_END = '# <<< somnus-data-mcp'

/** The DSH plugin that speaks MCP to a remote endpoint. */
const MCP_CLIENT = '@deepseek-ai/dsh-mcp-client'

/** Data server id to the environment variable carrying its token. */
const DATA_TOKENS = new Map([
  ['database', 'DSH_SOMNUS_NEXT_DATABASE_TOKEN'],
  ['text-to-sql', 'DSH_SOMNUS_NEXT_TEXT_TO_SQL_TOKEN'],
  ['feedback-records', 'DSH_SOMNUS_NEXT_FEEDBACK_RECORDS_TOKEN'],
  ['team-feedback', 'DSH_SOMNUS_NEXT_TEAM_FEEDBACK_TOKEN'],
])

/** How long to wait for the backend to publish its port. */
const READY_TIMEOUT_MS = 60_000
/** How often that file is re-read. */
const READY_POLL_MS = 250
/** How long the backend may keep refusing the lease while it finishes starting. */
const LEASE_TIMEOUT_MS = 20_000
/** Gap between lease attempts. */
const LEASE_RETRY_MS = 1000
/** How long the account may take to become usable before this launch gives up. */
const LOGIN_TIMEOUT_MS = 10 * 60_000
/** How often the account state is re-read while waiting. */
const LOGIN_POLL_MS = 2000

/** One entry of the lease. */
export interface RuntimeLease {
  id: string
  data_servers?: { id?: string, token?: string }[]
  detection?: { version?: number, token?: string }
}

export interface SomnusHostAdapterOptions {
  /** DSH home holding the backend contract files. */
  home: string
  /** The selected Profile's `cordis.patch.yml`. */
  patchFile: string
  /** Live Host contract: capabilities stay private and never become Loader entries. */
  liveFile?: string
  accountKey?: string
  signal?: AbortSignal
  /** Records a status line; never a runtime failure, which would trip recovery. */
  log: (message: string) => void
}

/**
 * Read the backend origin the backend published when it started listening.
 * @param home - DSH home.
 * @returns the origin, or undefined while it is still starting.
 */
function readOrigin(home: string): string | undefined {
  try {
    const value = JSON.parse(readFileSync(join(home, BACKEND_READY_FILE), 'utf8')) as { port?: unknown }
    return typeof value.port === 'number' ? `http://127.0.0.1:${String(value.port)}` : undefined
  } catch {
    return undefined
  }
}

/**
 * Wait for the backend to announce itself and then answer an HTTP request.
 *
 * The ready file can outlive the process that wrote it when a launch is interrupted, and a
 * port that nothing listens on makes the MCP client hang on connect instead of failing, which
 * blocks Host start-up. Probing `/api/health` proves the origin is the live backend.
 * @param home - DSH home.
 * @returns a listening origin, or undefined when none answered.
 */
async function waitForOrigin(home: string, signal?: AbortSignal): Promise<string | undefined> {
  const deadline = Date.now() + READY_TIMEOUT_MS
  for (;;) {
    if (signal?.aborted) return undefined
    const origin = readOrigin(home)
    if (origin !== undefined) {
      try {
        const response = await fetch(`${origin}/api/health`, {
          cache: 'no-store',
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(3000)]) : AbortSignal.timeout(3000),
        })
        if (response.ok) return origin
      } catch {
        // The port is published but not serving yet; keep waiting for it.
      }
    }
    if (Date.now() >= deadline) return undefined
    try { await delay(READY_POLL_MS, undefined, { signal }) } catch { return undefined }
  }
}

/**
 * Ask the backend for this launch's data-server lease.
 *
 * The backend publishes its port before its assistant routes are ready, so a first
 * request can be refused while it is still starting. Retry until it answers or the
 * wait expires.
 * @param origin - backend origin.
 * @param token - the per-launch native secret.
 * @returns the lease, or undefined when the backend kept refusing.
 */
async function requestLease(origin: string, token: string, signal?: AbortSignal): Promise<RuntimeLease | undefined> {
  const deadline = Date.now() + LEASE_TIMEOUT_MS
  for (;;) {
    if (signal?.aborted) return undefined
    try {
      const response = await fetch(`${origin}/api/assistant/dsh-next-runtime`, {
        method: 'POST',
        headers: { 'X-Data-Agent-Native': token },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
      })
      if (response.ok) {
        const lease = await response.json() as RuntimeLease
        if (typeof lease.id === 'string' && /^[a-f0-9]{32}$/u.test(lease.id)) return lease
      }
    } catch {
      // A refused connection and a timeout both mean "not ready yet".
    }
    if (Date.now() >= deadline) return undefined
    try { await delay(LEASE_RETRY_MS, undefined, { signal }) } catch { return undefined }
  }
}

/**
 * Build the patch rows that attach every data server as an MCP client.
 *
 * The URL has to be a literal: the patch loader evaluates `!!js` only for header values,
 * and an expression in `url` reaches the MCP client as garbage (`Invalid URL`). The lease
 * therefore changes the block on every launch, and the Host is restarted to read it —
 * which happens while the login gate still covers the window.
 * @param lease - runtime lease returned by the backend.
 * @param origin - backend origin.
 * @returns YAML lines for the generated block, plus the environment they read.
 */
export function leaseRows(lease: RuntimeLease, origin: string): { rows: string[], env: Map<string, string> } {
  const rows = ['- insert:']
  const env = new Map<string, string>()
  env.set('SOMNUS_MCP_ORIGIN', origin)
  env.set('SOMNUS_MCP_LEASE', lease.id)
  const base = `${origin}/api/assistant/dsh-next-runtime/${lease.id}/mcp`
  for (const server of lease.data_servers ?? []) {
    const id = server.id
    const token = server.token
    if (typeof id !== 'string' || typeof token !== 'string' || !/^[a-f0-9]{64}$/u.test(token)) continue
    const variable = DATA_TOKENS.get(id)
    if (variable === undefined) continue
    env.set(variable, token)
    rows.push(
      `    - id: somnus-${id}`,
      `      name: '${MCP_CLIENT}'`,
      '      config:',
      '        transport: streamable-http',
      `        serverName: ${id}`,
      `        url: ${JSON.stringify(`${base}/${id}`)}`,
      // Fail fast on a dead endpoint, but leave room for a server whose own start-up talks
      // to the business server first: `feedback-records` builds its snapshot on connect.
      '        startupTimeoutMs: 30000',
      '        failOnStartupError: false',
      '        headers:',
      `          Authorization: !!js ${JSON.stringify(`'Bearer ' + process.env.${variable}`)}`,
    )
  }
  if (lease.detection !== undefined) {
    if (lease.detection.version !== 1 || !/^[a-f0-9]{64}$/u.test(lease.detection.token ?? '')) {
      throw new Error('Invalid Somnus detection capability')
    }
    env.set('DSH_SOMNUS_DETECTION_ENDPOINT', `${origin}/api/assistant/dsh-next-runtime/${lease.id}/detection`)
    env.set('DSH_SOMNUS_DETECTION_TOKEN', lease.detection.token!)
    rows.push('    - id: somnus-respiratory-detection', "      name: '@local/somnus-detection'")
  }
  return { rows, env }
}

/**
 * Replace the generated block in a patch file, keeping every other line.
 * @param patchFile - the Profile patch.
 * @param block - replacement block body.
 * @returns whether the file content actually changed.
 */
function writeBlock(patchFile: string, block: string): boolean {
  let existing = ''
  try {
    existing = readFileSync(patchFile, 'utf8')
  } catch {
    // A profile without a patch file simply gets one.
  }
  const start = existing.indexOf(BLOCK_START)
  const end = existing.indexOf(BLOCK_END)
  const rawHead = start >= 0 && end > start ? existing.slice(0, start) : existing
  // A fresh profile seeds the file with comments and an empty array marker (`[]`). Our
  // block is itself the array, so the marker has to go: left in place it makes the file
  // two top-level documents and the Host refuses to parse it.
  const head = rawHead.split('\n').filter(line => line.trim() !== '[]').join('\n')
  const tail = start >= 0 && end > start ? existing.slice(end + BLOCK_END.length) : ''
  const separator = head === '' || head.endsWith('\n') ? '' : '\n'
  const generated = `${BLOCK_START}\n${block}${block.endsWith('\n') ? '' : '\n'}${BLOCK_END}\n`
  const next = `${head}${separator}${generated}${tail.replace(/^\n+/u, '')}`
  // Trailing whitespace is what differed between an untouched file and one this rewrote,
  // so both sides are compared without it; otherwise every other launch would look like a
  // change and restart the Host for nothing.
  if (next.trimEnd() === existing.trimEnd()) return false
  writeFileSync(patchFile, next)
  return true
}

/** Remove only generated product connections before an unauthenticated Host starts. */
export function clearSomnusDataTools(options: Pick<SomnusHostAdapterOptions, 'patchFile' | 'log'>): void {
  for (const key of [...DATA_TOKENS.values(), 'SOMNUS_MCP_ORIGIN', 'SOMNUS_MCP_LEASE',
    'DSH_SOMNUS_DETECTION_ENDPOINT', 'DSH_SOMNUS_DETECTION_TOKEN']) delete process.env[key]
  try {
    const existing = readFileSync(options.patchFile, 'utf8')
    if (existing.includes(BLOCK_START) && existing.includes(BLOCK_END)) writeBlock(options.patchFile, '')
  } catch { /* A profile without generated rows needs no cleanup. */ }
}

/** What the shell needs to know after publishing the data tools. */
export interface SomnusDataToolsResult {
  /** The Profile patch changed, so the Host must read it again. */
  changed: boolean
  /** How many data servers were attached. */
  servers: number
  leaseId?: string
  /** Revoke backend capability before stopping or switching the account/Host. */
  dispose: () => Promise<void>
}

/**
 * Wait until the backend considers the account signed in.
 *
 * The lease route sits behind the account gate, so it only answers after the user has
 * signed in. The status route itself is public, which is what makes this wait possible
 * without disturbing the window.
 * @param origin - backend origin.
 * @returns whether the account became usable within the wait.
 */
async function waitForLogin(origin: string): Promise<boolean> {
  const deadline = Date.now() + LOGIN_TIMEOUT_MS
  for (;;) {
    try {
      const response = await fetch(`${origin}/api/desktop-login/status`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      })
      if (response.ok) {
        const gate = await response.json() as { authenticated?: boolean }
        if (gate.authenticated === true) return true
      }
    } catch {
      // A restarting backend looks the same as a signed-out one here.
    }
    if (Date.now() >= deadline) return false
    await new Promise(resolve => setTimeout(resolve, LOGIN_POLL_MS))
  }
}

/**
 * Ask a server how many tools it offers, so a silent failure is visible in the log.
 *
 * The MCP client registers no tools when its handshake fails, and that shows up only as a
 * missing tool in a chat session — which reads like a product bug rather than a connection
 * problem. Probing here names the server and the reason at start-up.
 * @param url - the server's MCP endpoint.
 * @param token - that server's bearer token.
 * @returns the tool count, or an error description.
 */
async function probeTools(url: string, token: string): Promise<string> {
  try {
    // Both calls are needed to mirror the client: some servers only list tools after
    // taking the initialized notification.
    await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'somnus-shell', version: '1' } } }),
      signal: AbortSignal.timeout(15_000),
    })
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) return `HTTP ${String(response.status)}`
    const body = await response.json() as { result?: { tools?: unknown[] }, error?: { message?: string } }
    if (body.error !== undefined) return `error: ${String(body.error.message)}`
    return `${String(body.result?.tools?.length ?? 0)} tool(s)`
  } catch (error) {
    return `probe failed: ${String((error as Error).message ?? error)}`
  }
}

/**
 * Publish this launch's data servers to the Host as MCP clients.
 *
 * Runs before the Host starts: it reads the Profile patch once at boot, and the tokens
 * have to be in this process's environment when the Host is spawned.
 * @param options - DSH home, Profile patch path and a reporter.
 * @returns whether any data server was attached.
 */
export async function prepareSomnusDataTools(options: SomnusHostAdapterOptions): Promise<SomnusDataToolsResult> {
  const skipped: SomnusDataToolsResult = { changed: false, servers: 0, dispose: async () => {} }
  const origin = await waitForOrigin(options.home, options.signal)
  if (origin === undefined) {
    options.log('Data tools skipped: the backend never published its port')
    return skipped
  }
  let token: string
  try {
    token = readFileSync(join(options.home, BACKEND_TOKEN_FILE), 'utf8').trim()
  } catch {
    options.log('Data tools skipped: the native token file is missing')
    return skipped
  }
  const lease = await requestLease(origin, token, options.signal)
  if (lease === undefined) {
    options.log('Data tools skipped: the backend refused the runtime lease')
    return skipped
  }
  let disposal: Promise<void> | undefined
  const releaseLease = () => disposal ??= (async () => {
    try {
      const response = await fetch(`${origin}/api/assistant/dsh-next-runtime/${lease.id}`, {
        method: 'DELETE', headers: { 'X-Data-Agent-Native': token }, signal: AbortSignal.timeout(3000),
      })
      if (!response.ok && response.status !== 404) options.log(`Data tools revocation refused (${response.status})`)
    } catch { options.log('Data tools revocation could not reach the backend') }
  })()
  if (options.signal?.aborted) { await releaseLease(); return skipped }
  if (options.liveFile !== undefined) {
    if (!options.accountKey || !/^[a-f0-9]{32}:\d+:[a-f0-9]{64}$/u.test(options.accountKey)) {
      await releaseLease()
      throw new Error('Invalid verified Somnus account identity')
    }
    const dataServers = (lease.data_servers ?? []).filter(server => typeof server.id === 'string' && DATA_TOKENS.has(server.id)
      && typeof server.token === 'string' && /^[a-f0-9]{64}$/u.test(server.token))
    if (dataServers.length === 0 || lease.detection?.version !== 1 || !/^[a-f0-9]{64}$/u.test(lease.detection.token ?? '')) {
      await releaseLease()
      throw new Error('Somnus runtime lease did not contain the required capabilities')
    }
    // No duplicate tools/list probes. The live MCP child fibers perform their own
    // initial handshake concurrently and publish readiness only after it settles.
    atomicJson(options.liveFile, { schema: 1, accountKey: options.accountKey, origin,
      lease: { id: lease.id, data_servers: dataServers, detection: lease.detection } })
    return { changed: true, servers: dataServers.length + 1, leaseId: lease.id, dispose: async () => {
      await releaseLease()
      try {
        const current = JSON.parse(readFileSync(options.liveFile!, 'utf8')) as { lease?: { id?: string } }
        if (current.lease?.id === lease.id) rmSync(options.liveFile!, { force: true })
      } catch { /* A newer contract or an already-removed one must be retained. */ }
    } }
  }
  let built: ReturnType<typeof leaseRows>
  try { built = leaseRows(lease, origin) } catch (error) { await releaseLease(); throw error }
  const { rows, env } = built
  const servers = [...env.keys()].filter(name => name.startsWith('DSH_SOMNUS_NEXT_')).length
  if (servers === 0) {
    options.log('Data tools skipped: the lease carried no usable data server')
    await releaseLease()
    return skipped
  }
  // The Host inherits this environment whenever it is spawned.
  for (const [name, value] of env) process.env[name] = value
  for (const server of lease.data_servers ?? []) {
    if (typeof server.id !== 'string' || typeof server.token !== 'string') continue
    if (!DATA_TOKENS.has(server.id)) continue
    const url = `${origin}/api/assistant/dsh-next-runtime/${lease.id}/mcp/${server.id}`
    options.log(`Data tools ${server.id}: ${await probeTools(url, server.token)}`)
  }
  let changed: boolean
  try {
    changed = writeBlock(options.patchFile, `${rows.join('\n')}\n`)
  } catch (error) {
    options.log(`Data tools skipped: ${String(error)}`)
    await releaseLease()
    for (const [name, value] of env) if (process.env[name] === value) delete process.env[name]
    return skipped
  }
  options.log(`Data tools attached: ${String(servers)} MCP server(s)${changed ? ', profile updated' : ''}`)
  return { changed, servers, leaseId: lease.id, dispose: async () => {
    await releaseLease()
    for (const [name, value] of env) if (process.env[name] === value) delete process.env[name]
    // Keep all user-authored rows intact; only remove our exact generated lease block.
    try {
      const current = readFileSync(options.patchFile, 'utf8')
      if (current.includes(`/dsh-next-runtime/${lease.id}/`)) writeBlock(options.patchFile, '')
    } catch { options.log('Data tools profile cleanup could not complete') }
  } }
}

import { accountKey } from './runtime-tools.mjs'
/** Account admission for the DSH agent loop, independent of the login renderer. */
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export const gateIdentity = accountKey
export function createAccountGuard({ readGate, agents, ownerFile, persist = true }) {
  let owners = Object.create(null)
  try { owners = Object.assign(Object.create(null), JSON.parse(readFileSync(ownerFile, 'utf8'))) } catch {}
  let identity = ''
  let observed = false
  let mutationsInFlight = 0
  let blocked = true
  let mutation = 0
  let inspection
  const sources = new WeakMap()
  const turns = new WeakMap()
  const cancelAll = () => {
    for (const agent of agents()?.list() ?? []) {
      try { agent.cancel({ kind: 'user' }) } catch { /* one cancellation cannot leave others running */ }
    }
  }
  const changing = () => { mutation += 1; mutationsInFlight += 1; blocked = true; cancelAll() }
  const changed = () => { mutationsInFlight = Math.max(0, mutationsInFlight - 1) }
  const observe = gate => {
    const next = gateIdentity(gate)
    if (!next || (observed && next !== identity)) cancelAll()
    observed = true
    identity = next
    blocked = mutationsInFlight > 0 || !next
    return next
  }
  const inspect = () => {
    const epoch = mutation
    if (inspection?.epoch === epoch) return inspection.promise
    const promise = (async () => {
      try {
        const gate = await readGate()
        if (epoch !== mutation) return undefined
        observe(gate)
        return gate
      } catch { if (epoch === mutation) observe(undefined); return undefined }
    })()
    const current = { epoch, promise }
    inspection = current
    void promise.finally(() => { if (inspection === current) inspection = undefined })
    return promise
  }
  const remember = (id, scope) => {
    owners[id] = scope
    if (!persist) return
    mkdirSync(dirname(ownerFile), { recursive: true })
    const temporary = ownerFile + '.pending'
    writeFileSync(temporary, JSON.stringify(owners), { mode: 0o600 })
    renameSync(temporary, ownerFile)
  }
  return {
    changing, changed, inspect,
    authorizeExecution(agent, key) {
      return !blocked && !!key && key === identity && turns.get(agent)?.identity === key
        && owners[agent?.id] === key.split(':').at(-1)
    },
    created({ agent, source }) { sources.set(agent, source) },
    async admit({ agent, turn }, next) {
      const epoch = mutation
      const gate = await inspect()
      const current = gateIdentity(gate)
      const previous = turns.get(agent)
      if (blocked || epoch !== mutation || !current || (previous?.turn === turn && previous.identity !== current)) {
        agent.cancel({ kind: 'user' })
        throw new Error('Somnus 账号已变化或尚未验证，请登录后新建会话。')
      }
      const owner = owners[agent.id]
      if ((owner && owner !== gate.account_scope) || (!owner && sources.get(agent) !== 'startup')) {
        agent.cancel({ kind: 'user' })
        throw new Error('此历史会话不属于当前账号或归属尚未确认，请新建会话；历史记录已保留。')
      }
      if (!owner) remember(agent.id, gate.account_scope)
      turns.set(agent, { turn, identity: current })
      return next(gate)
    },
  }
}

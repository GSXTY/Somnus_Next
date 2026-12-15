/** Native lease upkeep is independent of the renderer/Host event loop. Backend status remains authoritative. */
import type { SomnusGate } from './somnus-account-lifecycle.ts'
export interface NativeLoginGate extends SomnusGate {
  reason?: string
  valid_for_seconds?: number
  next_retry_at?: number | null
  retryable?: boolean
  verifying?: boolean
}
export function createSomnusLoginRenewal(options: {
  readStatus(): Promise<NativeLoginGate | undefined>
  verify(): Promise<NativeLoginGate | undefined>
  now?: () => number
  onInitialVerification?(gate: NativeLoginGate | undefined): void
}) {
  const now = options.now ?? Date.now
  const observed = new Set<string>()
  let attempted: { key: string, at: number } | undefined
  let pending: Promise<NativeLoginGate | undefined> | undefined
  const status = async () => { try { return await options.readStatus() } catch { return undefined } }
  return {
    read(): Promise<NativeLoginGate | undefined> {
      if (pending) return pending
      const run = async () => {
        const gate = await status()
        if (!gate || !/^[a-f0-9]{32}$/u.test(gate.instance_id ?? '')) return gate
        const instance = gate.instance_id!
        const first = !observed.has(instance)
        if (gate.authenticated === true) observed.add(instance)
        const initial = first && gate.authenticated !== true && ['login_required', 'verification_required'].includes(gate.reason ?? 'login_required')
        const expiresSoon = gate.authenticated === true && typeof gate.valid_for_seconds === 'number' && gate.valid_for_seconds < 30
        const retryable = gate.retryable === true
        const needsProof = gate.authenticated !== true && gate.reason === 'verification_required'
        const key = `${instance}:${String(gate.generation)}`
        const due = Math.max((gate.next_retry_at ?? 0) * 1000, (attempted?.key === key ? attempted.at : -Infinity) + 15000)
        if (gate.verifying || gate.reason === 'authentication_changing' || !(initial || expiresSoon || retryable || needsProof) || now() < due) return gate
        attempted = { key, at: now() }
        if (initial) observed.add(instance)
        // This is only the authentication endpoint. No business mutation is retried.
        try { await options.verify() } catch { /* A fresh status decides whether backend grace remains valid. */ }
        const current = await status()
        if (initial) { try { options.onInitialVerification?.(current) } catch { /* Diagnostics do not change authorization. */ } }
        return current
      }
      const operation = run().finally(() => { if (pending === operation) pending = undefined })
      pending = operation
      return operation
    },
  }
}

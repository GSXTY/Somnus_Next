/** Rebind product tools after verified identity changes; never stop the login Host on logout. */
export interface SomnusGate {
  authenticated?: boolean
  generation?: number
  instance_id?: string
  account_scope?: string
}
export function somnusAccountKey(gate: SomnusGate | undefined): string {
  return gate?.authenticated === true && /^[a-f0-9]{32}$/u.test(gate.instance_id ?? '')
    && Number.isSafeInteger(gate.generation) && (gate.generation ?? -1) >= 0 && /^[a-f0-9]{64}$/u.test(gate.account_scope ?? '')
    ? `${gate.instance_id}:${String(gate.generation)}:${gate.account_scope}` : ''
}
export function createSomnusAccountLifecycle(options: {
  readGate(): Promise<SomnusGate | undefined>
  profile(): string
  ready(): boolean
  bind(accountKey: string): Promise<boolean>
  revoke(): Promise<void>
}) {
  let current = ''
  let pending: Promise<void> | undefined
  let disposal: Promise<void> | undefined
  let disposed = false
  return {
    tick(): Promise<void> {
      if (disposed) return Promise.resolve()
      if (pending) return pending
      const run = async () => {
        const key = somnusAccountKey(await options.readGate())
        if (disposed) return
        if (!key) {
          if (current) await options.revoke()
          current = ''
          return
        }
        const target = `${options.profile()}:${key}`
        if (target === current || !options.ready()) return
        current = ''
        await options.revoke()
        if (disposed) return
        if (!await options.bind(key)) return
        // Logging out while the Host was rebuilding must not publish a stale binding.
        if (disposed || somnusAccountKey(await options.readGate()) !== key) {
          await options.revoke()
          current = ''
          return
        }
        current = target
      }
      const operation = run().finally(() => { if (pending === operation) pending = undefined })
      pending = operation
      return operation
    },
    dispose(): Promise<void> {
      disposed = true
      disposal ??= (async () => { await pending?.catch(() => {}); await options.revoke() })()
      return disposal
    },
  }
}

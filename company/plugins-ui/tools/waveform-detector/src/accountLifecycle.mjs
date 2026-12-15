/** Account-bound cancellation affects UI requests only, never submitted Detector processes. */
export function createDetectionAccountLifecycle(target) {
  let epoch = 0, lineage = 0, scope, key, controller = new AbortController(), blocked = false
  const listeners = new Set()
  function readKey() {
    if (blocked) return undefined
    const state = target?.__somnusGateState
    if (state) return state.phase === 'ready' && state.accountKey ? state.accountKey : undefined
    // Compatibility for headless fixtures/standalone consumers without the account gate.
    try { return target?.sessionStorage?.getItem('somnus-account-scope') || undefined } catch { return undefined }
  }
  function snapshot() { return { epoch, lineage, key, scope, signal: controller.signal,
    accountChanged: blocked || target?.__somnusGateState?.accountChanged === true || target?.__somnusGateState?.phase === 'login' } }
  function sync(force = false) {
    const next = readKey()
    const nextScope = target?.__somnusGateState?.accountScope || (next ? next : scope)
    const scopeChanged = nextScope !== scope
    if (scopeChanged || force) { lineage += 1; scope = nextScope }
    if (next !== key || force || scopeChanged) {
      key = next; epoch += 1
      controller.abort(); controller = new AbortController()
      for (const listener of listeners) listener(snapshot())
    }
  }
  const gate = () => { blocked = false; sync() }
  const changing = () => { blocked = true; sync(true) }
  target?.addEventListener?.('somnus:gate-state', gate)
  target?.addEventListener?.('somnus:account-changing', changing)
  sync()
  return {
    capture() { sync(); return snapshot() },
    current(owner) { sync(); return Boolean(owner?.key) && owner.epoch === epoch && owner.lineage === lineage && owner.key === key && !owner.signal.aborted },
    sameAccount(owner) { sync(); return Boolean(owner?.scope) && owner.scope === scope && owner.lineage === lineage && !snapshot().accountChanged },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    dispose() { controller.abort(); target?.removeEventListener?.('somnus:gate-state', gate); target?.removeEventListener?.('somnus:account-changing', changing); listeners.clear() },
  }
}
export const detectionAccount = createDetectionAccountLifecycle(typeof window === 'undefined' ? undefined : window)

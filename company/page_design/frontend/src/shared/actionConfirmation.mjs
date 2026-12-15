/** One owner-bound user intent; retries are explicit and each attempt has its own lifetime. */
export function createActionConfirmationController({ target, onState }) {
  const DEFAULT_TIMEOUT_MS = 45000
  let current, disposed = false, epoch = 0

  function gateSnapshot() {
    const state = target.__somnusGateState
    return {
      present: state != null,
      ready: state == null || state.phase === 'ready' && !state.accountChanged,
      key: state?.accountKey,
      scope: state?.accountScope,
    }
  }
  function gateMatches(item) {
    const next = gateSnapshot()
    return next.ready && !(target.__somnusAccountMutations > 0)
      && next.present === item.gate.present && next.key === item.gate.key && next.scope === item.gate.scope
  }
  function owns(item) {
    return !disposed && current === item && epoch === item.epoch && !item.abort.signal.aborted && gateMatches(item)
  }
  function show() {
    onState(current ? { ...current.options, busy: current.busy, error: current.error } : undefined)
  }
  function settle(value) {
    const item = current
    if (!item) return
    current = undefined
    item.abort.abort()
    item.resolve(value)
    show()
  }
  function cancel(force = false) {
    if (!current || current.busy && !force) return
    epoch++
    settle(false)
  }
  const gateChanged = () => { if (current && !gateMatches(current)) cancel(true) }
  const changed = () => cancel(true)
  target.addEventListener('somnus:gate-state', gateChanged)
  for (const event of ['somnus:account-changing', 'somnus:account-changed']) target.addEventListener(event, changed)

  return {
    open(options) {
      if (disposed) return Promise.resolve(false)
      if (current) return current.source === options ? current.promise : Promise.resolve(false)
      const gate = gateSnapshot()
      // A modal must never take focus away from startup/login/recovery surfaces.
      if (!gate.ready || target.__somnusAccountMutations > 0) return Promise.resolve(false)
      let resolve
      const promise = new Promise(answer => { resolve = answer })
      current = { source: options, options: { ...options }, gate, abort: new AbortController(), resolve, promise, epoch: ++epoch, busy: false, error: '', attempt: undefined }
      show()
      return promise
    },
    cancel,
    async confirm() {
      const item = current
      if (!item || item.busy || disposed) return
      if (!owns(item)) { cancel(true); return }
      // Lock before extensible validation as well as before invoking the action.
      item.busy = true
      try {
        if (item.options.validate && !item.options.validate()) {
          item.busy = false
          item.error = '内容或所选记录已更新，请取消后重新确认。'
          show()
          return
        }
      } catch {
        item.busy = false
        item.error = '无法核对当前内容，请取消后重新确认。'
        show()
        return
      }
      if (!owns(item)) return
      const abort = new AbortController()
      const attempt = { abort, active: true }
      item.attempt = attempt
      item.busy = true
      item.error = ''
      const signal = AbortSignal.any([item.abort.signal, abort.signal])
      const isCurrent = () => owns(item) && item.attempt === attempt && attempt.active && !signal.aborted
      let timer, timedOut = false, rejectInterrupted
      const interrupted = new Promise((_, reject) => { rejectInterrupted = reject })
      // show() may synchronously revoke the owner before the action is invoked.
      void interrupted.catch(() => {})
      const interruptedNow = () => rejectInterrupted(signal.reason || new DOMException('操作已取消', 'AbortError'))
      signal.addEventListener('abort', interruptedNow, { once: true })
      const requested = item.options.timeoutMs
      const timeoutMs = Number.isFinite(requested) && requested > 0 ? Math.min(requested, 300000) : DEFAULT_TIMEOUT_MS
      timer = setTimeout(() => {
        timedOut = true
        attempt.active = false
        abort.abort(new DOMException('操作等待超时', 'TimeoutError'))
      }, timeoutMs)
      show()
      try {
        if (!isCurrent()) { if (current === item) cancel(true); return }
        // Invoke synchronously so repeated confirm events cannot start another action.
        const operation = item.options.action?.({ signal, isCurrent })
        await Promise.race([Promise.resolve(operation), interrupted])
        if (isCurrent()) settle(true)
      } catch (error) {
        // A timed-out attempt is no longer current, but its still-live intent keeps
        // an inline error and may be retried only by another explicit user action.
        if (owns(item) && item.attempt === attempt) {
          attempt.active = false
          item.busy = false
          let timeoutMessage = '操作结果尚未确认，等待已超时。请先核对结果，再手动重试。'
          if (timedOut) {
            try {
              const provided = typeof item.options.timeoutMessage === 'function' ? item.options.timeoutMessage() : item.options.timeoutMessage
              if (typeof provided === 'string' && provided.trim()) timeoutMessage = provided
            } catch { /* Error presentation must never trigger or retry a business action. */ }
          }
          item.error = timedOut ? timeoutMessage : error instanceof Error ? error.message : '操作未完成，请核对后重试。'
          show()
        }
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', interruptedNow)
        attempt.active = false
        abort.abort()
        if (item.attempt === attempt) item.attempt = undefined
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      cancel(true)
      target.removeEventListener('somnus:gate-state', gateChanged)
      for (const event of ['somnus:account-changing', 'somnus:account-changed']) target.removeEventListener(event, changed)
    },
  }
}

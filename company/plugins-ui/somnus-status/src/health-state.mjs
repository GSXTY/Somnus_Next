/** Health presentation never owns navigation or authorization. */
export function createHealthPresentation({ now = Date.now, graceMs = 60000 } = {}) {
  const started = now(); let wasUp = false, failureAt
  return (probe, gate) => {
    if (probe === 'up') { wasUp = true; failureAt = undefined; return gate?.phase === 'ready' && gate.degraded ? { visible: true, text: '部分工具暂不可用，请在诊断中查看连接状态。' } : { visible: false } }
    if (gate && gate.phase !== 'ready') return { visible: false } // The gate shows its own bounded startup/error state.
    if (!wasUp && now() - started < graceMs) return { visible: false }
    if (failureAt === undefined) failureAt = now()
    if (wasUp && now() - failureAt < 1500) return { visible: false }
    return { visible: true, text: probe === 'starting' ? '本地服务尚未就绪。请重试；持续失败时请打开设置 → 诊断。' : '本地服务未响应。请重试；持续失败时请打开设置 → 诊断。' }
  }
}

/** Bound the whole diagnostic read, including its body, and cancel the underlying request on disposal or timeout. */
export async function readDiagnosticJson(path, fetch, signal, timeoutMs = 5000) {
  const controller = new AbortController()
  const joined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  let timer, onAbort
  try {
    return await Promise.race([
      Promise.resolve().then(async () => { joined.throwIfAborted(); const response = await fetch(path, { cache: 'no-store', signal: joined }); return response.ok ? response.json() : undefined }),
      new Promise((_, reject) => {
        onAbort = () => reject(Object.assign(new Error('Diagnostic cancelled'), { name: 'AbortError' }))
        if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true })
        timer = setTimeout(() => { controller.abort(); reject(new Error('Diagnostic timed out')) }, timeoutMs)
      }),
    ])
  } catch { return undefined }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); controller.abort() }
}
/** Single owner for read-only health checks. Forced retry replaces, never joins, a stale read. */
export function createHealthMonitor({ read, getGate, onResult, onError = () => {} }) {
  let disposed = false, epoch = 0, pending, control
  const identity = () => { const gate = getGate(); return `${gate?.phase ?? ''}:${gate?.accountKey ?? ''}:${gate?.accountScope ?? ''}` }
  return {
    check(force = false) {
      if (disposed) return Promise.resolve()
      if (pending && !force) return pending
      if (force) { epoch++; control?.abort() }
      const token = epoch, owner = identity(), controller = new AbortController(); control = controller
      const current = () => !disposed && epoch === token && owner === identity() && !controller.signal.aborted
      const task = Promise.resolve().then(() => read(controller.signal)).then(result => { if (current()) onResult(result) }).catch(error => { if (current()) onError(error) }).finally(() => { controller.abort(); if (pending === task) pending = undefined; if (control === controller) control = undefined })
      pending = task
      return task
    },
    invalidate() { epoch++; control?.abort(); pending = undefined },
    dispose() { disposed = true; epoch++; control?.abort(); pending = undefined },
  }
}

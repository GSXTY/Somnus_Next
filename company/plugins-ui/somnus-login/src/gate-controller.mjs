import { gateKey } from './client-api.mjs'
export const gateStateEvent = 'somnus:gate-state'
export const accountReadyEvent = 'somnus:account-ready'
export const serviceRecoveredEvent = 'somnus:service-recovered'
export function publishServiceRecovery(target) {
  if (target.__somnusGateState?.phase !== 'ready') return
  const now = Date.now(); if (target.__somnusRecoveryAt && now - target.__somnusRecoveryAt < 1000) return
  target.__somnusRecoveryAt = now
  target.dispatchEvent(new target.CustomEvent(serviceRecoveredEvent, { detail: { accountScope: target.__somnusGateState.accountScope } }))
}
export function publishGateState(target, state) {
  target.__somnusGateState = state
  target.dispatchEvent(new target.CustomEvent(gateStateEvent, { detail: state }))
}
/** The sole client startup authority. Authorization remains with the backend and Host. */
export function createGateController({ readGate, verify, readRuntime, readConnection = async () => undefined, onState, onReady, onRecovery = () => {}, retryRuntime = async () => {}, now = Date.now, budgetMs = 60000, verifyingBudgetMs = 600000, requestTimeoutMs = 9000, bootReady = Promise.resolve() }) {
  let disposed = false, pending = false, epoch = 0, control, started, failures = 0, verifiedOnce = false, paused = false, manualLogin = false
  let leaseUntil = 0, runtimeFailed = false, budgetStage = 'account'
  let retrying = false, mutationInFlight = false, bootObserved = false
  const call = async (operation, signal) => {
    let timer, onAbort
    const child = new AbortController()
    const joined = AbortSignal.any([signal, child.signal])
    try {
      return await Promise.race([Promise.resolve().then(() => operation(joined)), new Promise((_, reject) => {
        onAbort = () => reject(Object.assign(new Error('Cancelled startup check'), { name: 'AbortError' }))
        if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true })
        timer = setTimeout(() => { child.abort(); reject(new Error('Startup check timed out')) }, requestTimeoutMs)
      })])
    } finally { clearTimeout(timer); signal.removeEventListener('abort', onAbort); child.abort() }
  }
  let state = { phase: 'checking', message: '正在准备 Somnus…' }, published = ''
  const emit = next => { if (disposed) return; if ((['checking', 'error'].includes(next.phase) || next.phase === 'login' && next.settings) && !next.accountChanged && state.accountScope) next = { ...next, accountScope: state.accountScope }; const signature = JSON.stringify(next); if (signature === JSON.stringify(state)) return; state = next; onState(next) }
  const waiting = (message, timeoutMessage = '工作台组件准备超时，请重试；持续失败时可查看诊断。', budget = budgetMs) => { if (started === undefined || state.phase === 'ready') started = now(); if (now() - started >= budget) { paused = true; emit({ phase: 'error', message: timeoutMessage }) } else emit({ phase: 'checking', message }) }
  /**
   * A verification that is still in flight is progress, not failure.
   *
   * The backend's `/me` round trip to the business server can take well over a minute on a
   * slow link; giving up at the general start-up budget used to leave the window on an
   * error screen even after the account verified successfully. This keeps waiting with a
   * visible elapsed count and leaves the decision to the account state itself.
   */
  const verifying = () => {
    if (started === undefined || state.phase === 'ready') started = now()
    const seconds = Math.max(0, Math.round((now() - started) / 1000))
    waiting(`正在验证账号…（已等待 ${String(seconds)} 秒）`,
      '账号验证久未完成，可重试，或打开登录与服务器设置检查网络与服务器地址。', verifyingBudgetMs)
  }
  /**
   * Whether the stored business session is already gone.
   *
   * A verification that is spinning because the saved session expired can never succeed on
   * its own, so waiting only hides the one action the user has to take. The connection
   * status is public and cheap; any failure to read it keeps the wait running instead of
   * guessing that the account is dead.
   * @param signal - aborts with the rest of this tick.
   * @returns true when the account is known to require a fresh sign-in.
   */
  const sessionExpired = async signal => {
    try {
      const connection = await call(readConnection, signal)
      const account = connection?.account
      if (account === undefined || account === null) return false
      if (account.needs_login === true) return true
      const expires = Number(account.expires_at)
      return Number.isFinite(expires) && expires > 0 && expires * 1000 <= now()
    } catch {
      return false
    }
  }
  const enterBudgetStage = stage => { if (budgetStage !== stage) { budgetStage = stage; started = now() } }
  const valid = token => !disposed && token === epoch
  const controller = {
    state: () => state,
    async tick() {
      if (disposed || pending || retrying || paused) return
      pending = true; const token = epoch; const abort = new AbortController(); control = abort
      try {
        // The official bridge resolves before client entry activation; never await this in apply().
        if (!bootObserved) {
          let onAbort
          try {
            await Promise.race([bootReady, new Promise((_, reject) => {
              onAbort = () => reject(Object.assign(new Error('Cancelled boot wait'), { name: 'AbortError' }))
              if (abort.signal.aborted) onAbort(); else abort.signal.addEventListener('abort', onAbort, { once: true })
            })])
          } finally { abort.signal.removeEventListener('abort', onAbort) }
          if (!valid(token)) return
          bootObserved = true; started = now()
        }
        if (started === undefined) started = now()
        if (mutationInFlight) { waiting('正在切换账号…', '账号切换等待超时，请重试或打开登录与服务器设置。'); return }
        if (manualLogin) { emit({ phase: 'login', settings: true }); return }
        let gate = await call(readGate, abort.signal)
        if (!valid(token)) return
        if (gate?.authenticated !== true) {
          enterBudgetStage('verification')
          leaseUntil = 0
          if (state.phase === 'ready') waiting('正在重新验证账号…')
          // A business session that has genuinely expired can never recover through retry.
          // Check once at the entrance of every unauthenticated path so a transient
          // reason (network_verification_unavailable / retryable) cannot mask expiry and
          // leave the window spinning until the user clicks retry.
          if (await sessionExpired(abort.signal)) { if (!valid(token)) return; paused = true; emit({ phase: 'login', expired: true }); return }
          if (!valid(token)) return
          if (gate?.verifying === true) {
            verifying(); return
          }
          if (gate?.reason === 'authentication_changing') { waiting('正在切换账号…', '账号切换等待超时，请重试或打开登录与服务器设置。'); return }
          if (!verifiedOnce) { verifiedOnce = true; gate = await call(verify, abort.signal); if (!valid(token)) return }
          if (gate?.authenticated !== true) {
            // Re-check after a verify attempt: it may have discovered the expiry.
            if (await sessionExpired(abort.signal)) { if (!valid(token)) return; paused = true; emit({ phase: 'login', expired: true }); return }
            if (!valid(token)) return
            if (gate?.verifying === true) {
              verifiedOnce = false
              verifying(); return
            }
            if (gate?.retryable && !manualLogin) { paused = true; emit({ phase: 'error', message: '暂时无法在线验证账号，请检查网络后重试，或打开登录与服务器设置。' }); return }
            const needsLogin = ['login_required', 'session_expired', 'verification_required', 'configuration_incomplete', 'settings_changed', 'forbidden', 'verification_failed'].includes(gate?.reason)
            if (needsLogin || manualLogin) { failures = 0; emit({ phase: 'login' }); return }
            paused = true; emit({ phase: 'error', message: '账号验证未完成，请重试或检查服务器地址与证书。' }); return
          }
        } else if ((gate.valid_for_seconds ?? 60) < 25 && (!gate.next_retry_at || gate.next_retry_at * 1000 <= now())) {
          gate = await call(verify, abort.signal)
          if (!valid(token)) return
          if (gate?.authenticated !== true) { enterBudgetStage('verification'); leaseUntil = 0; verifiedOnce = false; waiting('正在重新验证账号…'); return }
        }
        const key = gateKey(gate)
        if (!key) { leaseUntil = 0; paused = true; emit({ phase: 'error', message: '账号状态格式异常，请重试；未解锁工作台。' }); return }
        if (state.phase === 'ready' && state.accountKey !== key) { leaseUntil = 0; waiting('正在验证当前账号…') }
        if (gate?.authenticated === true) leaseUntil = now() + Math.max(0, gate.valid_for_seconds ?? 0) * 1000
        enterBudgetStage('runtime:' + key)
        const runtime = await call(readRuntime, abort.signal)
        if (!valid(token)) return
        if (runtime?.phase === 'error' && runtime.reason === 'status-unavailable' && runtime.retryable === true) {
          runtimeFailed = false // A status read cannot authorize automatic mount retries.
          waiting('正在连接工作台服务…', '工作台服务暂时不可用，请重新检查；持续失败时可查看诊断。'); return
        }
        if (runtime?.phase === 'error') { runtimeFailed = true; paused = true; emit({ phase: 'error', message: '工作台准备失败，请重试；账号验证仍由服务器控制。' }); return }
        if (!['ready', 'degraded'].includes(runtime?.phase) || runtime.accountKey !== key) { runtimeFailed = true; waiting('正在准备工作台…'); return }
        failures = 0; runtimeFailed = false
        const next = { phase: 'ready', accountKey: key, accountScope: gate.account_scope, revision: runtime.revision, degraded: runtime.phase === 'degraded', unavailable: runtime.unavailable ?? [] }
        const recovered = state.accountScope === next.accountScope && (state.phase !== 'ready' || state.reconnecting === true)
        emit(next)
        if (recovered) onRecovery(next)
        const signature = key + ':' + String(runtime.revision)
        if (published !== signature) { published = signature; onReady(next) }
      } catch (error) {
        if (!valid(token) || abort.signal.aborted) return
        failures++
        if (state.phase === 'ready' && now() < leaseUntil) { emit({ ...state, reconnecting: true }); return }
        if (failures >= 3 || now() - started >= budgetMs) { paused = true; emit({ phase: 'error', message: '无法完成启动检查，请重试；请确认本地服务和网络可用。' }) }
        else waiting('正在连接本地服务…')
      } finally { if (control === abort) control = undefined; pending = false }
    },
    changing(inFlight = false) { mutationInFlight = inFlight; leaseUntil = 0; epoch++; control?.abort(); started = now(); failures = 0; verifiedOnce = false; paused = false; manualLogin = false; published = ''; emit({ phase: 'checking', message: '正在切换账号…', accountChanged: true }) },
    async retry() {
      if (retrying) return
      const runtimeRetry = runtimeFailed
      epoch++; control?.abort(); started = now(); failures = 0; verifiedOnce = false; paused = false; manualLogin = false
      emit({ phase: 'checking', message: '正在准备 Somnus…' })
      if (runtimeRetry) {
        const token = epoch, retryAbort = new AbortController(); control = retryAbort; retrying = true
        try { await call(retryRuntime, retryAbort.signal); if (!valid(token)) return }
        catch { if (valid(token)) { paused = true; emit({ phase: 'error', message: '无法重试工作台连接，请检查本地服务后重试。' }) }; return }
        finally { retrying = false; if (control === retryAbort) control = undefined }
      }
      return controller.tick()
    },
    changed() { mutationInFlight = false; verifiedOnce = false; return controller.tick() },
    showLogin() { epoch++; control?.abort(); paused = false; manualLogin = true; verifiedOnce = true; emit({ phase: 'login', settings: true }) },
    resume() { manualLogin = false; paused = false; started = now(); return controller.tick() },
    dispose() { disposed = true; epoch++; control?.abort() },
  }
  return controller
}

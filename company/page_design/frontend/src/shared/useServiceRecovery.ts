import { useEffect, useRef } from 'react'
/** Recovery refreshes read-only snapshots in place; drafts and mutations are not replayed. */
export function useServiceRecovery(refresh: () => unknown) {
  const callback = useRef(refresh); callback.current = refresh
  useEffect(() => {
    const scope = (window as unknown as { __somnusGateState?: { accountScope?: string } }).__somnusGateState?.accountScope
    let active = true, pending = false
    const recover = () => {
      const state = (window as unknown as { __somnusGateState?: { phase?: string; accountScope?: string } }).__somnusGateState
      if (!active || pending || state?.phase !== 'ready' || state.accountScope !== scope) return
      pending = true
      void Promise.resolve().then(() => { if (active) return callback.current() }).catch(() => {}).finally(() => { pending = false })
    }
    window.addEventListener('somnus:service-recovered', recover)
    return () => { active = false; window.removeEventListener('somnus:service-recovered', recover) }
  }, [])
}

import { useEffect, useState, type ReactNode } from 'react'
import { gateStateEvent } from './gate-controller.mjs'
type State = { phase?: string; accountKey?: string; accountScope?: string; accountChanged?: boolean; settings?: boolean }
const current = (): State => typeof window === 'undefined' ? {} : (window as unknown as { __somnusGateState?: State }).__somnusGateState ?? {}
/** Preserve the same account's drafts during short reconnects; never mount business data before verification. */
export function AccountReadyBoundary({ children }: { children: ReactNode }) {
  const [state, setState] = useState(current)
  const [scope, setScope] = useState(() => state.phase === 'ready' ? state.accountScope : undefined)
  useEffect(() => {
    const changed = () => {
      const next = current()
      setState(next)
      if (next.accountChanged || next.phase === 'login' && !next.settings) setScope(undefined)
      else if (next.phase === 'ready') setScope(next.accountScope)
    }
    window.addEventListener(gateStateEvent, changed)
    changed()
    return () => window.removeEventListener(gateStateEvent, changed)
  }, [])
  if (!scope) return null
  const visible = state.phase === 'ready' && state.accountScope === scope
  return <div key={scope} data-somnus-business-account={scope} hidden={!visible} aria-hidden={!visible} style={{ display: visible ? 'contents' : 'none' }}>{children}</div>
}

import { useEffect, useState } from 'react'

const snapshots = new Map<string, unknown>()

/** Retain tool drafts in memory when the desktop main panel unmounts. */
export function useRetainedToolState<T>(key: string | undefined, initial: T) {
  const scope = typeof window === 'undefined' ? 'unverified' : (window as unknown as { __somnusGateState?: { accountScope?: string } }).__somnusGateState?.accountScope ?? 'unverified'
  const accountKey = key ? scope + ':' + key : undefined
  const state = useState<T>(() => accountKey && snapshots.has(accountKey) ? snapshots.get(accountKey) as T : initial)
  useEffect(() => { if (accountKey) snapshots.set(accountKey, state[0]) }, [accountKey, state[0]])
  return state
}

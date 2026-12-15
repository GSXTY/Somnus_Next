const LAYER = Symbol.for('somnus.fetch.layer')
/** A disposed layer may still be enclosed by another plugin; skip it without recursive nesting. */
export function activeFetch(fetch) {
  while (fetch?.[LAYER] && !fetch[LAYER].active) fetch = fetch[LAYER].previous
  return fetch
}
export function markFetchLayer(fetch, previous) {
  const state = { active: true, previous }
  Object.defineProperty(fetch, LAYER, { value: state })
  return state
}
export function retireFetchLayer(target, fetch, state) {
  state.active = false
  if (target.fetch === fetch) target.fetch = activeFetch(state.previous)
}

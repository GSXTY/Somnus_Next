/** Ordinary connection drafts belong to the last known business scope, not a lease generation. */
export function initialAccountPresentation(gate) {
  return {scope:gate?.accountScope||'initial',key:gate?.accountKey||'',changing:false,ready:!gate||gate.phase==='ready'}
}
export function accountPresentationChanging(previous) {
  return {...previous,changing:true,ready:false}
}
export function accountPresentationForGate(previous,gate,mutations=0) {
  if(gate?.phase==='ready')return {scope:gate.accountScope||previous.scope,key:gate.accountKey||'',changing:false,ready:true}
  // An expired or temporarily unavailable lease must not discard a plaintext
  // connection draft. Authorization and sensitive UI are withdrawn separately.
  return {...previous,changing:mutations>0,ready:false}
}

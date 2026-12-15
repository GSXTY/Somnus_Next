import {initialAccountPresentation,accountPresentationChanging,accountPresentationForGate} from './account-presentation.mjs'
import '../../../page_design/frontend/src/shared/somnus-ui.css'
/**
 * Account center settings section.
 *
 * The backend already owns the account session (server plus sign-in, member list and
 * credentials). This surfaces that existing configuration UI inside the DSH settings
 * dialog, lazy-loaded so its Ant Design runtime stays dormant until the section opens.
 */
import { lazy, Suspense, useEffect, useState } from 'react'
import accountCss from './native-account-settings.css'

export const loadAccountCenter = () => import('../../../page_design/frontend/src/configuration/BusinessServerConnection')
  .then(module => ({ default: module.BusinessServerConnection }))

const AccountCenter = lazy(loadAccountCenter)

/** Required service: the UI slot registry. */
export const inject = ['slots']

export function AccountSection() {
  const [identity,setIdentity]=useState(()=>initialAccountPresentation((window as any).__somnusGateState))
  useEffect(()=>{
    const changing=()=>setIdentity(accountPresentationChanging);
    const gate=()=>setIdentity(value=>accountPresentationForGate(value,(window as any).__somnusGateState,(window as any).__somnusAccountMutations||0));
    window.addEventListener('somnus:account-changing',changing);window.addEventListener('somnus:account-changed',gate);window.addEventListener('somnus:gate-state',gate);
    return()=>{window.removeEventListener('somnus:account-changing',changing);window.removeEventListener('somnus:account-changed',gate);window.removeEventListener('somnus:gate-state',gate)};
  },[])
  return <div className="somnus-native-account-settings somnus-ui" data-account-transition={identity.changing}>
    {identity.changing&&<p role="status" className="somnus-status-note">正在确认当前账号，现有普通输入会保留。</p>}
    <div style={{display:identity.changing?'none':undefined}}><Suspense fallback={<p role="status">正在加载账号中心…</p>}><AccountCenter key={identity.scope} windowsDesktop refreshIdentity={identity.key} identityChanging={identity.changing} identityAvailable={identity.ready}/></Suspense></div>
  </div>
}

/** The gear the launcher row draws; inline so no icon package is needed. */
function GearIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 7 19.4a1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0-1.2-2.9H1a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 2.6 8a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 7 3.6h.1A1.7 1.7 0 0 0 8 1.9V1a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V8a1.7 1.7 0 0 0 1.6 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </svg>
  )
}

/**
 * Replace the upstream settings launcher.
 *
 * Without an occupant the settings dialog falls back to its own button wrapped in a
 * Tooltip that repeats the label and its shortcut. This product ships the settings
 * entry as a plain row, so the tooltip is noise; filling the slot keeps the button and
 * drops the tooltip.
 * @param props - Host-supplied presentation: `wide` requests the label beside the icon.
 */
function SettingsLauncher({ wide, openSettings }) {
  return (
    <button type="button" className="somnus-settings-launcher" aria-haspopup="dialog"
      aria-label="设置" onClick={() => openSettings?.()}>
      <GearIcon />
      {wide ? <span>设置</span> : null}
    </button>
  )
}

/** Row styling for the launcher, matching the sidebar footer's own rhythm. */
const LAUNCHER_CSS = `
.somnus-settings-launcher{display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;
  border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);
  font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.somnus-settings-launcher:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.somnus-settings-launcher:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:1px}
.somnus-settings-launcher svg{flex:none}
`

/**
 * Register the section.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Client root context.
 */
export function apply(ctx) {
  const style = document.createElement('style')
  style.dataset.somnusAccount = ''
  style.textContent = accountCss + LAUNCHER_CSS
  document.head.append(style)
  ctx.effect(() => () => style.remove(), 'Account center styles')
  ctx.effect(() => ctx.slots.inject('settings.launcher', () => ctx.slots.register({
    name: 'settings.launcher',
    id: 'somnus-settings-launcher',
  }, SettingsLauncher)), 'Settings launcher row')
  ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'somnus-account-center',
    order: 5,
    label: () => '账号中心',
  }, AccountSection)), 'Account center section')
}

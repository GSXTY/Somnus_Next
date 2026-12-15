/**
 * Product tray menu.
 *
 * The upstream menu exposes developer and support surfaces — hot reload, a bundled
 * terminal, diagnostics export, safe mode, Profiles, and the release-channel update
 * control. A shipped business build keeps only what a user of this application needs
 * plus one recovery entry, so nobody can wander into an upstream surface that would
 * replace this build.
 */
import type { MenuItemConstructorOptions } from 'electron'
import type { DesktopCommand, DesktopState } from './desktop-contract.ts'

export function desktopMenu(state: DesktopState, language: string, show: () => void, run: (command: DesktopCommand) => void): MenuItemConstructorOptions[] {
  const t = (zh: string, en: string): string => language.toLowerCase().startsWith('zh') ? zh : en
  const action = (label: string, type: DesktopCommand['type'], enabled = true): MenuItemConstructorOptions => ({
    label, enabled: enabled && (!state.busy || type === 'controls'), click: () => run({ type } as DesktopCommand),
    ...(type === 'controls' ? { accelerator: 'CmdOrCtrl+,' } : {}),
  })
  return [
    { label: t('打开 Somnus', 'Open Somnus'), click: show },
    action(t('退出并重启', 'Quit and Restart'), 'restart-app'),
    { type: 'separator' },
    action(t('设置…', 'Settings…'), 'controls'),
    { label: t('恢复助手…', 'Recovery Assistant…'), click: () => run({ type: 'controls', page: 'recovery' }) },
    { type: 'separator' },
    { label: t('退出', 'Quit'), accelerator: 'CmdOrCtrl+Q', click: () => run({ type: 'quit' }) },
  ]
}

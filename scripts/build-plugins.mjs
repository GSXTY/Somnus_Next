#!/usr/bin/env node
/**
 * Build every product client plugin and refresh their copies in node_modules.
 *
 * The plugins are `file:` dependencies of `dsh-desktop-next`, so Yarn copies them into
 * `node_modules/@local` instead of linking them. Editing `company/plugins-ui/**` and
 * restarting is therefore not enough: the app would keep loading the previous copies.
 * This runs before every development start so that cannot happen.
 *
 * Usage: node scripts/build-plugins.mjs [--check]
 */
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Every client plugin of this product, in build order. */
const PLUGINS = [
  'company/plugins-ui/somnus-login',
  'company/plugins-ui/somnus-account',
  'company/plugins-ui/somnus-status',
  'company/plugins-ui/somnus-tools',
  'company/plugins-ui/somnus-home',
  'company/plugins-ui/somnus-feedback',
  'company/plugins-ui/somnus-documents',
  'company/plugins-ui/somnus-session-delete',
  'company/plugins-ui/tools/waveform-detector',
  'company/plugins-ui/tools/sql-query',
  'company/plugins-ui/tools/deep-analysis',
]

/** Node runs from the same installation that started this script. */
const node = process.execPath

function run(command, arguments_, { shell = false } = {}) {
  const result = spawnSync(command, arguments_, { cwd: root, stdio: 'inherit', shell })
  if (result.status !== 0) {
    throw new Error(`${command} ${arguments_.join(' ')} exited with ${String(result.status)}`)
  }
}

for (const plugin of PLUGINS) {
  run(node, [join(root, 'company/build-plugin.mjs'), join(root, plugin)])
}

// Copy the fresh bundles into dsh-desktop-next/node_modules/@local. Windows exposes
// `corepack` as a .cmd shim, which Node only runs through a command shell; the whole
// line goes through `cmd` as one string, so no argument reaches it unescaped.
if (process.platform === 'win32') {
  const result = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'corepack yarn install'],
    { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) throw new Error(`yarn install exited with ${String(result.status)}`)
} else {
  run('corepack', ['yarn', 'install'])
}

console.log(`[plugins] ${String(PLUGINS.length)} plugin(s) built and copied`)

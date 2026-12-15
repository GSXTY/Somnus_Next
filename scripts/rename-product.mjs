#!/usr/bin/env node
/**
 * Replace the upstream product name in the desktop shell's source text.
 *
 * Node reads and writes UTF-8, so this never goes through a locale-dependent code
 * page — which is what corrupted `menu-locale.ts` when the same edit ran through
 * PowerShell's `Get-Content`/`Set-Content` on a Chinese Windows install.
 *
 * Two files keep the upstream name on purpose:
 *   - `data-directory.ts` derives `%APPDATA%\<name>\home`; renaming it would move
 *     every existing installation's data directory.
 *   - `update-installer.ts` compares against the published installer's ProductName.
 *
 * Usage: node scripts/rename-product.mjs [--check]
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceRoot = join(root, 'dsh-desktop-next/src')
const check = process.argv.includes('--check')

/** Product name written into user-facing strings. */
const PRODUCT_NAME = 'Somnus'
/** Upstream name that must not appear in the interface. */
const UPSTREAM = 'DSH NEXT'
/** Files whose literal is load-bearing, not display text. */
const KEEP = new Set(['data-directory.ts', 'update-installer.ts'])
/** Extensions that carry text the shell renders or logs. */
const EXTENSIONS = /\.(?:ts|tsx|html|css)$/u

function* walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) yield* walk(path)
    else yield path
  }
}

let changed = 0
let remaining = 0
for (const path of walk(sourceRoot)) {
  const name = path.slice(path.lastIndexOf('\\') + 1)
  if (!EXTENSIONS.test(name)) continue
  if (KEEP.has(name)) continue
  const text = readFileSync(path, 'utf8')
  if (!text.includes(UPSTREAM)) continue
  const relative = path.slice(root.length + 1)
  if (check) {
    console.error(`${relative}: still contains "${UPSTREAM}"`)
    remaining += 1
    continue
  }
  writeFileSync(path, text.split(UPSTREAM).join(PRODUCT_NAME))
  console.log(`patched ${relative}`)
  changed += 1
}

if (check) {
  if (remaining > 0) process.exit(1)
  console.log('no upstream product name left in user-facing source')
} else {
  console.log(changed === 0 ? 'nothing to rename' : `renamed in ${String(changed)} file(s)`)
}

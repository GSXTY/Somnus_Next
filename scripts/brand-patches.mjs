#!/usr/bin/env node
/**
 * Apply product branding to upstream client bundles that expose no override surface.
 *
 * The hero headline, its "Preview" badge and the whale artwork are compiled into
 * `@deepseek-ai/dsh-client-ui-conversation/lib/client.js`; the Client locale registry
 * forbids re-registering an existing namespace, so a slot or locale override cannot
 * reach them. This script rewrites those three spots in place.
 *
 * Every edit is anchored on a string that must occur exactly once. If upstream changes
 * one of them the script fails loudly instead of silently shipping a half-branded build,
 * and it is idempotent, so it may run before every build.
 *
 * Usage: node scripts/brand-patches.mjs [--check]
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { patchSomnusBoot } from './somnus-boot-patch.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const check = process.argv.includes('--check')

const conversationClient = join(root,
  'dsh-desktop-next/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js')
const markFile = join(root, 'dsh-desktop-next/src/client/assets/somnus-mark.png')

/** The web frontend is a hashed bundle; locate its boot chunk by prefix. */
const frontendAssets = join(root, 'dsh-desktop-next/node_modules/@deepseek-ai/dsh-web-frontend/dist/assets')

function frontendBootChunk() {
  const candidates = readdirSync(frontendAssets).filter(name => /^index-[\w-]+\.js$/u.test(name))
  const matches = candidates.filter(name => {
    const text = readFileSync(join(frontendAssets, name), 'utf8')
    // Accept the upstream hint as well as our replacement, so a second run still finds it.
    return text.includes('Loading plugins…') || text.includes('正在启动…')
  })
  if (matches.length !== 1) {
    throw new Error(`expected one frontend boot chunk, found ${String(matches.length)} in ${frontendAssets}`)
  }
  return join(frontendAssets, matches[0])
}

/** Product name written into the hero headline. */
const PRODUCT_NAME = 'Somnus'

/** Rendered at the size the upstream whale used. */
const MARK_SIZE = 34

function dataUrl(file) {
  return `data:image/png;base64,${readFileSync(file).toString('base64')}`
}

/**
 * One anchored rewrite.
 * @param {string} anchor - text that must occur exactly once in the current build.
 * @param {string} replacement - text to substitute.
 * @param {string} label - human-readable name for reporting.
 */
function edit(anchor, replacement, label) {
  return { anchor, replacement, label }
}

function applyEdits(source, edits, file) {
  let next = source
  const applied = []
  for (const { anchor, replacement, label } of edits) {
    const parts = next.split(anchor)
    if (parts.length === 1) {
      if (next.includes(replacement)) {
        applied.push(`skipped (already applied): ${label}`)
        continue
      }
      throw new Error(`${file}: anchor for "${label}" is missing — upstream changed this build`)
    }
    if (parts.length > 2) {
      throw new Error(`${file}: anchor for "${label}" occurs ${String(parts.length - 1)} times, expected 1`)
    }
    next = parts.join(replacement)
    applied.push(`applied: ${label}`)
  }
  return { next, applied }
}

const heroFishAnchor = source => {
  const start = source.indexOf('function HeroFish(')
  if (start < 0) return undefined
  const end = source.indexOf('function HeroShell', start)
  if (end < 0) return undefined
  const slice = source.slice(start, end)
  // Already ours: the upstream body renders an svg, the patched one an embedded image.
  return slice.includes('data:image/png;base64,') ? undefined : slice
}

const heroFishReplacement = () => `function HeroFish(){return(0,react_jsx_runtime.jsx)(\`img\`,{src:\`${dataUrl(markFile)}\`,width:${String(MARK_SIZE)},height:${String(MARK_SIZE)},alt:\`\`,"aria-hidden":\`true\`})}`

const source = readFileSync(conversationClient, 'utf8')
const fish = heroFishAnchor(source)

const edits = [
  edit('"hero.headline":`探索未至之境`', `"hero.headline":\`${PRODUCT_NAME}\``, 'hero headline (zh)'),
  edit('"hero.headline":`Into the Unknown`', `"hero.headline":\`${PRODUCT_NAME}\``, 'hero headline (en)'),
  edit(',headline===void 0&&(0,react_jsx_runtime.jsx)(`span`,{className:HeroShell_module_css_default.previewBadge,children:t(`hero.preview`)})',
    '', 'hero "Preview" badge'),
]

if (fish !== undefined) edits.push(edit(fish, heroFishReplacement(), 'hero artwork'))

const result = applyEdits(source, edits, conversationClient)
for (const line of result.applied) console.log(line)

// The boot splash the window shows while plugin modules load. It renders the
// upstream wordmark and an English "Loading plugins…" hint; both are replaced so
// the first thing a user sees already belongs to this product.
const bootChunk = frontendBootChunk()
const bootSource = readFileSync(bootChunk, 'utf8')
const bootResult = applyEdits(patchSomnusBoot(bootSource), [
  edit('$e(he.wordmark,"HARNESS")', `$e(he.wordmark,"${PRODUCT_NAME}")`, 'boot wordmark'),
  edit('$e(he.hint,"Loading plugins…")', '$e(he.hint,"正在启动…")', 'boot hint'),
], bootChunk)
for (const line of bootResult.applied) console.log(line)

const changed = result.next !== source || bootResult.next !== bootSource

if (check) {
  if (changed) {
    console.error('brand patches are not applied to the installed bundles')
    process.exit(1)
  }
  process.exit(0)
}

if (result.next !== source) {
  writeFileSync(conversationClient, result.next)
  console.log(`wrote ${conversationClient}`)
}
if (bootResult.next !== bootSource) {
  writeFileSync(bootChunk, bootResult.next)
  console.log(`wrote ${bootChunk}`)
}

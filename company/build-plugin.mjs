#!/usr/bin/env node
/**
 * Build one product client plugin into the DSH client-module wrapper.
 *
 * The DSH Client loader expects `window.__ModuleLoader__.load({ id, factory })`.
 * The upstream bundle ships no JSX runtime to plugins and externalizes `react`,
 * so each plugin is bundled as CJS with React left external and the result is
 * wrapped in that factory.
 *
 * Usage: node company/build-plugin.mjs <plugin-directory> [--out-dir <dir>]
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(join(projectRoot, 'dsh-desktop-next/package.json'))
const esbuild = require('esbuild')

/** The plugin directory being built, resolved once before any plugin is created. */
let resolvedPluginDir = ''

const args = process.argv.slice(2)
const pluginDir = args.find(argument => !argument.startsWith('--') && args[args.indexOf(argument) - 1] !== '--out-dir')
if (pluginDir === undefined) {
  console.error('usage: node company/build-plugin.mjs <plugin-directory> [--out-dir <dir>]')
  process.exit(2)
}
const outFlag = args.indexOf('--out-dir')
const outDir = outFlag >= 0 ? resolve(args[outFlag + 1]) : join(resolve(pluginDir), 'dist')
resolvedPluginDir = resolve(pluginDir)

const manifest = JSON.parse(await readFile(join(resolve(pluginDir), 'package.json'), 'utf8'))
const packageId = manifest.name
const entry = join(resolve(pluginDir), 'src', 'entry.tsx')

console.log(`[${packageId}] entry: ${entry}`)
console.log(`[${packageId}] esbuild: ${esbuild.version}`)

/**
 * Load a stylesheet as a module that installs itself.
 *
 * Plugins written for the upstream bundle import CSS for its side effect
 * (`import './x.css'`). Returning only the text drops those rules, so the module
 * appends its own `<style>` once and still exports the text for direct imports.
 * @returns An esbuild plugin handling `.css` imports.
 */
function stylesheet() {
  return {
    name: 'stylesheet',
    setup(build) {
      build.onLoad({ filter: /\.css$/u }, async arguments_ => {
        const text = await readFile(arguments_.path, 'utf8')
        const key = JSON.stringify(arguments_.path)
        return {
          loader: 'js',
          contents: [
            `const css = ${JSON.stringify(text)};`,
            `if (typeof document !== 'undefined') {`,
            `  const key = ${key};`,
            `  const existing = document.querySelector('style[data-plugin-css="' + key + '"]');`,
            `  if (existing === null) {`,
            `    const style = document.createElement('style');`,
            `    style.dataset.pluginCss = key;`,
            `    style.textContent = css;`,
            `    document.head.append(style);`,
            `  }`,
            `}`,
            `export default css;`,
          ].join('\n'),
        }
      })
    },
  }
}

/**
 * Provide the document-preview assets the renderer expects.
 *
 * The upstream frontend built this through a Vite virtual module: a worker source for
 * Word preview, the pdf.js main and worker bundles, the pdf.js version and a map of
 * local PDF resources. Everything is inlined as text because the renderer turns each
 * one into a Blob URL at runtime — the desktop app ships no asset server of its own.
 *
 * The Word worker is bundled here rather than shipped separately: it needs mammoth and
 * xmldom resolved, which only the bundler can do.
 * @returns An esbuild plugin handling `virtual:document-preview-assets`.
 */
function documentPreviewAssets() {
  const modules = join(projectRoot, 'dsh-desktop-next/node_modules')
  return {
    name: 'document-preview-assets',
    setup(build) {
      build.onResolve({ filter: /^virtual:document-preview-assets$/u }, arguments_ => ({
        path: arguments_.path, namespace: 'document-preview-assets',
      }))
      build.onLoad({ filter: /.*/u, namespace: 'document-preview-assets' }, async () => {
        const read = async path => {
          try {
            return await readFile(path, 'utf8')
          } catch {
            return ''
          }
        }
        // The Word worker is its own bundle: it runs inside a Worker with no module graph.
        const worker = await esbuild.build({
          entryPoints: [join(projectDir(), 'src/preview/docx-worker.mjs')],
          absWorkingDir: projectDir(),
          bundle: true,
          write: false,
          format: 'iife',
          platform: 'browser',
          target: ['es2020'],
          nodePaths: [modules],
          define: { 'process.env.NODE_ENV': '"production"' },
          logLevel: 'warning',
        })
        const pdfDirectory = join(modules, 'pdfjs-dist/build')
        const manifest = JSON.parse(await read(join(modules, 'pdfjs-dist/package.json')) || '{}')
        const contents = [
          `export const docxWorker = ${JSON.stringify(worker.outputFiles?.[0]?.text ?? '')};`,
          `export const pdfMain = ${JSON.stringify(await read(join(pdfDirectory, 'pdf.min.mjs')))};`,
          `export const pdfWorker = ${JSON.stringify(await read(join(pdfDirectory, 'pdf.worker.min.mjs')))};`,
          `export const pdfVersion = ${JSON.stringify(String(manifest.version ?? '0'))};`,
          // cMaps and standard fonts stay unbundled; a PDF that needs them reports a
          // missing local resource instead of silently rendering wrong glyphs.
          'export const assets = {};',
        ]
        return { contents: contents.join('\n'), loader: 'js' }
      })
    },
  }
}

/** The plugin directory being built, resolved once before any plugin is created. */
function projectDir() {
  return resolvedPluginDir
}

const result = await esbuild.build({
  entryPoints: [entry],
  absWorkingDir: resolve(pluginDir),
  bundle: true,
  write: false,
  metafile: true,
  format: 'cjs',
  platform: 'browser',
  target: ['es2020'],
  jsx: 'transform',
  external: ['react', '@deepseek-ai/dsh-client-ui-primitives'],
  loader: { '.png': 'dataurl', '.svg': 'dataurl', '.webp': 'dataurl' },
  plugins: [stylesheet(), documentPreviewAssets()],
  nodePaths: [join(projectRoot, 'dsh-desktop-next/node_modules')],
  minify: false,
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
})

if (result.errors.length > 0) {
  for (const error of result.errors) console.error(error.text)
  process.exit(1)
}
if (result.outputFiles === undefined || result.outputFiles.length !== 1) {
  throw new Error(`expected exactly one output file, got ${String(result.outputFiles?.length ?? 0)}`)
}

const indented = result.outputFiles[0].text
  .split('\n')
  .map(line => (line === '' ? '' : `    ${line}`))
  .join('\n')

const wrapped = `/**
 * ${packageId} client module.
 * Generated by company/build-plugin.mjs — do not edit by hand.
 */
window.__ModuleLoader__.load({
  id: '${packageId}',
  factory(require) {
    var React = require('react');
    var module = { exports: {} };
    var exports = module.exports;
${indented}
    return module.exports;
  },
});
`

await mkdir(outDir, { recursive: true })
const outFile = join(outDir, 'client.js')
await writeFile(outFile, wrapped, 'utf8')
if (process.env.SOMNUS_BUILD_METAFILE_DIR) {
  const directory = resolve(process.env.SOMNUS_BUILD_METAFILE_DIR); await mkdir(directory,{recursive:true}); await writeFile(join(directory, packageId.replace(/[^a-zA-Z0-9_-]/g,'_')+'.json'), JSON.stringify({pluginDir:resolve(pluginDir),metafile:result.metafile},null,2),'utf8')
}
console.log(`[${packageId}] wrote ${outFile} (${Buffer.byteLength(wrapped, 'utf8')} bytes)`)

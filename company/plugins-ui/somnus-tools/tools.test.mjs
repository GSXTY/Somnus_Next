import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { createToolRegistry, registerTools } from './src/registry.mjs'

const require = createRequire(new URL('../../../dsh-desktop-next/package.json', import.meta.url))
const esbuild = require('esbuild')

async function entry(file, modules = {}) {
  const source = await readFile(new URL(file, import.meta.url), 'utf8')
  const result = await esbuild.transform(source, { loader: 'tsx', format: 'cjs', jsx: 'transform', target: 'es2020' })
  const module = { exports: {} }
  runInNewContext(result.code, {
    module, exports: module.exports, React: modules.react ?? { createElement() {} },
    require: id => modules[id] ?? {},
    document: { createElement: () => ({ dataset: {}, setAttribute() {}, remove() {} }), head: { append() {}, appendChild() {}, querySelector: () => null } },
  })
  return module.exports
}

function context() {
  const panels = new Map(), sidebars = new Map(), services = new Map(), waiting = [], disposers = [], opened = []
  const ctx = {
    layout: { selectPanel(key) { if (!panels.has(key)) throw new Error('Missing panel'); opened.push(key) } },
    get: name => services.get(name),
    effect(setup) { const off = setup(); if (typeof off === 'function') disposers.push(off) },
    inject(dependencies, setup) {
      const ready = () => dependencies.every(key => services.has(key))
      if (ready()) setup(ctx)
      else waiting.push({ ready, setup })
    },
    reflect: { provide(name, value) {
      services.set(name, value)
      for (const item of [...waiting]) if (item.ready()) { waiting.splice(waiting.indexOf(item), 1); item.setup(ctx) }
      return () => services.delete(name)
    } },
    slots: {
      inject(name, setup) { ctx.effect(setup) },
      register(options, component) {
        const collection = options.name === 'main' ? panels : sidebars
        const key = options.key ?? options.id
        collection.set(key, { options, component })
        return () => collection.delete(key)
      },
    },
  }
  return { ctx, panels, sidebars, services, opened, dispose: () => { for (const off of disposers.reverse()) off() } }
}

test('actual business plugin entries register and navigate whether the registry loads first or last', async () => {
  for (const toolsFirst of [true, false]) {
    const state = context()
    let detectionViews = 0
    const tools = await entry('./src/entry.tsx', { './registry.mjs': { createToolRegistry, registerTools } })
    const loadBusiness = async () => {
      for (const path of ['waveform-detector', 'sql-query', 'deep-analysis']) {
        const business = await entry(`../tools/${path}/src/entry.tsx`, {
          './DetectionToolResult': { registerDetectionToolViews(scope, navigate) {
            detectionViews++
            scope.slots.register({ name: 'tool.call.toolview', key: 'detector-result' }, navigate)
            return () => {}
          } },
        })
        business.apply(state.ctx)
      }
    }
    if (toolsFirst) tools.apply(state.ctx)
    await loadBusiness()
    if (!toolsFirst) tools.apply(state.ctx)
    const registry = state.services.get('somnusTools')
    assert.deepEqual(registry.entries().map(item => item.panelKey), ['plugin-tool-waveform-detector', 'plugin-tool-deep-analysis', 'plugin-tool-sql'])
    assert.ok(state.panels.has('plugin-tools'))
    assert.equal(state.sidebars.get('plugin-tools').options.label(), '工具')
    for (const item of registry.entries()) registry.open(item.panelKey)
    assert.deepEqual(state.opened, registry.entries().map(item => item.panelKey))
    assert.equal(detectionViews, 1, 'detection chat view registration must be awakened by the shared service')
    state.sidebars.get('detector-result').component('view_' + 'a'.repeat(64))
    assert.equal(state.opened.at(-1), 'plugin-tool-waveform-detector')
    state.dispose()
    assert.equal(state.services.has('somnusTools'), false)
    assert.deepEqual(registry.entries(), [])
  }
})

test('late registration, replacement and unloading keep cards and navigation consistent', () => {
  const opened = []
  const registry = createToolRegistry(key => opened.push(key))
  const snapshots = []
  const stop = registry.subscribe(() => snapshots.push(registry.entries()))
  const removeOld = registry.register({ id: 'sql', title: 'SQL', hint: 'Query', panelKey: 'old' })
  const removeNew = registry.register({ id: 'sql', title: 'SQL', hint: 'Query', panelKey: 'new' })
  removeOld()
  assert.equal(registry.entries()[0].panelKey, 'new')
  registry.open('new')
  assert.deepEqual(opened, ['new'])
  const copy = registry.entries(); copy[0].panelKey = 'tampered'
  assert.equal(registry.entries()[0].panelKey, 'new')
  removeNew(); removeNew()
  assert.deepEqual(registry.entries(), [])
  assert.throws(() => registry.open('new'), /停用/)
  stop()
  assert.equal(snapshots.length, 3)
})


test('real Cordis wakes existing tool plugins when the shared registry becomes available', async () => {
  const { Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href)
  const root = new Context()
  const state = context()
  const capabilities = await root.plugin(ctx => {
    ctx.reflect.provide('slots', state.ctx.slots)
    ctx.reflect.provide('layout', state.ctx.layout)
  })
  const toolEntries = []
  let detectionScopeWorks = false
  for (const path of ['waveform-detector', 'sql-query', 'deep-analysis']) {
    const business = await entry(`../tools/${path}/src/entry.tsx`, {
      './DetectionToolResult': { registerDetectionToolViews(scope) {
        detectionScopeWorks = typeof scope.slots.register === 'function' && typeof scope.get('somnusTools').open === 'function'
        return () => {}
      } },
    })
    toolEntries.push(await root.plugin(business))
  }
  assert.equal(root.get('somnusTools'), undefined)
  const tools = await entry('./src/entry.tsx', { './registry.mjs': { createToolRegistry, registerTools } })
  const toolsFiber = await root.plugin(tools)
  // Cordis schedules dependency fibers after service publication.
  await new Promise(resolve => setImmediate(resolve))
  const registry = root.get('somnusTools')
  assert.deepEqual(registry.entries().map(item => item.id), ['waveform-detector', 'deep-analysis', 'sql'])
  assert.equal(detectionScopeWorks, true)
  for (const item of registry.entries()) registry.open(item.panelKey)
  assert.equal(state.opened.length, 3)
  await toolEntries[0].dispose()
  assert.deepEqual(registry.entries().map(item => item.id), ['deep-analysis', 'sql'])
  await toolsFiber.dispose()
  assert.equal(root.get('somnusTools'), undefined)
  await capabilities.dispose()
  await root.fiber.dispose()
})


test('restored tools view retains compact card icons, prerequisite tags and searchable layout', async () => {
  const react = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const native = await entry('./src/NativeTools.tsx', { react })
  const registry = createToolRegistry(() => {})
  for (const item of [
    { id: 'wave', title: '波形分析（Detector）', hint: '滤波波形 + 呼吸节律 + 事件叠加', panelKey: 'wave', icon: 'wave', prereq: 'files' },
    { id: 'sql', title: '数据查询', hint: '自然语言生成只读 SQL 并执行', panelKey: 'sql', icon: 'database', prereq: 'database' },
    { id: 'analysis', title: '深度分析', hint: '统计、图表与报告', panelKey: 'analysis', icon: 'spark', prereq: 'model' },
  ]) registry.register(item)
  const markup = renderToStaticMarkup(react.createElement(native.default, { registry }))
  assert.equal((markup.match(/class="somnus-tool-card"/g) ?? []).length, 3)
  assert.equal((markup.match(/class="somnus-tool-tile"/g) ?? []).length, 3)
  assert.equal((markup.match(/class="somnus-tool-tag"/g) ?? []).length, 3)
  assert.match(markup, /class="somnus-tools-search"/)
  assert.match(markup, /aria-label="搜索工具"/)
  assert.match(markup, /data-panel-key="sql"/)
  const css = await readFile(new URL('./src/tools.css', import.meta.url), 'utf8')
  assert.match(css, /width: 100%;[\s\S]*?min-width: 0;[\s\S]*?flex: 1 1 auto;/)
  assert.match(css, /repeat\(3, minmax\(0, 1fr\)\)/)
  assert.match(css, /@media \(max-width: 1180px\)[\s\S]*?repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(css, /@media \(max-width: 820px\)[\s\S]*?grid-template-columns: minmax\(0, 1fr\)/)
})

test('equal-priority tools retain the original registry code-point title and id ordering', () => {
  const registry = createToolRegistry(() => {})
  for (const [id,title] of [['b','a'],['z','Z'],['a','a']]) registry.register({id,title,hint:'test',panelKey:id})
  assert.deepEqual(registry.entries().map(item => item.id), ['z','a','b'])
})


import { AccountReadyBoundary } from '../../somnus-login/src/AccountReadyBoundary'
/**
 * DSH 客户端模块入口：把 Somnus 文档页接成插件页面。
 *
 * 三件事：
 *   1) 注册 `main` 主面板（key = sidebar id = `plugin-documents`），渲染 NativeDocumentLibrary；
 *   2) 注册 `sidebar.panellist` 侧边栏入口，标签为「文档」，order -9；
 *   3) 注入样式（三栏文档管理器）。
 *
 * 不抢默认页：主页插件才负责首次 `selectPanel`，这里刻意不调用 selectPanel。
 *
 * JSX 说明：构建走 esbuild 经典转换（React.createElement）。本文件不 import React，
 * 由 build.mjs 生成的 factory 顶部 `var React = require('react')` 提供标识符。
 */
import { NativeDocumentLibrary } from './NativeDocumentLibrary'
import documentsCss from './native-documents.css'

const PANEL_ID = 'plugin-documents'
const LOCALE = 'somnus-documents-plugin'
const STYLE_MARK = 'somnusDocumentsPlugin'

type SlotEntryView = { options: { key?: string; id?: string } }

type SlotsLike = {
  inject(key: string, callback: () => () => void): () => void
  register(options: Record<string, unknown>, component: (props: any) => any): () => void
  entries(key: string): readonly SlotEntryView[]
}

type ClientContext = {
  slots: SlotsLike
  effect(setup: () => (() => void) | void, label?: string): () => void
}

/** 侧边栏入口图标：与原型文件图标同源的线性 SVG。 */
function DocumentIcon({ size = 20 }: { size?: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true"
    fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M7 3.5h7l3 3v14H7z" />
    <path d="M14 3.5v3.2h3.2" />
    <path d="M9.5 11h5M9.5 14.5h5" />
  </svg>
}

/** 把样式注入 <head>，用 data 属性去重，避免重复装载/HMR 重入时叠加。 */
function injectDocumentsStyles(): () => void {
  if (typeof document === 'undefined' || document.head === null) return () => {}
  const selector = `style[data-${STYLE_MARK}="styles"]`
  if (document.head.querySelector(selector) !== null) return () => {}
  const style = document.createElement('style')
  style.setAttribute('data-somnus-documents-plugin', 'styles')
  style.textContent = documentsCss
  document.head.appendChild(style)
  return () => { style.remove() }
}

export const inject = ['slots']

export function apply(ctx: ClientContext): void {
  // 1) 注入样式（含品牌色 #2F7D6B / #1F5D4E / 暗色 #86CDBD）。
  ctx.effect(() => injectDocumentsStyles(), 'somnus-documents-plugin: document styles')

  // 2) 主面板：key 与侧边栏入口 id 相同，都是 plugin-documents。
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: LOCALE,
  }, () => <AccountReadyBoundary><NativeDocumentLibrary /></AccountReadyBoundary>))

  // 3) 侧边栏入口：标签固定中文「文档」，order -9（主页 -10 之后）。
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: -9,
    locale: LOCALE,
    label: () => '文档',
  }, ({ size }: { size: number }) => <DocumentIcon size={size} />))
}

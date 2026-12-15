import NativeTools from './NativeTools'
import { createToolRegistry, registerTools } from './registry.mjs'
import toolsCss from './tools.css'

export const inject = ['slots', 'layout']

function ToolsIcon({ size = 20 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" /><path d="M17.5 14v7M14 17.5h7" />
  </svg>
}

export function apply(ctx) {
  const registry = createToolRegistry(panelKey => ctx.layout.selectPanel(panelKey))
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.somnusTools = ''
    style.textContent = toolsCss
    document.head.append(style)
    return () => style.remove()
  }, 'Somnus tools styles')
  registerTools(ctx, registry, () => <NativeTools registry={registry} />, ToolsIcon)
}


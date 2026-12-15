import '../../../../page_design/frontend/src/shared/somnus-ui.css'
/**
 * 工具插件入口：波形分析（Detector）。
 *
 * 三件事：注册 main 面板、向 somnusTools 登记卡片、注入样式。
 * 页面由当前插件独立绘制（WavePlot），任务与证据通过检测 MCP/宿主接口读取。
 */
import { AccountReadyBoundary } from '../../../somnus-login/src/AccountReadyBoundary'
import { WaveformDetector, WaveformDetectorBoundary } from './WaveformDetector'
import detectorCss from './waveform-detector.css'
import reviewedCss from './reviewed-events.css'
import { registerDetectionToolViews } from './DetectionToolResult'

const PANEL_ID = 'plugin-tool-waveform-detector'
const LOCALE = 'somnus-waveform-detector'
const STYLE_MARK = 'somnus-waveform-detector'

type SlotsLike = {
  inject(key: string, callback: () => () => void): () => void
  register(options: Record<string, unknown>, component: (props: any) => any): () => void
}

type ToolRegistryLike = {
  register(entry: Record<string, unknown>): () => void
  open(panelKey: string): void
}

type ClientContext = {
  slots: SlotsLike
  effect(setup: () => (() => void) | void, label?: string): () => void
  inject(deps: string[], callback: (scope: any) => void): void
}

function injectStyles(): () => void {
  if (typeof document === 'undefined' || document.head === null) return () => {}
  const selector = `style[data-${STYLE_MARK}="styles"]`
  if (document.head.querySelector(selector) !== null) return () => {}
  const style = document.createElement('style')
  style.setAttribute('data-somnus-waveform-detector', 'styles')
  style.textContent = detectorCss + '\n' + reviewedCss
  document.head.appendChild(style)
  return () => { style.remove() }
}

export const inject = ['slots']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => injectStyles(), 'somnus-waveform-detector: styles')

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: LOCALE,
  }, () => <AccountReadyBoundary><WaveformDetectorBoundary><WaveformDetector /></WaveformDetectorBoundary></AccountReadyBoundary>))

  ctx.inject(['somnusTools'], scope => {
    const registry = scope.get('somnusTools') as ToolRegistryLike | undefined
    if (!registry) return
    ctx.effect(() => registerDetectionToolViews(scope, () => registry.open(PANEL_ID)), 'detection chat result views')
    ctx.effect(() => registry.register({
      id: 'waveform-detector',
      title: '波形分析（Detector）',
      hint: '滤波波形 + 呼吸节律 + 事件叠加',
      prereq: 'files',
      icon: 'wave',
      panelKey: PANEL_ID,
      order: 0,
    }), 'somnus tool card: waveform-detector')
  })
}

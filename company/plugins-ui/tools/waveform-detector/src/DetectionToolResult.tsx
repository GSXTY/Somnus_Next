import * as React from 'react'
import { DETECTION_TOOL_NAMES, detectionToolRecord, openDetectionTask, type DetectionTaskTarget } from './detectionToolAction'

type ToolProps = {
  toolName: string
  phase: string
  block: { kind?: string; isError?: boolean; content?: { type?: string; text?: string }[] }
}

const LABELS: Record<string, string> = {
  start_detection: '启动呼吸数据检测', get_detection_status: '检测进度',
  get_detection_result: '检测结果', get_event_evidence: '事件判定证据',
}
const STATUS: Record<string, string> = { running: '检测中', done: '检测完成', failed: '检测失败', starting: '准备检测' }

/** A keyed native tool view, never a link parsed from an assistant message. */
export function DetectionToolResult({ toolName, phase, block, navigate }: ToolProps & { navigate: (ref: string) => void }) {
  const item = React.useMemo(() => detectionToolRecord(toolName, phase, block), [toolName, phase, block])
  const [openError, setOpenError] = React.useState('')
  const title = LABELS[toolName.split('__').at(-1) || ''] || '呼吸数据检测'
  const status = item.error ? '调用未完成' : item.settled ? STATUS[String(item.payload?.status)] || '已返回结果'
    : phase === 'preparing' ? '准备调用' : '正在执行'
  return <section aria-label={title} style={{ border: '1px solid #dfede5', borderRadius: 8, padding: '10px 12px', margin: '6px 0', minWidth: 0, maxWidth: '100%', font: 'inherit' }}>
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px' }}>
      <strong>{title}</strong><span style={{ fontSize: 12, opacity: .75 }}>{status}</span>
      {item.reportRef && <button type="button" style={{ border: '1px solid #2f7d6b', color: '#176a5c', background: '#f6fbf8', borderRadius: 6, padding: '5px 9px', font: 'inherit', cursor: 'pointer' }}
        onClick={() => {
          try {
            setOpenError('')
            openDetectionTask(item.reportRef!, window as unknown as DetectionTaskTarget, navigate)
          } catch { setOpenError('暂时无法打开检测工具，请重试。') }
        }}>在检测工具中查看</button>}
    </div>
    {openError && <p role="alert" style={{ color: '#a33b42', marginBottom: 0 }}>{openError}</p>}
    {item.text && <details open={item.error || !item.reportRef} style={{ marginTop: 7 }}>
      <summary style={{ cursor: 'pointer', fontSize: 12 }}>查看返回内容</summary>
      <pre style={{ font: 'inherit', fontSize: 12, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 260, overflowY: 'auto', margin: '6px 0 0' }}>{item.text}</pre>
    </details>}
  </section>
}

type SlotContext = {
  slots: {
    inject(name: string, callback: () => () => void): () => void
    register(options: Record<string, unknown>, component: (props: any) => any): () => void
  }
}

/** Caller owns the navigation service; this registration owns all four keyed views. */
export function registerDetectionToolViews(ctx: SlotContext, navigate: (reportRef: string) => void) {
  const disposers = DETECTION_TOOL_NAMES.map(toolName => ctx.slots.inject('tool.call.toolview', () =>
    ctx.slots.register({ name: 'tool.call.toolview', key: toolName }, (props: ToolProps) => <DetectionToolResult {...props} navigate={navigate} />)))
  return () => { for (const dispose of [...disposers].reverse()) dispose() }
}

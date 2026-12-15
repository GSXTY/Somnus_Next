/** Native tool records are the only source of detection workspace actions. */
export const DETECTION_TOOL_NAMES = [
  'mcp__respiratory_detection__start_detection',
  'mcp__respiratory_detection__get_detection_status',
  'mcp__respiratory_detection__get_detection_result',
  'mcp__respiratory_detection__get_event_evidence',
] as const

export const DETECTION_TASK_EVENT = 'somnus:open-detection-task'
const REPORT_REF = /^view_[a-f0-9]{64}$/
type ToolBlock = { kind?: string; isError?: boolean; content?: { type?: string; text?: string }[] }
type ObjectValue = Record<string, unknown>

export function detectionToolRecord(toolName: string, phase: string, block: ToolBlock) {
  const known = (DETECTION_TOOL_NAMES as readonly string[]).includes(toolName)
  const settled = known && phase === 'result' && block?.kind === 'tool-result'
  const text = settled && Array.isArray(block.content)
    ? block.content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n')
    : ''
  let payload: ObjectValue | undefined
  if (text && text.length <= 256_000) {
    try {
      const parsed: unknown = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as ObjectValue
    } catch { /* Unstructured and old tool output remains readable without an action. */ }
  }
  const ref = payload?.report_ref
  return {
    text, payload, settled, error: settled && block.isError === true,
    reportRef: settled && block.isError === false && typeof ref === 'string' && REPORT_REF.test(ref) ? ref : undefined,
  }
}

export type DetectionTaskTarget = {
  __somnusPendingDetectionTask?: { reportRef: string }
  dispatchEvent(event: Event): boolean
}

/** Last click wins before mount; an existing viewer receives the same reference immediately. */
export function openDetectionTask(reportRef: string, target: DetectionTaskTarget, navigate: (reportRef: string) => void) {
  if (!REPORT_REF.test(reportRef)) throw new Error('检测任务引用无效')
  target.__somnusPendingDetectionTask = { reportRef }
  target.dispatchEvent(new CustomEvent(DETECTION_TASK_EVENT, { detail: { reportRef } }))
  navigate(reportRef)
}

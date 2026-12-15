import type { Analysis } from './WavePlot'
import { evidenceForRow, decisionGroup, isNotAdmitted, record, number, text, type DecisionRecord } from './decisionEvidence'

export type PublishedRow = Record<string, unknown>
export type DetectorPacket = Analysis & {
  reviewed_events?: PublishedRow[]
  auxiliary_events?: PublishedRow[]
  review_decisions?: PublishedRow[]
  device_events?: PublishedRow[]
  decision_evidence_version?: number
  decision_evidence?: DecisionRecord[]
  decision_evidence_note?: string
}

export type ReviewEvent = {
  key: string
  id: string
  group: 'respiratory' | 'device' | 'excluded' | 'auxiliary' | 'screening' | 'unresolved' | 'merged'
  type: string
  start: number
  end: number
  duration: number
  reason: string
  cause: string
  durationClass: string
  publishedRow?: PublishedRow
  evidence?: DecisionRecord[]
  evidencePending?: boolean
  evidenceNote?: string
}

type EventType = Pick<ReviewEvent, 'group' | 'type'>
const labels: Record<string, string> = {
  candidate: '初筛候选',
  near_absent: '气流近乎消失', reduced: '气流减弱', data_gap: '设备数据缺失',
}

export function eventTypeKey(event: EventType) {
  return event.group + '/' + event.type
}

export function eventTypeLabel(event: EventType) {
  return labels[event.type] || event.type || '未标注类型'
}

export function isEventVisible(event: EventType, filter: string) {
  if (filter === 'all') return event.group === 'respiratory' || event.group === 'device'
  return eventTypeKey(event) === filter
}

function numberField(value: unknown): number {
  if (value == null || String(value).trim() === '') return NaN
  const num = Number(value)
  return Number.isFinite(num) ? num : NaN
}

function rowEvent(row: PublishedRow, group: ReviewEvent['group'], index: number, published: boolean): ReviewEvent | undefined {
  const start = numberField(row.start_s)
  const end = numberField(row.end_s)
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return
  const duration = numberField(row.duration_s)
  const id = String(row.candidate_id || row.event_id || '')
  return {
    key: [group, id, index].join('/'), id, group, type: String(row.type || ''),
    start, end, duration: Number.isFinite(duration) ? duration : end - start,
    reason: String(row.reason || row.formal_exclusion_basis || ''),
    cause: String(row.cause || ''), durationClass: String(row.duration_class || ''),
    publishedRow: published ? row : undefined,
  }
}

function convert(rows: PublishedRow[], group: ReviewEvent['group'], published = true) {
  return rows.map((row, index) => rowEvent(row, group, index, published)).filter((e): e is ReviewEvent => Boolean(e))
}

export function reviewEvents(packet?: DetectorPacket): ReviewEvent[] {
  if (!packet) return []
  const records = packet.decision_evidence ?? []
  const pending = packet.decision_evidence_version !== 1
  const attach = (events: ReviewEvent[]) => events.map(event => ({ ...event,
    evidence: evidenceForRow(event.publishedRow ?? { candidate_id: event.id }, records), evidencePending: pending,
  }))
  const formal = attach(convert(packet.reviewed_events ?? [], 'respiratory'))
  const auxiliary = attach(convert(packet.auxiliary_events ?? [], 'auxiliary'))
  const gaps = packet.device_events ?? (packet.missing ?? []).map(([start_s, end_s]) => ({ type: 'data_gap', start_s, end_s }))
  const decisions: ReviewEvent[] = []
  const represented = new Set([...formal, ...auxiliary].flatMap(event => event.evidence?.map(item => text(item.key)) ?? []))
  for (const [index, row] of (packet.review_decisions ?? []).entries()) {
    const status = text(row.event_status || row.status)
    if (!['rejected', 'uncertain', 'insufficient_evidence', 'pending', 'merged'].includes(status) || row.waveform_disposition === 'auxiliary_evidence') continue
    const matches = evidenceForRow(row, records)
    const group = decisionGroup(matches[0] ?? row)
    const event = rowEvent(row, group, index, true)
    if (!event) continue
    event.evidence = matches; event.evidencePending = pending
    decisions.push(event)
    for (const item of matches) represented.add(text(item.key))
  }
  for (const [index, item] of records.entries()) {
    if (represented.has(text(item.key))) continue
    const screening = item.stage === 'screening'
    if (screening && !isNotAdmitted(item.admitted)) continue
    if (!screening && item.stage !== 'review') continue
    const bounds = screening ? item.screening_bounds_s : [item.start_s, item.end_s]
    const start = Array.isArray(bounds) ? number(bounds[0]) : NaN
    const end = Array.isArray(bounds) ? number(bounds[1]) : NaN
    const group = screening ? 'screening' : decisionGroup(item)
    decisions.push({ key: 'evidence/' + text(item.key || index), id: text(item.source_candidate_id || item.candidate_id),
      group, type: text(item.type) || 'candidate', start, end, duration: end > start ? end - start : NaN,
      reason: text(item.reason), cause: '', durationClass: text(item.duration_class), evidence: [item], evidencePending: false,
      evidenceNote: !screening && ['accepted', 'keep'].includes(text(item.status || record(item.verification).verdict))
        ? '审计记录为保留，但缺少可唯一关联的发布行；此记录不计入正式事件。' : undefined,
    })
  }
  return [...formal, ...convert(gaps, 'device', Array.isArray(packet.device_events)), ...decisions, ...auxiliary]
}

/** Keep the publisher's fields and values, including columns used only by one event type. */
export function filteredEventCsv(events: ReviewEvent[], filter: string) {
  const selected = events.filter(event => isEventVisible(event, filter))
  if (!selected.length) throw new Error('所选类型没有可导出的事件。')
  const rows = selected.map(event => {
    if (!event.publishedRow) throw new Error('这份报告缺少所选事件的原始 CSV，不能导出完整字段。')
    return event.publishedRow
  })
  const columns = [...new Set(rows.flatMap(row => Object.keys(row)))]
  function csvCell(value: unknown): string {
    const text = String(value ?? '')
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
  }
  const lines = [columns.map(csvCell).join(',')]
  for (const row of rows) lines.push(columns.map(column => csvCell(row[column])).join(','))
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}

import type { ReviewEvent, PublishedRow } from './reviewedEvents'
export type DecisionRecord = Record<string, unknown>
export type EvidenceField = { label: string; value: string }
export type EvidenceSection = { title: string; fields: EvidenceField[] }
export const record = (value: unknown): DecisionRecord => value && typeof value === 'object' && !Array.isArray(value) ? value as DecisionRecord : {}
export const text = (value: unknown) => value === null || value === undefined ? '' : String(value)
export const number = (value: unknown) => typeof value === 'boolean' || value === null || value === undefined || text(value).trim() === '' ? NaN : Number(value)
const present = (value: unknown) => value !== null && value !== undefined && text(value).trim() !== ''
const raw = (value: unknown) => !present(value) ? '未记录' : typeof value === 'object' ? JSON.stringify(value) : String(value)
const decimal = (value: unknown, unit = '') => Number.isFinite(number(value)) ? Number(number(value).toFixed(4)) + unit : '未记录'
const fraction = (value: unknown) => Number.isFinite(number(value)) ? Number((number(value) * 100).toFixed(2)) + '%' : '未记录'
const windowText = (value: unknown) => Array.isArray(value) && value.length === 2 && value.every(x => Number.isFinite(number(x)))
  ? decimal(value[0], ' s') + ' — ' + decimal(value[1], ' s') : '未记录'
const first = (...values: unknown[]) => values.find(present)
const names: Record<string, string> = { accepted: '保留', rejected: '未保留', uncertain: '证据不足', insufficient_evidence: '证据不足', pending: '待复核', merged: '已合并', keep: '支持保留', exclude: '支持排除' }
export const statusText = (value: unknown) => names[text(value)] || raw(value)
export function sourceIds(row: DecisionRecord) {
  const source = record(row.source_candidate)
  const values = [row.source_candidate_id, ...(Array.isArray(row.source_candidate_ids) ? row.source_candidate_ids : []),
    source.source_candidate_id, ...(Array.isArray(source.source_candidate_ids) ? source.source_candidate_ids : []), source.candidate_id]
  const ids = [...new Set(values.filter(present).map(text))]
  return ids.length ? ids : present(row.candidate_id) ? [text(row.candidate_id)] : []
}

/** Published ID is authoritative. A legacy source-only join is allowed only when unique. */
export function evidenceForRow(row: PublishedRow, records: readonly DecisionRecord[]) {
  const review = records.filter(item => item.stage === 'review')
  const published = review.filter(item => text(item.published_candidate_id) === text(row.candidate_id) && present(item.published_candidate_id))
  const ids = sourceIds({ ...row, candidate_id: row.source_candidate_id || row.candidate_id })
  if (published.length) return published.filter(item => !present(row.source_candidate_id) || sourceIds(item).some(id => ids.includes(id)))
  const legacy = review.filter(item => !present(item.published_candidate_id) && sourceIds(item).some(id => ids.includes(id)))
  return legacy.length === 1 ? legacy : []
}

export function decisionGroup(row: DecisionRecord): ReviewEvent['group'] {
  const verification = record(row.verification)
  const states = [row.status, row.event_status, verification.verdict].map(text)
  if (states.some(s => ['uncertain', 'insufficient_evidence', 'pending'].includes(s))) return 'unresolved'
  if (states.includes('merged')) return 'merged'
  return states.some(s => ['rejected', 'exclude'].includes(s)) ? 'excluded' : 'unresolved'
}
export function isNotAdmitted(value: unknown) { return value === false || value === 0 || /^(false|0)$/i.test(text(value).trim()) }

/** Display recorded quantities with separate measurement scopes; no metric or verdict is recomputed. */
export function evidenceSections(event: ReviewEvent): EvidenceSection[] {
  const sections: EvidenceSection[] = []
  const csv = event.publishedRow || {}
  if (present(csv.flow_interval_amplitude) || present(csv.flow_reference_amplitude)) sections.push({ title: '发布的同压力周期幅度（独立口径）', fields: [
    { label: '测量口径', value: text(csv.flow_amplitude_metrics_scope) === 'device_pressure_cycle_peak_excursion_medians' ? '设备压力周期峰谷差中位数' : raw(csv.flow_amplitude_metrics_scope) },
    { label: '区间幅度', value: decimal(csv.flow_interval_amplitude) }, { label: '周期参考幅度', value: decimal(csv.flow_reference_amplitude) },
    { label: '单位', value: '设备原始单位；审计未声明换算' },
  ] })
  if (present(csv.flow_excursion_remaining_fraction) || present(csv.flow_rms_remaining_fraction)) sections.push({ title: '发布的剩余比例（独立记录）', fields: [
    { label: 'P95−P5 剩余比例', value: fraction(csv.flow_excursion_remaining_fraction) },
    { label: '交流 RMS 剩余比例', value: fraction(csv.flow_rms_remaining_fraction) },
    { label: '对应证据区间', value: windowText([csv.evidence_start_s, csv.evidence_end_s]) },
    { label: '发布判定代码', value: raw(csv.verification_code) },
  ] })
  if (!event.evidence?.length) {
    sections.push({ title: '可用发布记录', fields: [
      { label: '保留/未保留原因', value: raw(csv.reason || csv.formal_exclusion_basis || event.reason) },
      { label: '发布时长', value: decimal(event.duration, ' s') }, { label: '可信时长下界', value: decimal(csv.duration_lower_bound_s, ' s') },
      { label: '观察区间', value: windowText([csv.observed_start_s, csv.observed_end_s]) },
      { label: '剩余比例（P95−P5）', value: fraction(csv.flow_excursion_remaining_fraction) },
      { label: '剩余比例（交流 RMS）', value: fraction(csv.flow_rms_remaining_fraction) },
      { label: '详细审计', value: event.evidencePending ? '旧缓存尚未包含判定证据，请刷新同批次报告；不会重新检测。' : '未记录或无唯一标识可关联；未推断证据。' },
    ] })
  }
  for (const item of event.evidence || []) {
    const verify = record(item.verification), timing = record(item.formal_timing), metrics = record(item.final_metrics)
    sections.push({ title: item.stage === 'screening' ? '初筛准入记录' : '复核判定记录', fields: [
      { label: '来源', value: raw(item.evidence_source) }, { label: '原候选', value: sourceIds(item).join('、') || '未记录' },
      { label: '发布标识', value: raw(item.published_candidate_id) },
      { label: '状态', value: item.stage === 'screening' ? (isNotAdmitted(item.admitted) ? '初筛未准入（未进入复核）' : '已准入初筛') : statusText(first(item.status, item.event_status)) },
      { label: '复核结论', value: statusText(verify.verdict) }, { label: '判定代码', value: raw(first(verify.code, item.code)) },
      { label: '保留/未保留原因', value: raw(first(item.reason, item.formal_exclusion_basis)) },
      { label: '准入诊断代码', value: raw(item.measurement_reason_codes) },
    ] })
    if (present(metrics.flow_p95_minus_p5) || present(metrics.ac_rms)) sections.push({ title: '最终原始区间测量（不混用周期参考）', fields: [
      { label: '原始幅度 P95−P5', value: decimal(metrics.flow_p95_minus_p5) }, { label: '交流 RMS', value: decimal(metrics.ac_rms) },
      { label: '测量区间', value: windowText([metrics.start_s, metrics.end_s]) },
      { label: '单位', value: '设备原始单位；审计未声明换算' },
    ] })
    const measurements = item.stage === 'screening' && Array.isArray(item.measurements) ? item.measurements.map(record)
      : [{ evidence: verify.evidence, measurement_kind: '最终复核证据' }]
    for (const [index, measurement] of measurements.entries()) {
      const ev = record(measurement.evidence), refs = record(ev.reference), before = record(refs.before), after = record(refs.after)
      const units = text(first(ev.flow_unit, ev.unit)) || '设备原始单位；审计未声明换算'
      const observed = first(item.observed_duration_s, ev.observed_core_duration_s, ev.weak_subject_duration_s)
      sections.push({ title: '时长与边界' + (measurements.length > 1 ? ' · 测量 ' + (index + 1) : ''), fields: [
        { label: '证据口径', value: raw(first(measurement.measurement_kind, ev.review_basis)) },
        { label: '初筛区间', value: windowText(item.screening_bounds_s) },
        { label: '观察区间', value: windowText(first(timing.observed_window_s, ev.observed_window_s, item.observed_subject_s)) },
        { label: '支持区间', value: windowText(first(timing.supported_window_s, item.supported_window_s, ev.window_s)) },
        { label: '实测主体时长', value: decimal(observed, ' s') },
        { label: '可信时长下界', value: decimal(first(timing.duration_lower_bound_s, item.duration_lower_bound_s, ev.duration_lower_bound_s), ' s') },
        { label: '起点可辨识区间', value: windowText(first(timing.onset_bracket_s, ev.onset_bracket_s)) },
        { label: '终点可辨识区间', value: windowText(first(timing.recovery_bracket_s, ev.recovery_bracket_s)) },
        { label: '计时说明', value: raw(ev.time_axis_note) },
      ] })
      if (Array.isArray(ev.measured_weak_lobes) && ev.measured_weak_lobes.length) sections.push({ title: '原始主体波瓣幅度（逐项记录）', fields: [
        { label: '各波瓣峰谷差原值', value: raw(ev.measured_weak_lobes.map(item => record(item).excursion ?? null)) },
        { label: '单位', value: units },
      ] })
      if (present(before.peak_median) || present(after.peak_median)) sections.push({ title: '原始波瓣峰谷差参考（独立口径）', fields: [
        { label: '前参考幅度中位数', value: decimal(before.peak_median) }, { label: '前参考区间', value: windowText(before.window_s) },
        { label: '前参考质量', value: before.reference_quality_passed === true ? '通过' : before.reference_quality_passed === false ? '未通过' : '未记录' },
        { label: '后参考幅度中位数', value: decimal(after.peak_median) }, { label: '后参考区间', value: windowText(after.window_s) },
        { label: '后参考质量', value: after.reference_quality_passed === true ? '通过' : after.reference_quality_passed === false ? '未通过' : '未记录' },
        { label: '单位', value: units },
      ] })
      const measured = record(ev.metrics)
      for (const [key, label] of [['flow_p95_minus_p5', '原始 P95−P5'], ['ac_rms', '交流 RMS']]) {
        if (!(key in measured)) continue
        const metric = record(measured[key])
        sections.push({ title: label + '（同口径记录）', fields: [
          { label: '区间实测幅度', value: decimal(metric.value) }, { label: '引擎参考幅度', value: decimal(metric.reference) },
          { label: '剩余比例', value: fraction(metric.remaining_fraction) }, { label: '测量方法', value: raw(metric.scan_method) }, { label: '单位', value: units },
        ] })
      }
      if (present(ev.remaining_fractions) || present(before.metric_medians) || present(after.metric_medians)) sections.push({ title: '引擎记录比值/参考数组（不推断分母）', fields: [
        { label: '比值原值', value: raw(ev.remaining_fractions) }, { label: '前参考原值', value: raw(before.metric_medians) }, { label: '后参考原值', value: raw(after.metric_medians) },
        { label: '记录口径', value: raw(ev.review_basis) },
      ] })
    }
    if (item.stage === 'screening' && !measurements.length) sections.push({ title: '初筛时长记录', fields: [
      { label: '初筛区间', value: windowText(item.screening_bounds_s) }, { label: '实测主体时长', value: decimal(item.observed_duration_s, ' s') },
      { label: '支持区间', value: windowText(item.supported_window_s) }, { label: '可信时长下界', value: decimal(item.duration_lower_bound_s, ' s') },
      { label: '测量明细', value: '未记录；未从波形或候选边界反推。' },
    ] })
  }
  return sections
}

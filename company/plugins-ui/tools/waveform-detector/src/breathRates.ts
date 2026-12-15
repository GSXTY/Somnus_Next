/** Fields published in the Detector analysis packet. Older reports can omit a field. */
export type BreathFeature = {
  cycle_id?: number | string | null
  segment?: number | string | null
  start_s?: number | string | null
  end_s?: number | string | null
  inspiration_peak_s?: number
  inspiration_peak_value?: number
  RR_estimate_per_min?: number | string | null
  feature_valid?: boolean | number | string | null
  quality_flags?: string | null
}

export type BreathRate = {
  cycleId: number
  segment: number
  start: number
  end: number
  at: number
  rate: number
  connected: boolean
}

function numeric(value: unknown) {
  if (typeof value === 'number') return value
  return typeof value === 'string' && value.trim() ? Number(value) : NaN
}

function validFeature(feature: BreathFeature) {
  const valid = feature.feature_valid
  if (!(valid === true || valid === 1 || (typeof valid === 'string' && /^(true|1)$/i.test(valid.trim())))) return false
  // Detector's breath_features permits estimated within-second timing on an otherwise valid cycle.
  const flags = feature.quality_flags ?? ''
  return typeof flags === 'string' && flags.split(';').every(flag => !flag.trim() || flag.trim() === 'estimated_time')
}

export function buildBreathRates(features: readonly BreathFeature[] = [], missing: readonly [number, number][] = []) {
  const gaps = missing.filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .sort((a, b) => a[0] - b[0])
  const rows = features.map((feature, index) => ({ feature, index, start: numeric(feature?.start_s) }))
    .filter(row => Number.isFinite(row.start) && row.start >= 0)
    .sort((a, b) => a.start - b.start)
  const points: BreathRate[] = []
  let gapIndex = 0
  let lastIndex = -2
  for (const { feature, index, start } of rows) {
    const end = numeric(feature.end_s)
    const rate = numeric(feature.RR_estimate_per_min)
    if (!Number.isFinite(end) || end <= start || !Number.isFinite(rate) || rate <= 0 || !validFeature(feature)) continue
    while (gapIndex < gaps.length && gaps[gapIndex][1] <= start) gapIndex++
    if (gapIndex < gaps.length && gaps[gapIndex][0] < end) continue
    const cycleId = numeric(feature.cycle_id)
    const segment = numeric(feature.segment)
    const prev = points[points.length - 1]
    // Adjacent cycles in the engine share the exact same measured boundary.
    const connected = index === lastIndex + 1 && !!prev && prev.end === start
      && Number.isSafeInteger(segment) && segment >= 0 && prev.segment === segment
      && Number.isSafeInteger(cycleId) && prev.cycleId > 0 && cycleId === prev.cycleId + 1
    points.push({ cycleId, segment, start, end, at: start + (end - start) / 2, rate, connected })
    lastIndex = index
  }
  return points
}

/** First cycle whose end is strictly after time. A cursor in a gap has no reading. */
export function firstBreathAfter(points: readonly BreathRate[], time: number) {
  let lo = 0, hi = points.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (points[mid].end <= time) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function breathAt(points: readonly BreathRate[], time: number) {
  const point = points[firstBreathAfter(points, time)]
  return point && point.start <= time ? point : undefined
}


/** Peak-to-peak candidates published by the same Detector report. */
export type PeakCycle = {
  candidate_cycle_id?: number | string | null
  segment?: number | string | null
  start_s?: number | string | null
  end_s?: number | string | null
  interval_s?: number | string | null
  candidate_valid?: boolean | number | string | null
}
export const RATE_COLOR = '#16876c'
export const RATE_LABEL = '呼吸节律（逐周期估算，每分钟次数）'
export const LEGACY_RATE_LABEL = '呼吸节律（旧报告：分相周期估算，每分钟次数）'

/** Same points and continuity as Detector viewer.html, with explicit sampling-gap protection. */
export function buildPeakBreathRates(cycles: readonly PeakCycle[], missing: readonly [number, number][] = []) {
  const points: BreathRate[] = []
  let previous: BreathRate | undefined
  for (const cycle of cycles) {
    const start = numeric(cycle.start_s), end = numeric(cycle.end_s), interval = numeric(cycle.interval_s)
    const valid = cycle.candidate_valid
    const accepted = valid === true || valid === 1 || (typeof valid === 'string' && /^(true|1)$/i.test(valid.trim()))
    const interrupted = missing.some(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a && a < end && b > start)
    if (!accepted || !Number.isFinite(start) || start < 0 || !Number.isFinite(end) || end <= start
      || !Number.isFinite(interval) || interval <= 0 || interrupted) {
      previous = undefined
      continue
    }
    const segment = numeric(cycle.segment)
    const connected = !!previous && Number.isFinite(segment) && previous.segment === segment
      && Math.abs(previous.end - start) <= 1e-6
    const point = { cycleId: numeric(cycle.candidate_cycle_id), segment, start, end, at: start,
      rate: 60 / interval, connected }
    points.push(point)
    previous = point
  }
  return points
}

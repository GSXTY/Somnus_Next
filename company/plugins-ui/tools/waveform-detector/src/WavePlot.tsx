import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { lowerBound, makeClock, orderDisplayGroups, type Dataset, type Track } from './signal'
import type { ReviewEvent } from './reviewedEvents'
import { eventAppearance } from './eventAppearance'
import { denseEnvelopeIndices } from './waveEnvelope'
import { breathAt, buildBreathRates, buildPeakBreathRates, firstBreathAfter, RATE_COLOR, RATE_LABEL, LEGACY_RATE_LABEL, type PeakCycle, type BreathFeature, type BreathRate } from './breathRates'

/**
 * 多通道波形（结构对齐内置波形页）。
 *
 * 内置页每个通道组是独立的 <section class="wave-panel">：
 *   标题栏（通道 chip + 共用纵轴说明 + 管理通道菜单）+ 独立画布
 * 整页纵向滚动，合并组在 engineering 模式下是 420px 高，单通道 180px。
 * 这里按同样的结构重做，而不是把所有组画进一张大画布。
 */

export type Analysis = {
  peak_cycles?: PeakCycle[]
  cutoff?: number
  features?: BreathFeature[]
  markers?: { type?: string; time_s?: number; value?: number }[]
  pulses?: { peak_s?: number; peak_value?: number; prominence?: number }[]
  envelope?: { time_s?: number; amplitude?: number; reference?: number; ratio?: number; status?: string }[]
  candidates?: { candidate_id?: string; type?: string; start_s?: number; end_s?: number; duration_class?: string; cause?: string; status?: string; reason?: string; flow_excursion_remaining_fraction?: number; max_leak?: number }[]
  funnel?: Record<string, unknown>
  expert?: Record<string, unknown>
  missing?: [number, number][]
  plots_meta?: { name: string; count: number }[]
}

/** 与原版一致：合并组 420px，单通道 180px。 */
const PANEL_MERGED = 420
const PANEL_SINGLE = 180
const PAD_LEFT = 62
const PAD_RIGHT = 12
const PAD_TOP = 24
const PAD_BOTTOM = 28
const MIN_SPAN = 1
const DRAG_THRESHOLD = 4
const NO_TRACKS: Track[] = []
const FLOW_CHANNEL = /流量|流速|气流/
const NO_BREAKS: readonly number[] = []

export function boundViewport(from: number, span: number, duration: number) {
  const total = Math.max(0, duration)
  const width = Math.min(total, Math.max(MIN_SPAN, span))
  const left = Math.max(0, Math.min(from, total - width))
  return { from: left, to: left + width }
}

function nearestSample(times: Dataset['times'], at: number, breaks: readonly number[]) {
  const right = lowerBound(times, at)
  if (right === 0) return 0
  if (right < times.length && at < times[right] && breaks[lowerBound(breaks, right)] === right) return -1
  if (right === times.length || at - times[right - 1] <= times[right] - at) return right - 1
  return right
}

function sampleValue(value: number) {
  return Number.isFinite(value) ? String(Number(value.toPrecision(6))) : '缺失'
}

type Cursor = { ratio: number; at: number; index: number; time: string }

type EventBand = {
  event: ReviewEvent
  left: number
  right: number
  startsHere: boolean
  endsHere: boolean
  selected: boolean
}

// The first and last visible pixels belong to the same time scale as the canvas.
// Keep full event bounds for readout and hit testing, even when a band is clipped.
function visibleBands(events: readonly ReviewEvent[], selectedKey: string | undefined, from: number, to: number) {
  const bands: EventBand[] = []
  let selected: EventBand | undefined
  const span = to - from
  if (!(span > 0)) return bands
  for (const event of events) {
    const { start, end } = event
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end <= from || start >= to) continue
    const band = {
      event, left: (Math.max(start, from) - from) / span, right: (Math.min(end, to) - from) / span,
      startsHere: start >= from, endsHere: end <= to, selected: event.key === selectedKey,
    }
    if (band.selected) selected = band
    else bands.push(band)
  }
  if (selected) bands.push(selected)
  return bands
}

const EventBands = memo(function EventBands({ bands, clock }: {
  bands: readonly EventBand[]
  clock: (seconds: number) => string
}) {
  if (!bands.length) return null
  const active = bands[bands.length - 1]
  return <div className="wfd-event-layer" aria-hidden="true" style={{
    position: 'absolute', left: PAD_LEFT, right: PAD_RIGHT, top: 0, bottom: PAD_BOTTOM,
    pointerEvents: 'none', overflow: 'hidden',
  }}>
    {bands.map(({ event, left, right, startsHere, endsHere, selected }) => {
      const style = eventAppearance(event)
      const weight = selected ? 2 : 1
      const border = weight + 'px ' + style.line + ' ' + style.color
      // Inset edges keep sub-pixel intervals at their true width in an all-night view.
      const edges = [
        startsHere && 'inset ' + weight + 'px 0 ' + style.color,
        endsHere && 'inset -' + weight + 'px 0 ' + style.color,
      ].filter(Boolean).join(', ')
      return <div key={event.key} className="wfd-event-band" data-key={event.key} data-selected={selected} style={{
        position: 'absolute', top: PAD_TOP, bottom: 0, left: left * 100 + '%', width: (right - left) * 100 + '%',
        boxSizing: 'border-box', background: style.fill, borderTop: border, borderBottom: border,
        boxShadow: edges || undefined,
      }} />
    })}
    {active.selected && <span className="wfd-event-band-label" style={{
      position: 'absolute', top: 2, left: active.left <= 0.5 ? active.left * 100 + '%' : undefined,
      right: active.left > 0.5 ? (1 - active.right) * 100 + '%' : undefined,
      maxWidth: (active.left <= 0.5 ? 1 - active.left : active.right) * 100 + '%',
      boxSizing: 'border-box', whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden',
      background: eventAppearance(active.event).color, color: '#fff', font: '600 11px/18px sans-serif',
      borderRadius: 3, padding: '0 5px',
    }}>
      {active.event.id && active.event.id + ' · '}{eventAppearance(active.event).name} · {clock(active.event.start)} – {clock(active.event.end)}
    </span>}
  </div>
})

type Props = {
  dataset?: Dataset
  analysis?: Analysis
  visible: string[]
  viewport: { from: number; to: number }
  showRaw: boolean
  showRhythm: boolean
  showRate: boolean
  onHideRate: () => void
  events: readonly ReviewEvent[]
  selectedKey?: string
  onSelect: (key: string) => void
  onViewport: (next: { from: number; to: number }) => void
  onHover?: (ratio: number | undefined) => void
  onVisible: (names: string[]) => void
}

export function WavePlot({
  dataset, analysis, visible, viewport, showRaw, showRhythm, showRate, events, selectedKey,
  onSelect, onViewport, onHover, onVisible, onHideRate,
}: Props) {
  const clock = useMemo(() => makeClock(dataset?.start), [dataset?.start])
  const preciseClock = useMemo(() => makeClock(dataset?.start, true), [dataset?.start])
  const bands = useMemo(() => visibleBands(events, selectedKey, viewport.from, viewport.to),
    [events, selectedKey, viewport.from, viewport.to])
  const [hoverRatio, setHoverRatio] = useState<number>()
  const nextRatio = useRef<number>()
  const hoverFrame = useRef<number>()

  const moveCursor = useCallback((ratio: number | undefined) => {
    nextRatio.current = ratio
    if (hoverFrame.current !== undefined) return
    hoverFrame.current = requestAnimationFrame(() => {
      hoverFrame.current = undefined
      setHoverRatio(nextRatio.current)
      onHover?.(nextRatio.current)
    })
  }, [onHover])

  useEffect(() => {
    setHoverRatio(undefined)
    return () => {
      if (hoverFrame.current !== undefined) cancelAnimationFrame(hoverFrame.current)
      hoverFrame.current = undefined
    }
  }, [dataset])

  // All panels share one binary search per cursor frame. Their waveforms depend only on the view/data.
  const cursor = useMemo<Cursor | undefined>(() => {
    if (hoverRatio === undefined || !dataset?.times.length) return
    const at = viewport.from + hoverRatio * (viewport.to - viewport.from)
    const index = nearestSample(dataset.times, at, dataset.breakIndices ?? NO_BREAKS)
    return { ratio: hoverRatio, at, index, time: preciseClock(index < 0 ? at : dataset.times[index]) }
  }, [hoverRatio, viewport, dataset, preciseClock])

  const rates = useMemo(() => {
    if (!analysis) return
    const missing = [...(analysis.missing ?? [])]
    for (const i of dataset?.breakIndices ?? []) missing.push([dataset!.times[i - 1], dataset!.times[i]])
    return Array.isArray(analysis.peak_cycles) ? buildPeakBreathRates(analysis.peak_cycles, missing)
      : buildBreathRates(analysis.features, missing)
  }, [analysis, dataset?.breakIndices, dataset?.times])
  /** Keep the rate channel in the flow group's position even when users hide flow. */
  const panels = useMemo(() => {
    if (!dataset) return []
    const tracks = new Map(dataset.tracks.map(track => [track.name, track]))
    const grouped = new Set(dataset.groups.flat())
    const extraGroups = dataset.tracks.filter(track => !grouped.has(track.name)).map(track => [track.name])
    const result: { key: string; group: Track[]; rates?: BreathRate[] }[] = []
    const ratePanel = showRate && rates ? { key: 'rate', group: NO_TRACKS, rates } : undefined
    let inserted = false
    for (const names of orderDisplayGroups([...dataset.groups, ...extraGroups])) {
      const group = names.map(name => visible.includes(name) ? tracks.get(name) : undefined)
        .filter((track): track is Track => track !== undefined)
      if (group.length) result.push({ key: 'signals/' + names.join('+'), group })
      if (ratePanel && !inserted && names.some(name => FLOW_CHANNEL.test(name))) {
        result.push(ratePanel)
        inserted = true
      }
    }
    if (ratePanel && !inserted) result.push(ratePanel)
    return result
  }, [dataset, visible, showRate, rates])

  if (!dataset) {
    return <div className="wfd-empty">导入 CSV 后在这里显示波形（灰色为原始、彩色为滤波后）</div>
  }

  return <div className="wfd-panels">
    {panels.map(panel => (
      <WavePanel
        key={panel.key}
        dataset={dataset}
        analysis={analysis}
        group={panel.group}
        rates={panel.rates}
        onHideRate={onHideRate}
        viewport={viewport}
        showRaw={showRaw}
        showRhythm={showRhythm}
        bands={bands}
        clock={clock}
        preciseClock={preciseClock}
        onSelect={onSelect}
        onViewport={onViewport}
        cursor={cursor}
        onHover={moveCursor}
        onToggle={(name) => onVisible(
          visible.includes(name) ? visible.filter(item => item !== name) : [...visible, name],
        )}
      />
    ))}
    {!panels.length && <div className="wfd-empty">没有选中的通道</div>}
  </div>
}

/** 单个通道组：独立卡片 + 标题栏 + 自己的画布。 */
function WavePanel({
  dataset, analysis, group, rates, viewport, showRaw, showRhythm, bands, clock, preciseClock, cursor,
  onSelect, onViewport, onHover, onToggle, onHideRate,
}: {
  dataset: Dataset
  analysis?: Analysis
  group: Track[]
  rates?: readonly BreathRate[]
  onHideRate: () => void
  viewport: { from: number; to: number }
  showRaw: boolean
  showRhythm: boolean
  bands: readonly EventBand[]
  clock: (seconds: number) => string
  preciseClock: (seconds: number) => string
  cursor?: Cursor
  onSelect: (key: string) => void
  onViewport: (next: { from: number; to: number }) => void
  onHover: (ratio: number | undefined) => void
  onToggle: (name: string) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ id: number; x: number; y: number; from: number; span: number; moved: boolean }>()
  const [width, setWidth] = useState(900)

  const merged = group.length > 1
  const height = merged ? PANEL_MERGED : PANEL_SINGLE
  const viewRates = useMemo(() => {
    if (!rates) return
    const { from, to } = viewport
    const lo = Math.max(0, firstBreathAfter(rates, from) - 1)
    const hi = Math.min(rates.length, firstBreathAfter(rates, to) + 2)
    // Include the two clipped ends of a valid line, never draw into an adjacent gap.
    return rates.slice(lo, hi).filter((point, i) => {
      if (point.at < from) {
        const next = rates[lo + i + 1]
        return next?.connected && next.at >= from
      }
      if (point.at > to) return point.connected && rates[lo + i - 1]?.at <= to
      return true
    })
  }, [rates, viewport])
  const hoverRate = rates && cursor && cursor.index >= 0 ? breathAt(rates, cursor.at) : undefined

  useEffect(() => {
    const node = wrapRef.current
    if (!node) return
    const measure = () => setWidth(Math.max(1, node.clientWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = Math.min(window.devicePixelRatio || 1, 3)
    const pixels = Math.round(width * dpr)
    const rows = Math.round(height * dpr)
    if (canvas.width !== pixels) canvas.width = pixels
    if (canvas.height !== rows) canvas.height = rows
    canvas.style.height = `${height}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    const span = viewport.to - viewport.from
    const plotWidth = Math.max(1, width - PAD_LEFT - PAD_RIGHT)
    const dataHeight = height - PAD_TOP - PAD_BOTTOM
    const x = (seconds: number) => PAD_LEFT + ((seconds - viewport.from) / (span || 1)) * plotWidth
    const lo = Math.max(0, lowerBound(dataset.times, viewport.from) - 1)
    const hi = Math.min(dataset.times.length, lowerBound(dataset.times, viewport.to) + 2)
    const breaks = dataset.breakIndices ?? NO_BREAKS
    const firstBreak = lowerBound(breaks, lo)
    // Reuse exact block extrema when many samples map to each screen pixel.
    const seriesIndices = new Map<Float32Array, readonly number[] | undefined>()
    for (const track of group) {
      seriesIndices.set(track.filtered, denseEnvelopeIndices(track.filtered, lo, hi, plotWidth, breaks))
      if (showRaw) seriesIndices.set(track.raw, denseEnvelopeIndices(track.raw, lo, hi, plotWidth, breaks))
    }

    // 组内共用纵轴
    let min = Infinity
    let max = -Infinity
    for (const track of group) {
      const filteredIndices = seriesIndices.get(track.filtered)
      for (let offset = 0, count = filteredIndices?.length ?? hi - lo; offset < count; offset++) {
        const i = filteredIndices ? filteredIndices[offset] : lo + offset
        const value = track.filtered[i]
        if (Number.isFinite(value)) { min = Math.min(min, value); max = Math.max(max, value) }
      }
      const rawIndices = seriesIndices.get(track.raw)
      if (showRaw) for (let offset = 0, count = rawIndices?.length ?? hi - lo; offset < count; offset++) {
        const i = rawIndices ? rawIndices[offset] : lo + offset
        if (Number.isFinite(track.raw[i])) {
          min = Math.min(min, track.raw[i])
          max = Math.max(max, track.raw[i])
        }
      }
    }
    for (const point of viewRates ?? []) {
      min = Math.min(min, point.rate)
      max = Math.max(max, point.rate)
    }
    if (!Number.isFinite(min)) { min = 0; max = 1 }
    if (min === max || (viewRates && max - min < 0.1)) { min -= 0.5; max += 0.5 }
    const pad = (max - min) * 0.08
    min -= pad; max += pad
    if (viewRates) min = Math.max(0, min)
    const y = (value: number) => PAD_TOP + dataHeight - ((value - min) / (max - min)) * dataHeight

    // 网格 + 纵轴
    ctx.strokeStyle = '#dbe4df'
    ctx.lineWidth = 1
    ctx.fillStyle = '#4d655c'
    ctx.font = '11px Consolas, monospace'
    ctx.textAlign = 'right'
    ctx.textBaseline = 'middle'
    for (const part of [0, 0.25, 0.5, 0.75, 1]) {
      const at = Math.round(PAD_TOP + dataHeight * part) + 0.5
      ctx.beginPath(); ctx.moveTo(PAD_LEFT, at); ctx.lineTo(width - PAD_RIGHT, at); ctx.stroke()
      const value = max - (max - min) * part
      const decimals = Math.max(0, Math.ceil(-Math.log10((max - min) / 4)) + 1)
      const label = decimals > 4 ? value.toExponential(2) : value.toFixed(decimals)
      if (!viewRates || viewRates.length) ctx.fillText(label, PAD_LEFT - 6, at, PAD_LEFT - 9)
    }

    ctx.save()
    ctx.beginPath()
    ctx.rect(PAD_LEFT, PAD_TOP, plotWidth, dataHeight)
    ctx.clip()
    // Emit the envelope once per pixel column, preserving gaps and short peaks.
    function drawSeries(values: Float32Array, color: string, weight: number) {
      if (!ctx) return
      ctx.strokeStyle = color
      ctx.lineWidth = weight
      ctx.beginPath()
      let column = NaN
      let low = 0
      let high = 0
      let last = 0
      let nextBreak = firstBreak
      const finishColumn = () => {
        if (!Number.isFinite(column)) return
        ctx.lineTo(column, y(low))
        ctx.lineTo(column, y(high))
        ctx.lineTo(column, y(last))
      }
      const indices = seriesIndices.get(values)
      for (let offset = 0, count = indices?.length ?? hi - lo; offset < count; offset++) {
        const i = indices ? indices[offset] : lo + offset
        if (i === breaks[nextBreak]) {
          finishColumn()
          column = NaN
          nextBreak += 1
        }
        const value = values[i]
        if (!Number.isFinite(value)) {
          finishColumn()
          column = NaN
          continue
        }
        const px = Math.round(x(dataset.times[i])) + 0.5
        if (px !== column) {
          finishColumn()
          if (Number.isFinite(column)) ctx.lineTo(px, y(value))
          else ctx.moveTo(px, y(value))
          low = high = value
          column = px
        } else {
          low = Math.min(low, value)
          high = Math.max(high, value)
        }
        last = value
      }
      finishColumn()
      // Rounded caps keep an isolated valid sample visible.
      ctx.lineCap = 'round'
      ctx.stroke()
    }
    for (const track of group) {
      if (showRaw) drawSeries(track.raw, '#a5b1ac', 0.8)
      drawSeries(track.filtered, track.color, 1.25)
    }

    if (viewRates?.length) {
      ctx.strokeStyle = RATE_COLOR
      ctx.lineWidth = 1.25
      ctx.beginPath()
      for (const [i, point] of viewRates.entries()) {
        if (i && point.connected) ctx.lineTo(x(point.at), y(point.rate))
        else ctx.moveTo(x(point.at), y(point.rate))
      }
      ctx.stroke()
      // The marker remains visible when this is the only valid cycle between two gaps.
      ctx.fillStyle = RATE_COLOR
      ctx.beginPath()
      for (const point of viewRates) {
        const px = x(point.at), py = y(point.rate)
        ctx.moveTo(px + 2, py)
        ctx.arc(px, py, 2, 0, Math.PI * 2)
      }
      ctx.fill()
    }

    // 峰值点（画在流量通道上）
    const flowTrack = group.find(track => FLOW_CHANNEL.test(track.name))
    if (showRhythm && flowTrack && analysis?.features?.length) {
      ctx.fillStyle = 'rgba(31,95,168,.85)'
      for (const feature of analysis.features) {
        const at = feature.inspiration_peak_s
        if (at == null || !Number.isFinite(at) || at < viewport.from || at > viewport.to) continue
        const index = nearestSample(dataset.times, at, breaks)
        if (index < 0) continue
        const value = flowTrack.filtered[index]
        if (!Number.isFinite(value)) continue
        ctx.beginPath()
        ctx.arc(x(at), y(value), 2.5, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    // 呼吸周期竖线
    if (!rates && showRhythm && analysis?.features?.length) {
      ctx.setLineDash([2, 3])
      ctx.strokeStyle = 'rgba(31,95,168,.4)'
      ctx.lineWidth = 1
      for (const feature of analysis.features) {
        const start = Number(feature.start_s)
        if (!Number.isFinite(start) || start < viewport.from || start > viewport.to) continue
        const px = Math.round(x(start)) + 0.5
        ctx.beginPath(); ctx.moveTo(px, PAD_TOP); ctx.lineTo(px, PAD_TOP + dataHeight); ctx.stroke()
      }
      ctx.setLineDash([])
    }

    ctx.restore()
    ctx.strokeStyle = '#8a9e94'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(PAD_LEFT + 0.5, PAD_TOP)
    ctx.lineTo(PAD_LEFT + 0.5, height - PAD_BOTTOM + 0.5)
    ctx.lineTo(width - PAD_RIGHT, height - PAD_BOTTOM + 0.5)
    ctx.stroke()
    ctx.fillStyle = '#4d655c'
    ctx.font = '11px Consolas, monospace'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    const steps = Math.max(1, Math.min(4, Math.floor(plotWidth / 118)))
    for (let tick = 0; tick <= steps; tick += 1) {
      const part = tick / steps
      const px = PAD_LEFT + plotWidth * part
      ctx.textAlign = part === 0 ? 'left' : part === 1 ? 'right' : 'center'
      const at = viewport.from + span * part
      ctx.fillText(span <= 10 ? preciseClock(at) : clock(at), px, height - 7)
    }
  }, [analysis, clock, preciseClock, dataset, group, rates, viewRates, height, showRaw, showRhythm, viewport, width])

  useEffect(() => { draw() }, [draw])

  const ratioAt = useCallback((clientX: number, clientY: number) => {
    const rect = wrapRef.current?.getBoundingClientRect()
    if (!rect || clientY < rect.top + PAD_TOP || clientY > rect.bottom - PAD_BOTTOM) return
    const ratio = (clientX - rect.left - PAD_LEFT) / Math.max(1, rect.width - PAD_LEFT - PAD_RIGHT)
    return ratio >= 0 && ratio <= 1 ? ratio : undefined
  }, [])

  // A native non-passive listener lets a wheel gesture zoom here without scrolling the page.
  useEffect(() => {
    const node = wrapRef.current
    if (!node) return
    let current = viewport
    const wheel = (event: WheelEvent) => {
      const ratio = ratioAt(event.clientX, event.clientY)
      if (ratio === undefined || !event.deltaY) return
      event.preventDefault()
      const span = current.to - current.from
      const factor = event.deltaY > 0 ? 1.25 : 0.8
      const width = boundViewport(0, span * factor, dataset.duration).to
      const anchor = current.from + span * ratio
      const next = boundViewport(anchor - width * ratio, width, dataset.duration)
      if (next.from !== current.from || next.to !== current.to) onViewport(next)
      current = next
      onHover(ratio)
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  }, [dataset.duration, onHover, onViewport, ratioAt, viewport])

  return <section className="wfd-panel-card" data-channel={rates ? 'breath-rate' : undefined}>
    <header className="wfd-panel-head">
      <div className="wfd-legend">
        {rates && <button type="button" className="wfd-legend-chip" onClick={onHideRate} title="点击隐藏呼吸频率">
          <i style={{ background: RATE_COLOR }} />{Array.isArray(analysis?.peak_cycles) ? RATE_LABEL : LEGACY_RATE_LABEL}
        </button>}
        {group.map(track => (
          <button key={track.name} type="button" className="wfd-legend-chip"
            onClick={() => onToggle(track.name)} title="点击隐藏该通道">
            <i style={{ background: track.color }} />
            {track.name}
          </button>
        ))}
      </div>
      {merged && <span className="wfd-axis-note">共用纵轴</span>}
      {rates && <span className="wfd-axis-note">次/分 · 每点对应一个有效周期</span>}
    </header>
    {rates && <p className="wfd-rate-note" style={{ margin: '0 12px 6px', fontSize: 11, color: '#4d655c' }}>
      {Array.isArray(analysis?.peak_cycles)
        ? '与同批次 Detector 报告一致：60 ÷ 相邻两峰间隔（秒），每点标在起始峰；无效周期或数据缺口处断开。'
        : '旧结果缺少峰间周期数据，当前显示分相周期频率，点位为周期中点；重新获取检测结果后可与原报告对齐。'}
      {' 横轴有记录时间时显示时钟，否则为相对时间；下方秒数用于对照原报告。'}
    </p>}
    <div className="wfd-canvas-wrap" ref={wrapRef}
      onPointerDown={event => {
        if (event.button !== 0 || dragRef.current || ratioAt(event.clientX, event.clientY) === undefined) return
        dragRef.current = {
          id: event.pointerId, x: event.clientX, y: event.clientY,
          from: viewport.from, span: viewport.to - viewport.from, moved: false,
        }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={event => {
        const drag = dragRef.current
        if (!drag) {
          onHover(ratioAt(event.clientX, event.clientY))
          return
        }
        if (drag.id !== event.pointerId) return
        if (!drag.moved) {
          if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_THRESHOLD) return
          drag.moved = true
          onHover(undefined)
        }
        const delta = (drag.x - event.clientX) / Math.max(1, width - PAD_LEFT - PAD_RIGHT) * drag.span
        const next = boundViewport(drag.from + delta, drag.span, dataset.duration)
        if (next.from !== viewport.from || next.to !== viewport.to) onViewport(next)
      }}
      onPointerUp={event => {
        const drag = dragRef.current
        if (drag?.id !== event.pointerId || !drag) return
        dragRef.current = undefined
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
        const ratio = ratioAt(event.clientX, event.clientY)
        onHover(event.pointerType === 'touch' ? undefined : ratio)
        if (drag.moved || Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= DRAG_THRESHOLD || ratio === undefined) return
        const at = viewport.from + (viewport.to - viewport.from) * ratio
        // Topmost visible band wins; adjacent intervals share only a drawing edge.
        for (let i = bands.length - 1; i >= 0; i -= 1) {
          const item = bands[i].event
          if (at >= item.start && (at < item.end || (at === dataset.duration && at === item.end))) {
            onSelect(item.key)
            break
          }
        }
      }}
      onLostPointerCapture={event => {
        if (dragRef.current?.id !== event.pointerId) return
        dragRef.current = undefined
        onHover(undefined)
      }}
      onPointerCancel={event => {
        if (dragRef.current?.id === event.pointerId) dragRef.current = undefined
        onHover(undefined)
      }}
      onPointerLeave={() => {
        if (!dragRef.current) onHover(undefined)
      }}>
      <EventBands bands={bands} clock={preciseClock} />
      <canvas ref={canvasRef} style={{ position: 'relative' }} />
      {rates && !rates.length && <span className="wfd-axis-note" style={{
        position: 'absolute', left: PAD_LEFT + 8, top: PAD_TOP + 8, pointerEvents: 'none',
      }}>暂无有效呼吸周期</span>}
      {cursor && <i className="wfd-cursor-line" aria-hidden="true" style={{
        top: PAD_TOP, bottom: PAD_BOTTOM, left: PAD_LEFT + cursor.ratio * Math.max(1, width - PAD_LEFT - PAD_RIGHT),
      }} />}
    </div>
    <div className="wfd-sample-values">
      <span className="wfd-sample-time">
        时间 {cursor ? (rates ? preciseClock(cursor.at) : cursor.time) : '—'}
        {!rates && <> · 采样 {cursor && cursor.index >= 0 ? '#' + (cursor.index + 1) : '—'}</>}
        {cursor && cursor.index < 0 && ' · 数据缺口'}
      </span>
      {rates ? <span className="wfd-sample-value wfd-sample-rate">
        <span className="wfd-sample-name">周期 {hoverRate && Number.isSafeInteger(hoverRate.cycleId) ? '#' + hoverRate.cycleId : '—'} · {hoverRate ? sampleValue(hoverRate.rate) : '—'} 次/分</span>
        <span className="wfd-sample-number">{Array.isArray(analysis?.peak_cycles) ? '起始峰' : '周期中点'} {hoverRate ? preciseClock(hoverRate.at) : '—'}（相对 {hoverRate ? sampleValue(hoverRate.at) : '—'} s）</span>
      </span> : group.map(track => <span key={track.name} className="wfd-sample-value">
        <span className="wfd-sample-name">{track.name}</span>
        <span className="wfd-sample-number">滤波 {cursor && cursor.index >= 0 ? sampleValue(track.filtered[cursor.index]) : '—'}</span>
        {showRaw && <span className="wfd-sample-number">原始 {cursor && cursor.index >= 0 ? sampleValue(track.raw[cursor.index]) : '—'}</span>}
      </span>)}
    </div>
  </section>
}

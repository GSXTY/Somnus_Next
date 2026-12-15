import * as React from 'react'
import { makeClock, type Dataset } from './signal'

type Viewport = { from: number; to: number }
type Props = {
  dataset: Dataset
  viewport: Viewport
  onViewport: (view: Viewport) => void
}

const COLUMNS = 1024
const HEIGHT = 48

/** 按实际时间分桶，保留窄峰及采样空档。 */
function overviewPath(times: Dataset['times'], values: Float32Array, duration: number, breaks: readonly number[]) {
  const buckets: { column: number; segment: number; low: number; high: number }[] = []
  let segment = 0
  let nextBreak = 0
  let missing = false
  let minimum = Infinity
  let maximum = -Infinity
  const count = Math.min(times.length, values.length)

  for (let i = 0; i < count; i += 1) {
    if (i === breaks[nextBreak]) { segment += 1; nextBreak += 1 }
    const time = times[i]
    const value = values[i]
    if (!Number.isFinite(time) || !Number.isFinite(value) || time < 0 || time > duration) {
      if (!missing) segment += 1
      missing = true
      continue
    }
    missing = false
    const column = duration ? Math.round(time / duration * (COLUMNS - 1)) : 0
    const last = buckets[buckets.length - 1]
    if (last && last.column === column && last.segment === segment) {
      if (value < last.low) last.low = value
      if (value > last.high) last.high = value
    } else {
      buckets.push({ column, segment, low: value, high: value })
    }
    if (value < minimum) minimum = value
    if (value > maximum) maximum = value
  }

  if (minimum === Infinity) return ''
  const y = (value: number) => maximum === minimum ? HEIGHT / 2
    : 4 + (maximum - value) / (maximum - minimum) * (HEIGHT - 8)
  const strokes: string[] = []
  let previousMid = 0
  for (let i = 0; i < buckets.length; i += 1) {
    const { column, segment, high: max, low: min } = buckets[i]
    const high = y(max)
    const low = y(min)
    const mid = (high + low) / 2
    // 圆形线帽让孤立采样点和恒定通道也可见。
    strokes.push(`M${column} ${high.toFixed(2)}V${low.toFixed(2)}`)
    const previous = buckets[i - 1]
    if (previous && previous.segment === segment && previous.column + 1 === column) {
      strokes.push(`M${previous.column} ${previousMid.toFixed(2)}L${column} ${mid.toFixed(2)}`)
    }
    previousMid = mid
  }
  return strokes.join('')
}

type Pointer = React.PointerEvent<HTMLDivElement>

export function RecordOverview({ dataset, viewport, onViewport }: Props) {
  const duration = Number.isFinite(dataset.duration) ? Math.max(0, dataset.duration) : 0
  const track = React.useMemo(() => {
    const byName = new Map(dataset.tracks.map(item => [item.name, item]))
    return byName.get('流量') ?? dataset.groups.flat().map(name => byName.get(name)).find(Boolean) ?? dataset.tracks[0]
  }, [dataset.tracks, dataset.groups])
  const raw = track?.raw
  const path = React.useMemo(() => raw ? overviewPath(dataset.times, raw, duration, dataset.breakIndices ?? []) : '',
    [dataset.times, dataset.breakIndices, raw, duration])
  const timeLabel = React.useMemo(() => makeClock(dataset.start, true), [dataset.start])
  const span = Math.min(duration, Math.max(0, viewport.to - viewport.from))
  const lastStart = duration - span
  const from = Math.min(lastStart, Math.max(0, viewport.from))
  const movable = span > 0 && lastStart > 0
  const selection = `${timeLabel(from)} – ${timeLabel(from + span)}`
  const drag = React.useRef<{ id: number; offset: number; startX: number; moved: boolean } | null>(null)

  function move(start: number) {
    const next = Math.min(lastStart, Math.max(0, start))
    if (movable && next !== from) onViewport({ from: next, to: next + span })
  }

  function pointerTime(event: Pointer) {
    const box = event.currentTarget.getBoundingClientRect()
    return Math.min(1, Math.max(0, (event.clientX - box.left) / Math.max(1, box.width))) * duration
  }

  function startDrag(event: Pointer) {
    if (!movable || event.button !== 0 || drag.current) return
    const time = pointerTime(event)
    const inside = time >= from && time <= from + span
    const start = inside ? from : Math.min(lastStart, Math.max(0, time - span / 2))
    drag.current = { id: event.pointerId, offset: time - start, startX: event.clientX, moved: false }
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    move(start)
  }

  function moveDrag(event: Pointer) {
    const active = drag.current
    if (active?.id !== event.pointerId) return
    if (Math.abs(event.clientX - active.startX) >= 3) active.moved = true
    if (active.moved) move(pointerTime(event) - active.offset)
  }

  function finishDrag(event: Pointer) {
    const active = drag.current
    if (active?.id !== event.pointerId) return
    const dragged = active.moved || Math.abs(event.clientX - active.startX) >= 3
    move(pointerTime(event) - (dragged ? active.offset : span / 2))
    drag.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  function cancelDrag(event: Pointer) {
    if (drag.current?.id === event.pointerId) drag.current = null
  }

  function keyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!movable) return
    const step = span / 10
    let start: number
    switch (event.key) {
      case 'ArrowLeft': case 'ArrowDown': start = from - step; break
      case 'ArrowRight': case 'ArrowUp': start = from + step; break
      case 'PageDown': start = from - span; break
      case 'PageUp': start = from + span; break
      case 'Home': start = 0; break
      case 'End': start = lastStart; break
      default: return
    }
    event.preventDefault()
    move(start)
  }

  return <section className="wfd-overview" aria-label="全程概览">
    <div className="wfd-overview-head">
      <strong>全程概览{track && ` · ${track.name}`}</strong>
      <span>当前窗口 {selection}</span>
    </div>
    <div className="wfd-overview-track" role="slider" tabIndex={movable ? 0 : -1}
      aria-label="全程概览时间窗口" aria-orientation="horizontal" aria-disabled={!movable}
      aria-valuemin={0} aria-valuemax={lastStart} aria-valuenow={from} aria-valuetext={selection}
      title="点击定位，拖动窗口，或用方向键移动"
      onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={finishDrag}
      onLostPointerCapture={cancelDrag} onPointerCancel={cancelDrag} onKeyDown={keyDown}>
      <svg aria-hidden="true" focusable="false" viewBox={`0 0 ${COLUMNS - 1} ${HEIGHT}`}
        preserveAspectRatio="none" width="100%" height={HEIGHT} style={{ display: 'block' }}>
        <path d={path} fill="none" stroke={track?.color || 'currentColor'} strokeWidth={1}
          strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="wfd-overview-window" aria-hidden="true" style={{
        left: `${duration ? from / duration * 100 : 0}%`,
        width: `${duration ? span / duration * 100 : 0}%`,
      }} />
      {!path && <span className="wfd-overview-empty">无有效采样</span>}
    </div>
    <div className="wfd-overview-axis">
      <span>{timeLabel(0)}</span><span>{timeLabel(duration)}</span>
    </div>
  </section>
}

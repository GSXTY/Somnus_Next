import * as React from 'react'
import { DecisionEvidence } from './CandidateEvidenceDetails'
import { eventAppearance } from './eventAppearance'
import { eventTypeKey, eventTypeLabel, isEventVisible, type ReviewEvent } from './reviewedEvents'

type Group = ReviewEvent['group']
type EventType = Pick<ReviewEvent, 'group' | 'type'>

type Props = {
  events: ReviewEvent[]
  filter: string
  onFilter: (value: string) => void
  onExportType: (filter: string) => void
  selectedKey?: string
  onSelect: (key: string) => void
  clock: (seconds: number) => string
  children?: React.ReactNode
  evidenceNote?: string
}

const GROUPS: { key: Group; label: string }[] = [
  { key: 'respiratory', label: '正式呼吸事件' },
  { key: 'device', label: '设备事件' },
  { key: 'excluded', label: '复核排除' },
  { key: 'auxiliary', label: '辅助波形' },
  { key: 'screening', label: '初筛未准入' },
  { key: 'unresolved', label: '复核待核（含证据不足）' },
  { key: 'merged', label: '已合并记录' },
]

const STANDARD_TYPES: EventType[] = [
  { group: 'respiratory', type: 'near_absent' },
  { group: 'respiratory', type: 'reduced' },
  { group: 'device', type: 'data_gap' },
]

function secondsText(seconds: number) {
  return Number.isFinite(seconds) ? Number(seconds.toFixed(3)).toString() : '未记录'
}

function eventTime(seconds: number, clock: Props['clock']) {
  if (!Number.isFinite(seconds)) return '未记录时间'
  const label = clock(seconds)
  if (/\d:\d\d\.\d+$/.test(label) || Number.isInteger(seconds)) return label
  return `${label} (+${secondsText(seconds)} s)`
}

export function ReviewedEventList({ events, filter, onFilter, onExportType, selectedKey, onSelect, clock, children, evidenceNote }: Props) {
  const { options, allCount } = React.useMemo(() => {
    const options = new Map<string, { eventType: EventType; count: number }>(
      STANDARD_TYPES.map(eventType => [eventTypeKey(eventType), { eventType, count: 0 }])
    )
    let allCount = 0
    for (const event of events) {
      const key = eventTypeKey(event)
      options.set(key, { eventType: event, count: (options.get(key)?.count ?? 0) + 1 })
      if (isEventVisible(event, 'all')) allCount++
    }
    return { options, allCount }
  }, [events])
  const { groups, ordered } = React.useMemo(() => {
    const groups: Record<Group, ReviewEvent[]> = { respiratory: [], device: [], excluded: [], auxiliary: [], screening: [], unresolved: [], merged: [] }
    for (const event of events) {
      if (isEventVisible(event, filter)) groups[event.group].push(event)
    }
    const ordered = GROUPS.flatMap(({ key }) => groups[key])
    return { groups, ordered }
  }, [events, filter])
  const selectedIndex = ordered.findIndex(event => event.key === selectedKey)
  const filterGroup = options.get(filter)?.eventType.group
  const activeGroup = filterGroup ?? ordered[selectedIndex]?.group
  const [expanded, setExpanded] = React.useState<Record<Group, boolean>>({
    respiratory: true, device: false, excluded: false, auxiliary: false, screening: false, unresolved: false, merged: false,
  })
  const [collapsedKey, setCollapsedKey] = React.useState<string>()
  const detailId = React.useId()
  React.useEffect(() => { setCollapsedKey(undefined) }, [selectedKey])
  const selectOrToggle = React.useCallback((key: string) => {
    if (key === selectedKey) {
      setCollapsedKey(current => current === key ? undefined : key)
      return
    }
    setCollapsedKey(undefined)
    onSelect(key)
  }, [selectedKey, onSelect])
  const listRef = React.useRef<HTMLDivElement>(null)
  const selectedRef = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => {
    if (activeGroup) {
      setExpanded(current => current[activeGroup] ? current : { ...current, [activeGroup]: true })
    }
  }, [activeGroup, selectedKey, filter])
  React.useLayoutEffect(() => {
    const list = listRef.current
    const button = selectedRef.current
    if (!button || !list) return
    const row = button.getBoundingClientRect()
    const viewport = list.getBoundingClientRect()
    if (row.top < viewport.top || row.height > list.clientHeight) {
      list.scrollTop += row.top - viewport.top
    } else if (row.bottom > viewport.bottom) {
      list.scrollTop += row.bottom - viewport.bottom
    }
  }, [selectedKey, expanded, events, filter])

  // Panning changes viewport, not event rows. Reuse the complete list subtree.
  const rowsView = React.useMemo(() => (
    <div className="wfd-reviewed-list" ref={listRef}>
      {GROUPS.map(({ key, label }) => {
        const rows = groups[key]
        if (!rows.length && key !== (filter === 'all' ? 'respiratory' : filterGroup)) return null
        return <section className="wfd-reviewed-group" key={key}>
          <h3>
            <button type="button" className="wfd-reviewed-toggle" aria-expanded={expanded[key]}
              onClick={() => setExpanded(current => ({ ...current, [key]: !current[key] }))}>
              {label}<span>{rows.length}</span>
            </button>
          </h3>
          {expanded[key] && <div className="wfd-reviewed-rows">
            {!rows.length && <p className="wfd-muted">
              {filter === 'all' ? '本次结果没有正式呼吸事件。' : '本次结果没有此类型的事件。'}
            </p>}
            {rows.map(event => {
              const selected = event.key === selectedKey
              const detailOpen = selected && collapsedKey !== event.key
              const start = eventTime(event.start, clock)
              const end = eventTime(event.end, clock)
              return <React.Fragment key={event.key}><button type="button" className="wfd-event wfd-reviewed-event"
                style={{ '--wfd-event-color': eventAppearance(event).color, '--wfd-event-fill': eventAppearance(event).fill } as React.CSSProperties}
                ref={selected ? selectedRef : undefined}
                aria-current={selected ? 'true' : undefined}
                aria-expanded={event.group !== 'device' ? detailOpen : undefined}
                aria-controls={selected && event.group !== 'device' ? detailId : undefined}
                onClick={() => selectOrToggle(event.key)}>
                <span className="wfd-event-type">
                  {event.id && <span className="wfd-reviewed-id">{event.id}</span>}
                  <strong>{eventTypeLabel(event)}</strong>
                  {selected && event.group !== 'device' && <small className="wfd-detail-toggle">{detailOpen ? '收起详情' : '展开详情'}</small>}
                </span>
                <span className="wfd-event-time"><time>{start}</time> – <time>{end}</time></span>
                <span className="wfd-event-dur">{secondsText(event.duration)} s</span>
                {detailOpen && event.reason && <span className="wfd-reviewed-reason">{event.reason}</span>}
              </button>
              {selected && event.group !== 'device' && <div id={detailId} hidden={!detailOpen}>
                {detailOpen && <DecisionEvidence event={event} />}
              </div>}
              </React.Fragment>
            })}
          </div>}
        </section>
      })}
    </div>
  ), [groups, expanded, selectedKey, collapsedKey, detailId, clock, selectOrToggle, filter, filterGroup])

  return <aside id="wfd-results" className="wfd-panel wfd-reviewed-panel" aria-label="Detector 结果">
    <div className="wfd-results-head">
      <h2>检测结果</h2>
      {ordered.length > 0 && <div className="wfd-stepper" aria-label="事件定位">
        <button type="button" className="wfd-btn small" disabled={selectedIndex <= 0}
          onClick={() => onSelect(ordered[selectedIndex - 1].key)}>上一条</button>
        <button type="button" className="wfd-btn small" disabled={selectedIndex >= ordered.length - 1}
          onClick={() => onSelect(ordered[selectedIndex + 1].key)}>下一条</button>
      </div>}
    </div>
    <label className="wfd-mode wfd-type-filter">
      事件类型
      <select aria-label="筛选事件类型" value={filter} onChange={event => onFilter(event.currentTarget.value)}>
        <option value="all">全部事件（呼吸及设备） · {allCount}</option>
        {GROUPS.map(({ key, label }) => {
          const groupOptions = [...options.entries()].filter(([, { eventType }]) => eventType.group === key)
          return groupOptions.length > 0 && <optgroup label={label} key={key}>
            {groupOptions.map(([value, { eventType, count }]) =>
              <option value={value} key={value}>{eventTypeLabel(eventType)} · {count}</option>)}
          </optgroup>
        })}
      </select>
    </label>
    {evidenceNote && <p className="wfd-muted" role="note">{evidenceNote}</p>}
    {rowsView}
    <div className="wfd-reviewed-footer">
      <button type="button" className="wfd-btn small wfd-type-export" data-export-type={filter} title={ordered.some(event => !event.publishedRow) ? '此类别没有可用的原始发布 CSV，不生成推断数据。' : undefined} disabled={!ordered.length || ordered.some(event => !event.publishedRow)}
        onClick={() => onExportType(filter)}>{filter === 'all' ? '导出全部事件' : '导出当前类型 CSV'}</button>
      {children}
    </div>
  </aside>
}

import type { ReviewEvent } from './reviewedEvents'
import { eventTypeLabel } from './reviewedEvents'

type EventType = Pick<ReviewEvent, 'group' | 'type'>
const groups = {
  respiratory: { color: '#176a5c', fill: 'rgba(23,106,92,.10)', line: 'solid' },
  device: { color: '#92560d', fill: 'rgba(146,86,13,.10)', line: 'dashed' },
  excluded: { color: '#566374', fill: 'rgba(86,99,116,.08)', line: 'dotted' },
  screening: { color: '#7b6139', fill: 'rgba(123,97,57,.08)', line: 'dotted' },
  unresolved: { color: '#7b5a16', fill: 'rgba(123,90,22,.08)', line: 'dashed' },
  merged: { color: '#59658a', fill: 'rgba(89,101,138,.08)', line: 'dotted' },
  auxiliary: { color: '#695095', fill: 'rgba(105,80,149,.10)', line: 'dashed' },
} as const

/** One palette for both the event list and waveform annotations. */
export function eventAppearance(event: EventType) {
  const base = groups[event.group]
  const color = event.group === 'respiratory' && event.type === 'near_absent' ? '#b23a48'
    : event.group === 'respiratory' && event.type === 'reduced' ? '#2563a6' : base.color
  const fill = color === '#b23a48' ? 'rgba(178,58,72,.12)'
    : color === '#2563a6' ? 'rgba(37,99,166,.12)' : base.fill
  return { ...base, color, fill, name: eventTypeLabel(event) }
}

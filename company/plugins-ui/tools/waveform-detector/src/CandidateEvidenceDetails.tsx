import * as React from 'react'
import type { ReviewEvent } from './reviewedEvents'
import { evidenceSections } from './decisionEvidence'

export function DecisionEvidence({ event }: { event: ReviewEvent }) {
  const sections = React.useMemo(() => evidenceSections(event).sort((a, b) => Number(b.title.endsWith('判定记录') || b.title === '初筛准入记录') - Number(a.title.endsWith('判定记录') || a.title === '初筛准入记录')), [event])
  return <section className="wfd-decision-evidence" aria-label="当前候选判定证据" tabIndex={0}>
    <h4>判定证据 · {event.id || '未记录标识'}</h4>
    {event.evidenceNote && <p role="note">{event.evidenceNote}</p>}
    <p>以下数值来自本批次已发布记录，未重新计算。各测量口径独立列示；未记录不等于正常或已排除。</p>
    {sections.map((section, index) => <section key={index}>
      <h5>{section.title}</h5>
      <dl>{section.fields.map(field => <React.Fragment key={field.label}>
        <dt>{field.label}</dt><dd>{field.value}</dd>
      </React.Fragment>)}</dl>
    </section>)}
    <p>可信时长下界是工程可辨识范围的下界，并非统计置信区间；原始设备单位未声明换算时，不标为 L/min。</p>
  </section>
}

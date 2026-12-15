import { useState } from 'react'
import type { Dashboard } from '../../../page_design/frontend/src/shared/types'
import { formatNumber } from '../../../page_design/frontend/src/shared/logic.mjs'
import { finiteValue } from './homePresentation'
import { dailyCSV, metricMagnitude, queryContext, rankedDates, sortedDailyRows, type DailyColumn, type DailyRow, type PeriodMetric } from './homeAnalysis'

export function PeriodSummary({ metrics, days = 7 }: { metrics: PeriodMetric[]; days?: 7 | 14 | 30 }) {
  const label = (metric: PeriodMetric) => metric.unit === '人日' ? '累计上报人日'
    : metric.unit === '小时 / 人日' ? '人日平均时长'
    : metric.unit === '小时' ? '累计上报时长' : metric.label.replace(/^已返回/, '累计')
  return <section className="ch-card ch-period-panel" aria-label="期间上报摘要">
    <div className="ch-panel-heading"><h2>近 {days} 天汇总</h2><span className="ch-meta-label">按已返回数据计算</span></div>
    <div className="ch-period-grid">{metrics.map(metric => <article key={metric.label}>
      <h3>{label(metric)}</h3><div className="ch-period-value">{formatNumber(metric.value, metric.digits)}{metric.value !== null && <small>{metric.unit}</small>}</div><details className="ch-metric-help"><summary aria-label={`${label(metric)}的统计说明`}>统计说明</summary><p>{metric.note}</p></details>
    </article>)}</div>
  </section>
}

export function DailyMatrix({ columns, rows, selectedDate, onSelectDate }: { columns: DailyColumn[]; rows: DailyRow[]; selectedDate: string; onSelectDate: (date: string) => void }) {
  return <section className="ch-card ch-matrix-panel" aria-label="每日指标矩阵">
    <div className="ch-panel-heading"><h2>每日指标矩阵</h2><span className="ch-meta-label">{rows.length} 天</span></div>
    <div className="ch-table-scroll ch-matrix-scroll" tabIndex={0} role="region" aria-label="每日指标矩阵，可横向滚动">
      <table className="ch-matrix-table"><thead><tr><th scope="col">指标 / 日期</th>{rows.map(row => <th scope="col" key={row.date}><button type="button" className="ch-date-action" aria-pressed={selectedDate === row.date} onClick={() => onSelectDate(selectedDate === row.date ? '' : row.date)} title={row.date}>{row.date.slice(5)}</button></th>)}</tr></thead>
        <tbody>{columns.map((column, index) => <tr key={column.key} data-metric-color={index % 4}><th scope="row">{column.label}<small>{column.unit}</small></th>{rows.map(row => {
          const value = finiteValue(row.values[column.key]); const magnitude = metricMagnitude(rows, column.key, value)
          return <td key={row.date}><button type="button" className="ch-matrix-cell" data-missing={value === null || undefined} data-level={magnitude === null ? undefined : Math.min(3, Math.floor(magnitude * 3))} aria-pressed={selectedDate === row.date} aria-label={`${row.date}，${column.label}，${value === null ? '暂无数据' : `${formatNumber(value, column.digits)} ${column.unit}`}`} onClick={() => onSelectDate(selectedDate === row.date ? '' : row.date)}>{formatNumber(value, column.digits)}</button></td>
        })}</tr>)}</tbody></table>
      {!rows.length && <div className="ch-table-empty">暂无每日记录</div>}
    </div>
    <div className="ch-matrix-legend"><span><i />数值：低 → 高</span><span>— 未知</span></div>
  </section>
}

export function DateRanking({ columns, rows, selectedDate, onSelectDate }: { columns: DailyColumn[]; rows: DailyRow[]; selectedDate: string; onSelectDate: (date: string) => void }) {
  const [metric, setMetric] = useState(columns[0]?.key || '')
  const selected = columns.find(column => column.key === metric) || columns[0]
  const ranked = selected ? rankedDates(rows, selected.key) : []
  return <section className="ch-card ch-ranking-panel" data-metric-color={Math.max(0, columns.findIndex(column => column.key === selected?.key)) % 4} aria-label="上报日期排行">
    <div className="ch-panel-heading"><h2>日期排行</h2></div>
    <label className="ch-sr-only" htmlFor="ch-ranking-metric">排行指标</label><select id="ch-ranking-metric" className="ch-control ch-rank-select" value={selected?.key || ''} onChange={event => setMetric(event.target.value)} disabled={!columns.length}>{columns.map(column => <option key={column.key} value={column.key}>{column.label}（{column.unit}）</option>)}</select>
    <div className="ch-ranking-list">{ranked.map((row, index) => <button type="button" key={row.date} className="ch-rank-row" aria-pressed={selectedDate === row.date} onClick={() => onSelectDate(selectedDate === row.date ? '' : row.date)}>
      <span className="ch-rank-number">{index + 1}</span><span className="ch-rank-date">{row.date}<i><b style={{ width: `${100 * (metricMagnitude(rows, selected!.key, row.values[selected!.key]) || 0)}%` }} /></i></span><strong>{formatNumber(row.values[selected!.key], selected!.digits)}<small>{selected!.unit}</small></strong>
    </button>)}{!ranked.length && <div className="ch-table-empty">该指标暂无可排序数值</div>}</div>
  </section>
}

export function DataObservations({ observations, onSelectDate }: { observations: { title: string; text: string; date?: string }[]; onSelectDate: (date: string) => void }) {
  return <section className="ch-card ch-observations" aria-label="当前数据观察">
    <div className="ch-panel-heading"><h2>数据观察</h2></div>
    <div className="ch-observation-list">{observations.map((observation, index) => <article key={`${observation.title}:${observation.date || ''}:${index}`}>
      <h3>{observation.title}</h3><p>{observation.text}</p>{observation.date && <button type="button" className="ch-text-action" onClick={() => onSelectDate(observation.date!)}>查看该日</button>}
    </article>)}</div>
  </section>
}

export function DailyRecords({ data, model, columns, rows, selectedDate, onSelectDate }: {
  data: Dashboard | null; model: string; columns: DailyColumn[]; rows: DailyRow[]; selectedDate: string; onSelectDate: (date: string) => void
}) {
  const [sort, setSort] = useState('date_desc')
  const [notice, setNotice] = useState('')
  const visible = sortedDailyRows(rows, sort)
  const exportCSV = () => {
    if (!data || !visible.length) return
    let url: string | undefined
    try {
      url = URL.createObjectURL(new Blob([dailyCSV(data, model, columns, visible)], { type: 'text/csv;charset=utf-8' }))
      const anchor = document.createElement('a'); anchor.href = url
      anchor.download = `Somnus-${model.replace(/[^a-z0-9_-]/gi, '_')}-${data.period.start_date}-${data.period.end_date}.csv`
      document.body.appendChild(anchor); anchor.click(); anchor.remove()
      setNotice('已请求保存 CSV。')
      const temporaryURL = url; setTimeout(() => URL.revokeObjectURL(temporaryURL), 1000)
    } catch { if (url) URL.revokeObjectURL(url); setNotice('暂时无法导出，请重试。') }
  }
  return <section className="ch-card ch-daily-panel" aria-label="每日上报明细">
    <div className="ch-panel-heading"><h2>每日上报明细</h2>
      <div className="ch-inline-actions"><label className="ch-sr-only" htmlFor="ch-daily-sort">明细排序</label><select id="ch-daily-sort" className="ch-control ch-small-select" value={sort} onChange={event => setSort(event.target.value)}>
        <option value="date_desc">日期：最新在前</option><option value="date_asc">日期：最早在前</option>{columns.map(column => <option key={column.key} value={column.key}>{column.label}：从高到低</option>)}
      </select><button type="button" className="ch-btn" onClick={exportCSV} disabled={!data || !visible.length}>导出 CSV</button></div>
    </div>
    {notice && <p className="ch-inline-status" role="status">{notice}</p>}
    <div className="ch-table-scroll" tabIndex={0} role="region" aria-label="每日上报表，可左右滚动">
      <table className="ch-data-table"><thead><tr><th scope="col">日期</th>{columns.map(column => <th scope="col" key={column.key}>{column.label}<small>{column.unit}</small></th>)}</tr></thead>
        <tbody>{visible.map(row => <tr key={row.date} data-selected={row.date === selectedDate || undefined}>
          <th scope="row"><button type="button" className="ch-date-action" aria-pressed={row.date === selectedDate} onClick={() => onSelectDate(row.date === selectedDate ? '' : row.date)}>{row.date}</button></th>
          {columns.map(column => <td key={column.key}>{formatNumber(row.values[column.key], column.digits)}</td>)}
        </tr>)}</tbody></table>
      {!visible.length && <div className="ch-table-empty" role="status">当前产品暂无可核对的每日记录。</div>}
    </div>
  </section>
}

export function ProductFields({ data, metrics }: { data: Dashboard | null; metrics: { label: string; value: number | null; unit: string; note?: string }[] }) {
  return <section className="ch-card ch-field-panel" aria-label="产品字段与口径">
    <div className="ch-panel-heading"><div><h2>产品字段与口径</h2><p>当日设备上报值 · {data?.period.kpi_date || '等待数据'}</p></div></div>
    <div className="ch-table-scroll" tabIndex={0} role="region" aria-label="产品字段表，可左右滚动"><table className="ch-data-table ch-field-table"><thead><tr><th scope="col">字段</th><th scope="col">当前值</th><th scope="col">单位</th><th scope="col">口径</th></tr></thead><tbody>
      {metrics.map(metric => <tr key={metric.label}><th scope="row">{metric.label}</th><td>{formatNumber(finiteValue(metric.value), ['人', '台', '条', '次'].includes(metric.unit) ? 0 : metric.unit.includes('小时') && !/AHI|指数/.test(metric.label) ? 1 : 2)}</td><td>{metric.unit}</td><td>{metric.note || '当前产品汇总上报字段'}</td></tr>)}
    </tbody></table></div>
  </section>
}

export function UserAnalysisStatus({ data, model, onReturn }: { data: Dashboard | null; model: string; onReturn: () => void }) {
  const [copied, setCopied] = useState('')
  const [manual, setManual] = useState(false)
  const context = queryContext(data, model)
  const copy = async () => {
    try { await navigator.clipboard.writeText(context); setCopied('查询条件已复制，可粘贴到 AI 会话继续查询。'); setManual(false) }
    catch { setCopied('请从下方选择并复制查询条件。'); setManual(true) }
  }
  return <section className="ch-card ch-user-status" aria-label="用户分析接入状态">
    <span className="ch-meta-label">用户明细尚未接通</span><h2>从上报数据继续查找用户</h2>
    <p>当前服务提供产品汇总，尚未提供此处的真实用户列表与历史接口。产品和日期条件已保留；可以复制条件到 AI 会话，通过现有查询工具继续查询。</p>
    <div className="ch-context-row"><span>产品：{model}</span><span>日期：{data ? `${data.period.start_date} — ${data.period.end_date}` : '近 7 天'}</span></div>
    <div className="ch-inline-actions"><button type="button" className="ch-btn ch-primary-action" onClick={() => void copy()}>复制查询条件</button><button type="button" className="ch-btn" onClick={onReturn}>返回总览</button></div>
    {copied && <p className="ch-inline-status" role="status">{copied}</p>}
    {manual && <textarea className="ch-query-context" aria-label="可复制的查询条件" readOnly value={context} onFocus={event => event.currentTarget.select()} />}
    <div className="ch-next-steps"><h3>接通明细后的工作路径</h3><ol><li>筛选上报天数、使用时长等业务条件</li><li>查看对应用户的每日记录和历史</li><li>带着数据继续查询，或整理并确认提交反馈</li></ol></div>
  </section>
}

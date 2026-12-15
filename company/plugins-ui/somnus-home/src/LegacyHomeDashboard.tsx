import { useState } from 'react'
import { analyzeDashboard } from './homeAnalysis'
import { DataObservations, DailyRecords, DailyMatrix, DateRanking, PeriodSummary, ProductFields } from './HomeAnalysisPanels'
import { homeSectionPreferences } from './homeViewState'
import { LegacyChart } from './LegacyChart'
import { refinedTrendOption } from './homeChartAppearance'
import { formatNumber } from '../../../page_design/frontend/src/shared/logic.mjs'
import type { Dashboard } from '../../../page_design/frontend/src/shared/types'
import { finiteValue, groupModels, modelLabel, updatedLabel, type PresentedMetric } from './homePresentation'

export const homeModelLabel = modelLabel

function MetricCard({ metric, auxiliary = false }: { metric: PresentedMetric; auxiliary?: boolean }) {
  return <article className={`ch-card ch-metric${auxiliary ? ' ch-metric-aux' : ''}`}>
    <h2>{metric.label}</h2>
    <div className="ch-metric-value">{formatNumber(metric.value, metric.digits ?? 1)}
      {finiteValue(metric.value) !== null && <small>{metric.unit}</small>}
    </div>
    {finiteValue(metric.value) === null && <p className="ch-metric-note">暂无可确认数据</p>}
    {metric.note && <details className="ch-metric-help"><summary aria-label={`${metric.label}的统计说明`}>统计说明</summary><p>{metric.note}</p></details>}
  </article>
}

export function HomeUpdate({ data, loading, error, model, days = 7, modelOptions, onModelChange, onDaysChange, onReload }: {
  data: Pick<Dashboard, 'source' | 'period' | 'generated_at'> | null
  loading: boolean; error: string; model: string; days?: 7 | 14 | 30
  modelOptions: NonNullable<Dashboard['model_options']>
  onModelChange: (model: string) => void; onDaysChange: (days: 7 | 14 | 30) => void; onReload: () => void
}) {
  const groups = groupModels(modelOptions)
  return <header className="ch-page-head">
    <div className="ch-heading-row"><h1>运营总览</h1>
      <span className="ch-query-state" role="status" data-state={error ? 'error' : loading ? 'loading' : 'fresh'}>
        {loading ? '正在查询…' : error ? '本次查询未完成' : data ? `上次查询 ${updatedLabel(data.generated_at)}` : '等待查询'}
      </span>
    </div>
    <div className="ch-filter-toolbar">
      <div className="ch-field"><label htmlFor="ch-model-select">产品 / 型号</label>
        <select id="ch-model-select" className="ch-control" value={model} onChange={event => onModelChange(event.target.value)}>
          {groups.map(group => <optgroup key={group.label} label={group.label}>{group.options.map(option =>
            <option key={option.value} value={option.value}>{option.label}</option>)}</optgroup>)}
        </select>
      </div>
      <div className="ch-field"><label htmlFor="ch-range-select">统计周期</label><select id="ch-range-select" className="ch-control" value={days} onChange={event => onDaysChange(Number(event.target.value) as 7 | 14 | 30)}>{([7, 14, 30] as const).map(value => <option key={value} value={value}>近 {value} 天</option>)}</select></div>
      <div className="ch-date-summary"><strong>统计日 {data?.period.kpi_date || '等待数据'}</strong>
        <small>趋势 {data ? `${data.period.start_date} — ${data.period.end_date}` : '等待数据'} · 上海时间</small>
      </div>
      <div className="ch-toolbar-actions">
        <button type="button" className="ch-btn ch-refresh" disabled={loading} onClick={onReload}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M18.4 9A7 7 0 0 0 6.2 6.8L4 12m16 0-2.2 5.2A7 7 0 0 1 5.6 15"/></svg>
          {loading ? '查询中' : '刷新'}
        </button>

      </div>
    </div>
  </header>
}

export function HomeDashboard({ data, loading, error, modelLabel, model, dark, trendLabel, onTrendChange, days = 7 }: {
  data: Dashboard | null; loading: boolean; error?: string; modelLabel: string; model: string; dark: boolean
  trendLabel: string; onTrendChange: (label: string) => void; days?: 7 | 14 | 30
}) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [date, setDate] = useState(homeSectionPreferences.get(model).date)
  const analysis = analyzeDashboard(data, model)
  const view = analysis.view
  const selected = view.charts.find(chart => chart.label === trendLabel) || view.charts[0]
  const selectedRow = analysis.rows.find(row => row.date === date)
  const selectedDate = selectedRow ? date : ''
  const available = data?.source.mode === 'live' && data.source.connected
  const title = data?.product?.label || view.family.toUpperCase()
  const chooseDate = (next: string) => { setDate(next); homeSectionPreferences.save(model, { date: next }) }
  const observationsDate = (next: string) => { chooseDate(next); document.getElementById('ch-operations-trend')?.scrollIntoView({ block: 'nearest' }) }
  const trendPanel = <section id="ch-operations-trend" className="ch-card ch-trend-panel" aria-label="使用与上报趋势">
    <div className="ch-panel-heading"><div><h2>{view.specialized ? '上报趋势' : '使用趋势'}</h2>
      <p>{data ? `${data.period.start_date} — ${data.period.end_date}` : `近 ${days} 天`} · 自然日</p></div>
      {view.charts.length > 1 && <div className="ch-trend-tabs" role="group" aria-label="趋势指标">
        {view.charts.map(chart => <button key={chart.label} type="button" aria-pressed={selected?.label === chart.label}
          onClick={() => onTrendChange(chart.label)}>{chart.label.replace(/^近(?:7|14|30)天[ ·]*/,'').replace(/^每日/, '')}</button>)}
      </div>}
    </div>
    {selected && selected.points.some(point => finiteValue(point.value) !== null)
      ? <div className="ch-main-chart"><LegacyChart height={280} label={selected.label} option={refinedTrendOption(selected, dark, selectedDate)} /></div>
      : <div className="ch-chart-empty" role="status">{loading ? '趋势查询中…' : error && !data ? '趋势未能加载，请重试。' : available ? '所选范围暂无可确认的趋势数据。' : '连接数据源后显示趋势。'}</div>}
    {selectedRow && <div className="ch-selected-day" role="status"><strong>{selectedRow.date}</strong>
      {analysis.columns.map(column => <span key={column.key}>{column.label} {formatNumber(selectedRow.values[column.key], column.digits)} {selectedRow.values[column.key] !== null ? column.unit : ''}</span>)}
      <button type="button" className="ch-text-action" onClick={() => chooseDate('')}>清除选择</button>
    </div>}
  </section>
  return <main className="ch-content" aria-busy={loading}>
    {!data && <div className="ch-empty-panel" role="status">{error ? '暂时无法读取当前产品数据，请点击重试。' : loading ? '正在读取当前产品数据…' : '当前产品暂无数据。'}</div>}
    {data?.source.mode === 'unconfigured' && <div className="ch-empty-panel" role="status">运营数据尚未配置，请联系管理员。</div>}
    <>
        <section className="ch-hero" aria-label="当前产品概况">
          <div className="ch-hero-heading"><h2>{modelLabel || title}</h2><span className="ch-hero-date">当日指标</span></div>
        <section className="ch-primary-metrics" aria-label={`${title}当日指标`}>
          {view.primary.map(metric => <MetricCard key={metric.label} metric={metric} />)}
        </section>
          <div className="ch-hero-foot"><span>数据可能持续补充</span><button type="button" className="ch-text-action" onClick={() => { setDetailsOpen(true); document.getElementById('ch-data-methods')?.scrollIntoView({ block: 'nearest' }) }}>数据说明</button></div>
        </section>
        {available && <PeriodSummary metrics={analysis.summary} days={days} />}
        {view.auxiliary.length > 0 && <section className="ch-product-section" aria-label="产品专项指标"><div className="ch-panel-heading"><h2>产品指标</h2></div><div className="ch-aux-grid ch-product-metrics">{view.auxiliary.map(metric => <MetricCard key={metric.label} metric={metric} auxiliary />)}</div></section>}
        <div className="ch-analysis-grid">{trendPanel}{available && <DataObservations observations={analysis.observations} onSelectDate={observationsDate} />}</div>
        {available && <div className="ch-evidence-grid"><DailyMatrix columns={analysis.columns} rows={analysis.rows} selectedDate={selectedDate} onSelectDate={chooseDate} /><DateRanking columns={analysis.columns} rows={analysis.rows} selectedDate={selectedDate} onSelectDate={chooseDate} /></div>}
      <DailyRecords data={data} model={model} columns={analysis.columns} rows={analysis.rows} selectedDate={selectedDate} onSelectDate={chooseDate} />
    </>
    <details id="ch-data-methods" className="ch-methods" open={detailsOpen} onToggle={event => setDetailsOpen(event.currentTarget.open)}>
      <summary>统计口径与数据状态</summary>
      <dl><div><dt>数据来源</dt><dd>{data?.source.label || '待服务器确认'}</dd></div>
        <div><dt>查询时间</dt><dd>{updatedLabel(data?.generated_at)}（上海时间）</dd></div>
        <div><dt>源数据更新时间</dt><dd>尚未提供</dd></div>
        <div><dt>数据完整性</dt><dd>尚未确认，因此暂不展示日环比；缺失日报或返回的零值，均不能单独用于判断用户未使用。</dd></div>
        <div><dt>图表与明细</dt><dd>— 表示未知，0 为接口返回值。矩阵颜色仅比较同一指标内的数值大小，不代表健康程度。排行仅比较已返回日期，未知值不参与排序；同值按日期倒序。</dd></div>
        <div><dt>说明</dt><dd>{view.specialized ? '用户、设备与汇总记录按当前产品上报统计；成功次数不等同于有效干预。' : '当日用户按日去重；周期累计人日为每日人数相加，不是周期去重人数。人日平均时长仅在人数与时长共同有值的日期计算。'}</dd></div>
        <div><dt>查询范围</dt><dd>可选择近 7、14、30 天；当日指标始终对应最近统计日，汇总、趋势及明细按所选周期计算。</dd></div>
      </dl>
      <ProductFields data={data} metrics={[...view.primary, ...view.auxiliary]} />
    </details>
  </main>
}

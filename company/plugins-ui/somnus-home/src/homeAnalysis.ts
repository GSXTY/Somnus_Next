import type { Dashboard, HomeTrend } from '../../../page_design/frontend/src/shared/types'
import { finiteValue, modelLabel, presentDashboard } from './homePresentation'

export type DailyColumn = { key: string; label: string; unit: string; digits: number }
export type DailyRow = { date: string; values: Record<string, number | null> }
export type PeriodMetric = { label: string; value: number | null; unit: string; digits: number; note: string }
export type DashboardSection = 'overview' | 'users' | 'product'
const shortLabel = (label: string) => label.replace(/^近\s*(?:7|14|30)\s*天\s*[·：:]?\s*/, '').replace(/^每日/, '')
const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date

/** Only returned aggregate series are used: no period-distinct users or inferred devices. */
export function analyzeDashboard(data: Dashboard | null, model: string) {
  const view = presentDashboard(data, model)
  // The local authenticated projection derives this envelope from the same DTO.
  // Older local services keep the conservative, matching fallback below.
  if (data?.operations?.schema_version === 1) {
    const operations = data.operations
    return {
      columns: operations.daily.columns.map(column => ({ ...column, digits: column.unit.includes('小时') ? 1 : 0 })),
      rows: operations.daily.rows.map(row => ({ date: row.date, values: Object.fromEntries(Object.entries(row.values).map(([key, value]) => [key, finiteValue(value)])) })),
      summary: operations.summary.map(metric => ({ label: metric.label, value: finiteValue(metric.value), unit: metric.unit, digits: metric.unit.includes('小时') ? 1 : 0,
        note: `${metric.known_days}/${metric.total_days} 个统计日期有数值；${metric.note}` })),
      observations: operations.observations.map(observation => ({ title: observation.kind === 'peak' ? '当前上报峰值' : '数据覆盖', text: observation.text, date: observation.date })),
      view,
    }
  }
  const columns: DailyColumn[] = view.charts.map((chart, index) => ({ key: `series_${index}`, label: shortLabel(chart.label), unit: chart.unit, digits: chart.unit === '小时' ? 1 : 0 }))
  const byColumn = view.charts.map(chart => {
    const values = new Map<string, number | null>()
    const repeated = new Set<string>()
    for (const point of chart.points) {
      if (!validDate(point.date)) continue
      if (values.has(point.date)) repeated.add(point.date)
      values.set(point.date, finiteValue(point.value))
    }
    for (const date of repeated) values.set(date, null)
    return values
  })
  const dates = [...new Set(byColumn.flatMap(column => [...column.keys()]))].sort()
    .filter(date => !data || (date >= data.period.start_date && date <= data.period.end_date))
  const rows: DailyRow[] = dates.map(date => ({ date, values: Object.fromEntries(columns.map((column, index) => [column.key, byColumn[index].get(date) ?? null])) }))
  if (!view.specialized && columns.length >= 2) {
    columns.push({ key: 'daily_mean', label: '人均上报时长', unit: '小时 / 人日', digits: 1 })
    for (const row of rows) {
      const users = row.values.series_0, hours = row.values.series_1
      row.values.daily_mean = users !== null && users > 0 && hours !== null ? hours / users : null
    }
  }
  const spanDays = data && validDate(data.period.start_date) && validDate(data.period.end_date)
    ? Math.round((Date.parse(data.period.end_date) - Date.parse(data.period.start_date)) / 86400000) + 1 : dates.length
  const totalDays = spanDays > 0 && spanDays <= 366 ? spanDays : dates.length
  const additive = (column: DailyColumn) => column.key !== 'daily_mean' && (
    (!view.specialized && (column.unit === '人' || column.unit === '小时')) ||
    (column.unit === '人' && /用户/.test(column.label)) || (column.unit === '台' && /上报设备/.test(column.label)) ||
    (column.unit === '条' && /汇总记录/.test(column.label)) || (column.unit === '次' && /鼾声次数|上报成功次数/.test(column.label)))
  const summary: PeriodMetric[] = columns.filter(additive).map(column => {
    const values = rows.map(row => row.values[column.key]).filter((value): value is number => value !== null)
    const label = column.unit === '人' ? '累计上报人日' : column.unit === '台' ? '累计上报设备日' : `${column.label}累计`
    return { label, value: values.length ? values.reduce((sum, value) => sum + value, 0) : null, unit: column.unit === '人' ? '人日' : column.unit === '台' ? '台日' : column.unit,
      digits: column.digits, note: `${values.length}/${totalDays} 个统计日期有数值${column.unit === '人' ? '；非周期去重人数' : '；仅累计已返回数值'}` }
  })
  if (!view.specialized && columns.length >= 2) {
    const common = rows.filter(row => row.values.series_0 !== null && row.values.series_1 !== null)
    const users = common.reduce((sum, row) => sum + row.values.series_0!, 0)
    const hours = common.reduce((sum, row) => sum + row.values.series_1!, 0)
    const incoherent = common.some(row => row.values.series_0 === 0 && row.values.series_1! > 0)
    summary.push({ label: '每上报人日平均时长', value: !incoherent && users > 0 ? hours / users : null, unit: '小时 / 人日', digits: 1,
      note: incoherent ? '存在人数为零但时长为正的记录，暂不计算人日平均' : `${common.length}/${totalDays} 个共同有值日期；总时长 ÷ 累计上报人日` })
  }
  const observations: { title: string; text: string; date?: string }[] = []
  const first = columns[0]
  if (first) {
    const known = rows.filter(row => row.values[first.key] !== null)
    if (known.length) {
      const maximum = Math.max(...known.map(row => row.values[first.key]!))
      if (maximum > 0) {
        const peaks = known.filter(row => row.values[first.key] === maximum)
        observations.push({ title: '当前上报峰值', text: `${peaks[0].date}${peaks.length > 1 ? ` 等 ${peaks.length} 天并列` : ''}，${first.label} ${maximum} ${first.unit}。`, date: peaks[0].date })
      } else observations.push({ title: '当前返回值', text: '当前有数值的日期均为零；不据此判断用户未使用。' })
    }
  }
  const missing = rows.filter(row => columns.some(column => row.values[column.key] === null)).length
  observations.push({ title: '数据覆盖', text: `统计范围 ${totalDays} 天，返回 ${dates.length} 个日期${missing ? `，其中 ${missing} 天部分指标暂无数值` : ''}；不代表日报已完整。` })
  observations.push({ title: '统计边界', text: view.specialized ? '按当前产品的汇总字段核对，用户、设备和记录分别统计。' : '同一用户可能在多日上报；累计人日不能当作周期去重用户。' })
  return { columns, rows, summary, observations, view }
}

export function sortedDailyRows(rows: DailyRow[], sort: string) {
  return [...rows].sort((left, right) => {
    if (sort === 'date_asc') return left.date.localeCompare(right.date)
    if (sort === 'date_desc') return right.date.localeCompare(left.date)
    const l = left.values[sort], r = right.values[sort]
    if (l === null || l === undefined) return r === null || r === undefined ? right.date.localeCompare(left.date) : 1
    if (r === null || r === undefined) return -1
    return r - l || right.date.localeCompare(left.date)
  })
}

const csvCell = (value: unknown) => {
  let text = value == null ? '' : String(value)
  if (/^[\s]*[=+\-@]/.test(text) || /^[\t\r]/.test(text)) text = `'${text}`
  return `"${text.replaceAll('"', '""')}"`
}
export function dailyCSV(data: Dashboard, model: string, columns: DailyColumn[], rows: DailyRow[]) {
  const records: unknown[][] = [
    ['产品 / 型号', modelLabel(model)], ['统计范围', `${data.period.start_date} — ${data.period.end_date}`],
    ['查询时间', data.generated_at], ['统计说明', '仅导出当前显示的上报数据。空白为未知；零值不等同于未使用。累计人日非周期去重人数。'],
    ['日期', ...columns.map(column => `${column.label}（${column.unit}）`)],
    ...rows.map(row => [row.date, ...columns.map(column => row.values[column.key])]),
  ]
  return '\ufeff' + records.map(record => record.map(csvCell).join(',')).join('\r\n')
}

export function queryContext(data: Dashboard | null, model: string) {
  const range = data ? `${data.period.start_date} 至 ${data.period.end_date}` : '当前近 7 天'
  return `请只读查询 ${modelLabel(model)} 在 ${range} 的用户日上报记录。需要 UID、最近上报日期、上报天数及该产品实际支持的使用或鼾声字段；明确字段口径和缺失状态，不把未上报视为未使用，不生成演示用户。`
}

export function selectedTrend(trend: HomeTrend, date: string) {
  return { ...trend, selectedDate: date && trend.points.some(point => point.date === date) ? date : '' }
}

/** Relative magnitude within one metric only; not a quality or health score. */
export function metricMagnitude(rows: DailyRow[], key: string, value: number | null) {
  const known = rows.map(row => finiteValue(row.values[key])).filter((item): item is number => item !== null)
  const current = finiteValue(value)
  if (current === null || !known.length) return null
  const maximum = Math.max(...known)
  return maximum > 0 ? Math.min(1, current / maximum) : 0
}

export function rankedDates(rows: DailyRow[], key: string) {
  return sortedDailyRows(rows.filter(row => finiteValue(row.values[key]) !== null), key)
}

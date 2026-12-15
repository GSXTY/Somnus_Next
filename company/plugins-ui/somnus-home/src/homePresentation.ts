import type { Dashboard, HomeMetric, HomeTrend, HomeModelOption } from '../../../page_design/frontend/src/shared/types'

export type ProductFamily = 'ya70' | 'ya50' | 'ya43' | 'ya46'
export type PresentedMetric = HomeMetric & { previous?: number | null; note?: string }
export const finiteValue = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
export function productFamily(model: string, data?: Dashboard | null): ProductFamily {
  const explicit = data?.product?.family
  if (explicit && ['ya70', 'ya50', 'ya43', 'ya46'].includes(explicit)) return explicit
  const match = /^(?:YA)?(50|43|46)$/i.exec(model)
  return match ? `ya${match[1]}` as ProductFamily : 'ya70'
}
export function modelLabel(value: string, label?: string): string {
  if (value === 'all') return 'YA70 · 全部型号'
  if (/^70\d+$/.test(value)) return `YA70 ${value.slice(2)}`
  if (/^\d+$/.test(value)) return `YA${value}`
  return label || value
}
export function groupModels(options: HomeModelOption[]) {
  return [
    { label: 'YA70 呼吸机', options: options.filter(option => productFamily(option.value) === 'ya70') },
    { label: '其他产品', options: options.filter(option => productFamily(option.value) !== 'ya70') },
  ].filter(group => group.options.length)
}
export function updatedLabel(value?: string): string {
  if (!value) return '暂无成功读取记录'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '更新时间未知'
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
}
export function sparkPaths(values: (number | null)[]) {
  const known = values.filter((value): value is number => finiteValue(value) !== null)
  if (values.length < 2 || known.length < 2) return []
  const min = Math.min(...known), span = Math.max(...known) - min || 1
  const segments: string[] = []; let current = ''
  values.forEach((value, index) => {
    if (finiteValue(value) === null) { if (current) segments.push(current); current = ''; return }
    current += `${current ? ' L' : 'M'}${(index / (values.length - 1) * 220).toFixed(1)},${(5 + (1 - (value! - min) / span) * 30).toFixed(1)}`
  })
  if (current) segments.push(current)
  return segments
}
export function presentDashboard(data: Dashboard | null, model: string) {
  const family = productFamily(model, data), specialized = Boolean(data?.home) || family === 'ya43' || family === 'ya46'
  const usageUsers = data?.metric_basis?.active_users === 'users_with_usage'
  const usageHours = data?.metric_basis?.treatment_hours === 'user_day_max_minutes'
  const userLabel = usageUsers ? '使用用户' : '上报用户'
  const hoursLabel = usageHours ? '使用总时长' : '上报使用时长'
  const users = finiteValue(data?.kpis.active_users.value), hours = finiteValue(data?.kpis.treatment_hours.value)
  const average = users !== null && users > 0 && hours !== null ? hours / users : null
  const productMetrics = (data?.home?.metrics ?? []).map(metric => ({ ...metric, value: finiteValue(metric.value) }))
  const primary: PresentedMetric[] = specialized ? productMetrics.filter(metric => !/鼾声|成功/.test(metric.label)) : [
    { label: userLabel, value: users, previous: finiteValue(data?.kpis.active_users.previous), unit: '人', digits: 0, note: usageUsers ? '当日上报使用至少 1 分钟的去重用户' : '当日有日报记录的去重用户' },
    { label: hoursLabel, value: hours, previous: finiteValue(data?.kpis.treatment_hours.previous), unit: '小时', digits: 1, note: usageHours ? '每人每日采用最长上报时长' : '按服务器上报记录汇总' },
    { label: usageUsers && usageHours ? '人均使用时长' : '人均上报时长', value: average, unit: '小时 / 人', digits: 1, note: users === 0 ? '当日无用户，无法计算人均' : '总时长 ÷ 同口径用户数' },
  ]
  const charts: HomeTrend[] = specialized ? (data?.home?.charts ?? []).map(chart => ({ ...chart, points: chart.points.map(point => ({ ...point, value: finiteValue(point.value) })) })) : [
    { label: `每日${userLabel}`, unit: '人', points: (data?.daily ?? []).map(day => ({ date: day.date, value: finiteValue(day.active_users) })) },
    { label: `每日${hoursLabel}`, unit: '小时', points: (data?.daily ?? []).map(day => ({ date: day.date, value: finiteValue(day.treatment_hours) })) },
  ]
  const auxiliary: PresentedMetric[] = specialized ? productMetrics.filter(metric => /鼾声|成功/.test(metric.label)) : [
    { label: data?.metric_basis?.avg_ahi === 'user_day_mean_breath_event_index' ? '平均呼吸事件指数' : data?.metric_basis?.avg_ahi === 'report_mean_ahi' ? '按记录平均 AHI' : data?.kpis.avg_ahi?.label || '平均 AHI', value: finiteValue(data?.kpis.avg_ahi?.value), unit: data?.kpis.avg_ahi?.unit || '次 / 小时', digits: 2, note: '设备上报值，不作诊断依据' },
  ]
  return { family, specialized, primary, charts, auxiliary, completeness: data?.reporting?.completeness || 'unknown' }
}

import type { EChartsCoreOption } from 'echarts/core'
import type { HomeTrend } from '../../../page_design/frontend/src/shared/types'

/** Visual theme local to the operational dashboard; data and gaps stay untouched. */
export function refinedTrendOption(trend: HomeTrend, dark: boolean, selectedDate = ''): EChartsCoreOption {
  const muted = dark ? '#aab6b0' : '#66706b'
  const line = dark ? '#33413b' : '#e9eeeb'
  const accent = dark ? '#75d7b3' : '#188969'
  return {
    animationDuration: 0,
    animationDurationUpdate: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180,
    textStyle: { fontFamily: 'Segoe UI, Microsoft YaHei UI, sans-serif', fontSize: 12, color: muted },
    grid: { left: 8, right: 12, top: 30, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'axis', renderMode: 'richText', padding: [12, 16],
      backgroundColor: dark ? '#26332c' : '#ffffff', borderColor: line, borderWidth: 1,
      textStyle: { color: dark ? '#f1f6f3' : '#202b25', fontSize: 13 },
      extraCssText: 'border-radius:12px;box-shadow:0 8px 32px rgba(20,35,27,.10);',
      axisPointer: { type: 'shadow', shadowStyle: { color: dark ? '#ffffff06' : '#17392a04' } },
    },
    xAxis: {
      type: 'category', data: trend.points.map(point => point.date.slice(5)),
      axisLabel: { color: muted, hideOverlap: true, margin: 14 },
      axisLine: { show: false }, axisTick: { show: false },
    },
    yAxis: {
      name: trend.unit, type: 'value', min: 0,
      ...(trend.unit === '人' || trend.unit === '台' || trend.unit === '条' || trend.unit === '次' ? { minInterval: 1 } : {}),
      nameTextStyle: { color: muted, padding: [0, 4, 0, 0] },
      axisLabel: { color: muted, hideOverlap: true, margin: 12 },
      splitNumber: 4, axisLine: { show: false }, axisTick: { show: false },
      splitLine: { lineStyle: { color: line, type: 'dashed' } },
    },
    series: [{
      type: 'bar', name: trend.label, data: trend.points.map(point => point.value),
      barMaxWidth: 42, barCategoryGap: '58%',
      itemStyle: { color: accent, borderRadius: [5, 5, 0, 0] },
      emphasis: { itemStyle: { color: dark ? '#a1e7cc' : '#0b7153' } },
      ...(selectedDate && trend.points.some(point => point.date === selectedDate) ? { markArea: { silent: true, itemStyle: { color: dark ? '#75d7b31a' : '#18896910' }, data: [[{ xAxis: selectedDate.slice(5) }, { xAxis: selectedDate.slice(5) }]] } } : {}),
    }],
  }
}

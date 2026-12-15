import { useEffect, useRef, useState } from 'react'
import { HomeDashboard, HomeUpdate, homeModelLabel } from './LegacyHomeDashboard'
import { useWorkbench } from '../../../page_design/frontend/src/app/useWorkbench'
import { homePreferences } from './homeViewState'
import type { Dashboard } from '../../../page_design/frontend/src/shared/types'
import './legacy-workbench.css'

export function LegacyWorkbench() {
  const [dark, setDark] = useState(() => document.body.hasAttribute('data-ds-dark-theme'))
  const [model, setModel] = useState(homePreferences.model)
  const [auto] = useState(homePreferences.auto)
  const [days, setDays] = useState(homePreferences.days)
  const [trend, setTrend] = useState(() => homePreferences.view(model).trend)
  const { data, error, loading, reload } = useWorkbench('live', model, auto, days)
  const scope = `${model}|${days}`
  const metadata = useRef(new Map<string, Pick<Dashboard, 'source' | 'period' | 'generated_at'>>())
  const modelOptions = useRef<NonNullable<Dashboard['model_options']>>([])
  if (data) {
    metadata.current.set(scope, { source: data.source, period: data.period, generated_at: data.generated_at })
    if (data.model_options?.length) modelOptions.current = data.model_options
  }
  const options = [{ value: 'all', label: 'YA70 · 全部型号' }, ...modelOptions.current.filter(option => option.value !== 'all')]
    .filter((option, index, items) => items.findIndex(item => item.value === option.value) === index)
    .map(option => ({ ...option, label: homeModelLabel(option.value, option.label) }))
  if (!options.some(option => option.value === model)) options.push({ value: model, label: homeModelLabel(model) })
  const modelName = options.find(option => option.value === model)!.label
  const root = useRef<HTMLDivElement>(null)
  const restore = useRef(true)
  const rememberedHeight = useRef(new Map<string, number>())
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = content.current
    if (!data || !element) return
    const measure = () => rememberedHeight.current.set(model, element.getBoundingClientRect().height)
    measure()
    const observer = new ResizeObserver(measure); observer.observe(element)
    return () => observer.disconnect()
  }, [data, model])
  useEffect(() => {
    if (!restore.current || !root.current) return
    const frame = requestAnimationFrame(() => {
      if (!root.current) return
      root.current.scrollTop = homePreferences.view(model).scroll
      if (!loading) restore.current = false
    })
    return () => cancelAnimationFrame(frame)
  }, [model, data, loading])
  useEffect(() => {
    const update = () => setDark(document.body.hasAttribute('data-ds-dark-theme'))
    const observer = new MutationObserver(update)
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
    update(); return () => observer.disconnect()
  }, [])
  const selectModel = (next: string) => {
    homePreferences.save(model, { scroll: root.current?.scrollTop || 0, trend })
    homePreferences.select(next); restore.current = true
    if (root.current) root.current.scrollTop = 0
    setTrend(homePreferences.view(next).trend); setModel(next)
  }
  const chooseTrend = (next: string) => { homePreferences.save(model, { trend: next }); setTrend(next) }
  return <div ref={root} className="somnus-native-home" data-ch-dark={dark ? 'true' : undefined}
    onScroll={event => { if (!restore.current) homePreferences.save(model, { scroll: event.currentTarget.scrollTop }) }}>
    <div className="home-workspace-panel somnus-legacy-home">
      <HomeUpdate data={data ?? metadata.current.get(scope) ?? null} loading={loading} error={error} model={model} days={days}
        modelOptions={options} onModelChange={selectModel} onDaysChange={value => { homePreferences.range(value); setDays(value); if (root.current) root.current.scrollTop = 0 }} onReload={reload} />
      {error && <div className="somnus-home-notice" role="alert">
        <div><strong>{data ? '查询未完成，保留上次结果' : '暂时无法读取当前产品数据'}</strong><span>{error}</span></div>
        <button type="button" className="ch-btn" disabled={loading} onClick={() => void reload()}>重试</button>
      </div>}
      <div className="ch-dashboard-content" aria-busy={loading}
        style={loading && !data && rememberedHeight.current.has(model) ? { minHeight: rememberedHeight.current.get(model) } : undefined}>
        <div ref={content}><HomeDashboard key={scope} data={data} loading={loading} error={error} model={model} modelLabel={modelName} days={days}
          dark={dark} trendLabel={trend} onTrendChange={chooseTrend} /></div>
      </div>
    </div>
  </div>
}

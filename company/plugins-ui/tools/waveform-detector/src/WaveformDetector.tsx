import { Component, type ReactNode } from 'react'
import { detectionAccount } from './accountLifecycle.mjs'

/** 错误边界：渲染期抛异常时显示提示，避免整页白屏/卡死。 */
export class WaveformDetectorBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidCatch(error: Error) { console.error('[waveform-detector]', error) }
  render() {
    if (this.state.error) {
      return <div className="wfd" style={{ padding: 24 }}>
        <h1 style={{ margin: 0, fontSize: 18 }}>波形分析（Detector）</h1>
        <p style={{ margin: '8px 0', color: '#c0392b' }}>页面加载出错：{this.state.error.message}</p>
        <button type="button" className="wfd-btn" onClick={() => { try { window.localStorage.removeItem('somnus-waveform-detector:view') } catch {} this.setState({ error: undefined }) }}>
          清除缓存并重试
        </button>
      </div>
    }
    return this.props.children
  }
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { decodeText, parseDataset, makeClock, type Dataset } from './signal'
import { boundViewport, WavePlot } from './WavePlot'
import { attachWorkspaceTask, isReportRef, listWorkspaceTasks, loadWorkspaceTask, type WorkspaceTask, downloadRunFile, saveEventCsv, useDetectorRun } from './detectorRun'
import { filteredEventCsv, isEventVisible, reviewEvents } from './reviewedEvents'
import { ReviewedEventList } from './ReviewedEventList'
import { RecordOverview } from './RecordOverview'
import { RATE_COLOR, RATE_LABEL, LEGACY_RATE_LABEL } from './breathRates'
import { clearSessionData, readSession, readStoredView, writeSession, writeStoredView } from './cache'

/**
 * Detector 融合波形工作台。
 *
 * ① 导入 CSV → 本地解析 + 一阶 RC 低通（与 Detector 同公式）→ 立即显示滤波后波形
 * ② 点「开始检测」→ 把 CSV 交给 Detector → 轮询 → 取结构化结果
 * ③ 结果叠加：呼吸周期、峰值、事件框、采样缺口
 */

export function WaveformDetector() {
  const [accountOwner] = useState(() => detectionAccount.capture())
  // 切页回来时不丢状态；任何读取异常都回落默认值，绝不让渲染期抛错。
  const [initial] = useState(() => {
    try {
      const cached = readSession()
      const stored = readStoredView()
      const view = cached.viewport ?? stored?.viewport
      return {
        file: cached.file,
        dataset: cached.dataset,
        selectedKey: cached.selectedKey,
        eventFilter: cached.eventFilter ?? 'all',
        focusedRun: cached.focusedRun,
        visible: cached.visible ?? stored?.visible ?? [],
        viewport: view && Number.isFinite(view.from) && Number.isFinite(view.to) && view.to > view.from
          ? { from: view.from, to: view.to } : { from: 0, to: 60 },
        cutoff: cached.cutoff ?? stored?.cutoff ?? 1,
        showRaw: cached.showRaw ?? stored?.showRaw ?? false,
        showRhythm: cached.showRhythm ?? stored?.showRhythm ?? true,
        showRate: cached.showRate ?? stored?.showRate ?? true,
        status: cached.status ?? '',
        mode: cached.mode ?? stored?.mode ?? 'light' as const,
      }
    } catch {
      return {
        file: undefined, dataset: undefined, selectedKey: undefined, focusedRun: undefined, visible: [],
        viewport: { from: 0, to: 60 }, cutoff: 1, showRaw: false, showRhythm: true, showRate: true, eventFilter: 'all',
        status: '', mode: 'light' as const,
      }
    }
  })
  const [dataset, setDataset] = useState<Dataset | undefined>(initial.dataset)
  const [visible, setVisible] = useState<string[]>(initial.visible)
  const [viewport, commitViewport] = useState(initial.viewport)
  const viewportFrame = useRef<number>()
  const pendingViewport = useRef<typeof viewport>()
  const setViewport = useCallback((next: typeof viewport) => {
    if (viewportFrame.current !== undefined) cancelAnimationFrame(viewportFrame.current)
    viewportFrame.current = undefined
    pendingViewport.current = undefined
    commitViewport(next)
  }, [])
  const moveViewport = useCallback((next: typeof viewport) => {
    pendingViewport.current = next
    if (viewportFrame.current !== undefined) return
    viewportFrame.current = requestAnimationFrame(() => {
      viewportFrame.current = undefined
      const latest = pendingViewport.current
      pendingViewport.current = undefined
      if (latest) commitViewport(latest)
    })
  }, [])
  useEffect(() => () => {
    if (viewportFrame.current !== undefined) cancelAnimationFrame(viewportFrame.current)
  }, [])
  const [cutoff, setCutoff] = useState(initial.cutoff)
  const [showRaw, setShowRaw] = useState(initial.showRaw)
  const [showRhythm, setShowRhythm] = useState(initial.showRhythm)
  const [showRate, setShowRate] = useState(initial.showRate)
  const [eventFilter, setEventFilter] = useState(initial.eventFilter)
  const [importing, setImporting] = useState(false)
  const [file, setFile] = useState<File | undefined>(initial.file)
  const run = useDetectorRun(file)
  const busy = importing || run.running
  const analysis = run.analysis
  const [error, setError] = useState('')
  const [status, setStatus] = useState(initial.status)
  const [selectedKey, setSelectedKey] = useState<string | undefined>(initial.selectedKey)
  const focusedRun = useRef(initial.focusedRun)
  const [mode, setMode] = useState<'light' | 'fast' | 'deep'>(initial.mode)
  const [showPanel, setShowPanel] = useState(true)

  /* 稳定回调：面板的绘制 effect 依赖它们，每次渲染新建会导致不断重绘。 */
  const handleSelect = useCallback((key: string) => {
    setSelectedKey(key)
    setShowPanel(true)
  }, [])

  const fileRef = useRef<File | undefined>(initial.file)
  const filterRequest = useRef(0)
  const loadGeneration = useRef(0)
  const [workspaceTasks, setWorkspaceTasks] = useState<WorkspaceTask[]>([])
  const [tasksError, setTasksError] = useState('')
  const csvRef = useRef<HTMLInputElement>(null)
  const clock = useMemo(() => makeClock(dataset?.start), [dataset?.start])
  const eventClock = useMemo(() => makeClock(dataset?.start, true), [dataset?.start])
  const events = useMemo(() => reviewEvents(analysis), [analysis])
  const plotted = useMemo(() => events.filter(event => isEventVisible(event, eventFilter)), [events, eventFilter])

  function locate(start: number, end: number, duration: number) {
    const margin = Math.max(4, (end - start) * 1.2)
    return boundViewport(start - margin, end - start + 2 * margin, duration)
  }
  useEffect(() => {
    if (!analysis || !run.runId || !dataset || focusedRun.current === run.runId) return
    focusedRun.current = run.runId
    setShowPanel(true)
    setEventFilter('all')
    const first = events.find(event => event.group === 'respiratory')
    setSelectedKey(first?.key)
    if (first) setViewport(locate(first.start, first.end, dataset.duration))
  }, [analysis, run.runId, events, dataset])

  const importCsv = useCallback(async (file: File) => {
    delete (window as unknown as { __somnusPendingDetectionTask?: unknown }).__somnusPendingDetectionTask
    const generation = ++loadGeneration.current
    setImporting(true); setError(''); setStatus('正在解析 CSV…')
    filterRequest.current += 1
    fileRef.current = undefined
    clearSessionData(); setFile(undefined); setSelectedKey(undefined); setEventFilter('all')
    try {
      const buffer = await file.arrayBuffer()
      if (generation !== loadGeneration.current) return
      const text = decodeText(buffer)
      const { dataset: parsed } = parseDataset(text, file.name, cutoff)
      fileRef.current = file
      setFile(file)
      setDataset(parsed)
      setVisible(parsed.groups.length ? parsed.groups.flat() : parsed.tracks.map(track => track.name))
      setViewport(boundViewport(0, 60, parsed.duration))
      setStatus('')
    } catch (failure) {
      if (generation !== loadGeneration.current) return
      setError(failure instanceof Error ? failure.message : '解析失败')
      setDataset(undefined)
      setStatus('')
    } finally {
      if (generation === loadGeneration.current) setImporting(false)
    }
  }, [cutoff])

  const refreshWorkspaceTasks = useCallback(async () => {
    try { setWorkspaceTasks(await listWorkspaceTasks()); setTasksError('') }
    catch (failure) { setTasksError(failure instanceof Error ? failure.message : '会话任务暂不可用。') }
  }, [])
  const openWorkspaceTask = useCallback(async (ref: string) => {
    if (!isReportRef(ref)) return
    const generation = ++loadGeneration.current
    filterRequest.current += 1
    setImporting(true); setError(''); setStatus('正在加载已授权会话任务，不会重新检测…')
    try {
      const loaded = await loadWorkspaceTask(ref)
      if (generation !== loadGeneration.current) return
      const parsed = parseDataset(decodeText(await loaded.file.arrayBuffer()), loaded.file.name, cutoff).dataset
      if (generation !== loadGeneration.current) return
      attachWorkspaceTask(loaded.file, loaded.task, loaded.analysis)
      clearSessionData(); fileRef.current = loaded.file; setFile(loaded.file); setDataset(parsed)
      setVisible(parsed.groups.length ? parsed.groups.flat() : parsed.tracks.map(track => track.name))
      setViewport(boundViewport(0, 60, parsed.duration)); setSelectedKey(undefined); setEventFilter('all')
      focusedRun.current = undefined; setShowPanel(true); setMode(loaded.task.mode); setStatus('')
      const host = window as unknown as { __somnusPendingDetectionTask?: { reportRef?: unknown } }
      if (host.__somnusPendingDetectionTask?.reportRef === ref) delete host.__somnusPendingDetectionTask
    } catch (failure) {
      if (generation === loadGeneration.current) { setError(failure instanceof Error ? failure.message : '原任务加载失败。'); setStatus('') }
    } finally { if (generation === loadGeneration.current) setImporting(false) }
  }, [cutoff, setViewport])
  useEffect(() => {
    void refreshWorkspaceTasks()
    const host = window as unknown as { __somnusPendingDetectionTask?: { reportRef?: unknown } }
    const receive = (event: Event) => {
      const ref = (event as CustomEvent).detail?.reportRef
      if (isReportRef(ref)) { void openWorkspaceTask(ref) }
    }
    window.addEventListener('somnus:open-detection-task', receive)
    const pending = host.__somnusPendingDetectionTask?.reportRef
    if (isReportRef(pending)) { void openWorkspaceTask(pending) }
    return () => { window.removeEventListener('somnus:open-detection-task', receive); loadGeneration.current += 1 }
  }, [openWorkspaceTask, refreshWorkspaceTasks])

  // File ownership ends on unmount, not when cutoff-dependent callbacks change.
  useEffect(() => () => { filterRequest.current += 1; fileRef.current = undefined }, [])

  /** 切换截止频率时按原文件重新滤波，不重新解析磁盘。 */
  const reFilter = useCallback((next: number) => {
    const file = fileRef.current
    if (!file) return
    const request = ++filterRequest.current
    void file.arrayBuffer().then(buffer => {
      if (request !== filterRequest.current || fileRef.current !== file) return
      const { dataset: parsed } = parseDataset(decodeText(buffer), file.name, next)
      setDataset(parsed)
      setCutoff(next)
    }).catch(() => setError('更新滤波失败，请重新选择截止频率。'))
  }, [])

  /* 组件卸载（切到会话等）时保存，回来可原样恢复。 */
  const snapshotRef = useRef<Record<string, unknown>>({})
  snapshotRef.current = { file: fileRef.current, dataset, viewport, visible, cutoff, showRaw, showRhythm, showRate, selectedKey, eventFilter, focusedRun: focusedRun.current, status, mode }
  useEffect(() => () => { writeSession(snapshotRef.current, accountOwner) }, [])

  /* 视图参数落 localStorage。
   * 依赖用基本类型，不用 viewport/visible 对象本身——它们每次都新建，
   * 放进依赖会让 effect 每帧重跑并写存储，进而触发无限重渲染。 */
  const viewKey = `${viewport.from.toFixed(2)}:${viewport.to.toFixed(2)}`
  const visibleKey = visible.join('|')
  useEffect(() => {
    const timer = window.setTimeout(() => writeStoredView({
      fileName: dataset?.name,
      viewport: { from: viewport.from, to: viewport.to },
      visible,
      cutoff,
      showRaw,
      showRhythm,
      showRate,
      mode,
    }, accountOwner), 180)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cutoff, dataset?.name, mode, showRaw, showRhythm, showRate, viewKey, visibleKey])

  const funnel = analysis?.funnel as Record<string, unknown> | undefined

  const panelOpen = Boolean(analysis && showPanel)
  const span = viewport.to - viewport.from

  function zoom(factor: number) {
    if (!dataset) return
    const nextSpan = Math.min(dataset.duration, Math.max(1, span * factor))
    setViewport(boundViewport((viewport.from + viewport.to - nextSpan) / 2, nextSpan, dataset.duration))
  }

  const jumpToEvent = useCallback((key: string) => {
    const event = events.find(item => item.key === key)
    if (!dataset || !event) return
    setSelectedKey(key)
    if (Number.isFinite(event.start) && Number.isFinite(event.end)) setViewport(locate(event.start, event.end, dataset.duration))
  }, [events, dataset, setViewport])

  function filterEvents(next: string) {
    setEventFilter(next)
    const matches = events.filter(event => isEventVisible(event, next))
    if (matches.some(event => event.key === selectedKey)) return
    if (matches.length) jumpToEvent(matches[0].key)
    else setSelectedKey(undefined)
  }

  function exportType(filter: string) {
    try {
      const csv = filteredEventCsv(events, filter)
      saveEventCsv('detector-' + filter.replace(/[^a-zA-Z0-9_-]/g, '-') + '.csv', csv)
      setError('')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '导出失败。')
    }
  }

  return <div className="somnus-ui wfd">
    <header className="wfd-head">
      <div>
        <h1>波形分析（Detector）</h1>
        {!dataset && <p className="wfd-description">导入一份 CSV 查看波形，或打开原会话批次核对事件与判定证据。</p>}
        {dataset && <p title={dataset.name}>{dataset.name} · {clock(0)} – {clock(dataset.duration)} · {dataset.tracks.length} 个数据通道{analysis ? '（节律另列）' : ''}</p>}
        {dataset?.minutePrecision && <p role="note">源时间精确到分钟，采样时刻为估算。</p>}
      </div>
      <div className="wfd-actions">
        <input ref={csvRef} type="file" accept=".csv" hidden
          onChange={event => { const file = event.target.files?.[0]; if (file) void importCsv(file); event.target.value = '' }} />
        <button type="button" className="wfd-btn" disabled={busy}
          onClick={() => csvRef.current?.click()}>{importing ? '解析中…' : '导入 CSV'}</button>
        <label className="wfd-mode">检测
          <select value={mode} disabled={busy}
            onChange={event => setMode(event.target.value as 'light' | 'fast' | 'deep')}>
            <option value="light">轻量</option>
            <option value="fast">快速</option>
            <option value="deep">深度</option>
          </select>
        </label>
        <button type="button" className="wfd-btn primary" disabled={!dataset || !fileRef.current || busy || Boolean(run.reportRef) || Boolean(run.submissionUncertain)}
          onClick={() => { setError(''); if (run.paused) run.resume(); else void run.start(mode) }}>
          {run.submissionUncertain ? '提交结果待确认' : run.running ? 'Detector 运行中…' : run.paused ? '继续查看进度' : '开始检测'}</button>
      </div>
    </header>

    <section className="wfd-session-tasks" aria-label="近期会话检测任务">
      <label>会话检测任务 <select value={run.reportRef || ''} onChange={event => { if (event.target.value) void openWorkspaceTask(event.target.value) }}>
        <option value="">请选择已授权任务（不会自动导入）</option>
        {workspaceTasks.map(task => <option key={task.report_ref} value={task.report_ref}>{task.name} · {task.mode} · {task.status === 'done' ? '已完成' : task.status === 'running' ? '运行中' : task.status === 'saved' ? '打开查看状态' : '已中断/失败'}</option>)}
      </select></label>
      <button type="button" className="wfd-btn small" onClick={() => void refreshWorkspaceTasks()}>刷新任务列表</button>
      {run.reportRef && <span>原会话批次 · 无需重复导入或检测</span>}
      {tasksError && <span className="wfd-task-error" role="status">{tasksError}</span>}
    </section>

    {(error || run.error) && <p className="wfd-error" role="alert">{error || run.error}
      {run.paused && run.runId && '　任务 ' + run.runId}</p>}
    {(run.status || status) && <p className="wfd-status" role="status">{run.status || status}</p>}

    {run.submissionUncertain && run.submission && <p className="wfd-status" role="status">
      待核对提交：{run.submission.name} · {run.submission.bytes} 字节 · {run.submission.mode} · {new Date(run.submission.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}。原批次可能仍在后台运行，请先核对结果，勿重复提交。
    </p>}

    <div className="wfd-body" data-wide={panelOpen ? undefined : 'true'}>
      {!dataset && <section className="wfd-welcome">
        <div className="wfd-empty-mark" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 17h6l3-9 5 17 4-12 3 4h5" strokeLinecap="round" strokeLinejoin="round"/></svg></div>
        <h2>从一份波形记录开始</h2>
        <p>导入设备 CSV 后可先查看多通道波形；检测需由你明确启动。原会话结果可从上方任务列表打开，无需重复运行。</p>
        <button type="button" className="wfd-btn primary" disabled={busy}
          onClick={() => csvRef.current?.click()}>选择 CSV 文件</button>
      </section>}
      {dataset && <section className="wfd-viewer" aria-label="波形查看器">
        <div className="wfd-toolbar">
          <button type="button" className="wfd-btn small" disabled={span <= Math.min(1, dataset.duration)}
            onClick={() => zoom(0.5)}>放大</button>
          <button type="button" className="wfd-btn small" disabled={span >= dataset.duration}
            onClick={() => zoom(2)}>缩小</button>
          <button type="button" className="wfd-btn small"
            onClick={() => setViewport({ from: 0, to: dataset.duration })}>全览</button>
          <span className="wfd-span">{clock(viewport.from)} – {clock(viewport.to)}（{span.toFixed(1)} s）</span>
          <label className="wfd-mode">滤波
            <select value={cutoff} onChange={event => reFilter(Number(event.target.value))}>
              <option value="0.5">0.5 Hz</option>
              <option value="1">1 Hz（Detector）</option>
              <option value="2">2 Hz</option>
              <option value="3">3 Hz</option>
            </select>
          </label>
          <label className="wfd-check">
            <input type="checkbox" checked={showRaw} onChange={event => setShowRaw(event.target.checked)} />显示原始
          </label>
          <label className="wfd-check">
            <input type="checkbox" checked={showRhythm} onChange={event => setShowRhythm(event.target.checked)} />峰值与周期标记
          </label>
          {analysis && (!Array.isArray(analysis.peak_cycles) || analysis.decision_evidence_version !== 1) && run.runId && <button type="button"
            className="wfd-btn small" disabled={busy} onClick={() => void run.refreshReport()}
            title="重新读取本批次报告，不重新运行检测">刷新报告数据</button>}
          {analysis && run.runId && <button type="button" className="wfd-btn small" disabled={busy}
            onClick={() => { setError(''); void downloadRunFile(run.runId!, 'reviewed_events.csv')
              .catch(failure => setError(failure instanceof Error ? failure.message : '导出失败。')) }}>
            下载正式事件 CSV</button>}
          {analysis && <button type="button" className="wfd-btn small" aria-expanded={panelOpen}
            aria-controls="wfd-results" onClick={() => setShowPanel(value => !value)}>
            {panelOpen ? '隐藏事件列表' : '显示事件列表'}</button>}
        </div>
        <details className="wfd-channel-picker">
          <summary>通道 <span>{visible.length + (analysis && showRate ? 1 : 0)} / {dataset.tracks.length + (analysis ? 1 : 0)}</span></summary>
          <div className="wfd-channels">
            {analysis && <button type="button" className="wfd-chip" aria-pressed={showRate}
              data-off={showRate ? undefined : 'true'} onClick={() => setShowRate(value => !value)}>
              <i style={{ background: RATE_COLOR }} />{Array.isArray(analysis.peak_cycles) ? RATE_LABEL : LEGACY_RATE_LABEL}
            </button>}
            {dataset.tracks.map(track => {
              const active = visible.includes(track.name)
              return <button key={track.name} type="button" className="wfd-chip" aria-pressed={active}
                data-off={active ? undefined : 'true'}
                onClick={() => setVisible(prev => prev.includes(track.name)
                  ? prev.filter(name => name !== track.name) : [...prev, track.name])}>
                <i style={{ background: track.color }} />{track.name}
              </button>
            })}
          </div>
        </details>
        <RecordOverview dataset={dataset} viewport={viewport} onViewport={moveViewport} />
        <WavePlot
          dataset={dataset}
          analysis={analysis}
          visible={visible}
          viewport={viewport}
          showRaw={showRaw}
          showRhythm={showRhythm}
          showRate={showRate}
          onHideRate={() => setShowRate(false)}
          events={plotted}
          selectedKey={selectedKey}
          onSelect={handleSelect}
          onViewport={moveViewport}
          onVisible={setVisible}
        />
      </section>}
      {analysis && panelOpen && <ReviewedEventList events={events} selectedKey={selectedKey}
        onSelect={jumpToEvent} clock={eventClock}
        filter={eventFilter} onFilter={filterEvents} onExportType={exportType} evidenceNote={analysis.decision_evidence_note}>
        <details className="wfd-stats">
          <summary>检测统计</summary>
          {funnel && <div className="wfd-group">
            <h3>准入漏斗</h3>
            <dl className="wfd-kv">
              <div><dt>筛查线索</dt><dd>{String(funnel.screening_leads ?? '—')}</dd></div>
              <div><dt>准入</dt><dd>{String(funnel.admitted ?? '—')}</dd></div>
              <div><dt>准入排除</dt><dd>{String(funnel.excluded_at_admission ?? '—')}</dd></div>
              <div><dt>保留事件</dt><dd>{String(funnel.retained_events ?? '—')}</dd></div>
            </dl>
          </div>}

          <div className="wfd-group">
            <h3>呼吸节律</h3>
            <dl className="wfd-kv">
              <div><dt>周期数</dt><dd>{analysis.features?.length ?? 0}</dd></div>
              <div><dt>峰值点</dt><dd>{analysis.pulses?.length ?? 0}</dd></div>
              <div><dt>标记点</dt><dd>{analysis.markers?.length ?? 0}</dd></div>
              {typeof analysis.cutoff === 'number' && <div><dt>滤波截止</dt><dd>{analysis.cutoff} Hz</dd></div>}
            </dl>
          </div>

        </details>
      </ReviewedEventList>}
    </div>
  </div>
}

import { useCallback, useSyncExternalStore } from 'react'
import { detectionAccount } from './accountLifecycle.mjs'
import type { DetectorPacket, PublishedRow } from './reviewedEvents'

type Mode = 'light' | 'fast' | 'deep'
type Reply = { status: number; body: ArrayBuffer }
type Init = { method?: string; headers?: Record<string, string>; body?: ArrayBuffer; signal?: AbortSignal; preserveAdmission?: boolean }
type Service = { request(path: string, init?: Init): Promise<Reply> }
type Snapshot = {
  running: boolean; paused: boolean; status: string; error: string
  runId?: string; reportRef?: string; analysis?: DetectorPacket; files: string[]
  submissionUncertain?: boolean; submission?: { name: string; bytes: number; mode: Mode; at: number }
}
type AccountOwner = ReturnType<typeof detectionAccount.capture>
type Session = { owner: AccountOwner; resumeOnReady?: boolean; resumeOnMount?: boolean; pollController?: AbortController; snapshot: Snapshot; subscribers: Set<() => void> }
const empty: Snapshot = { running: false, paused: false, status: '', error: '', files: [] }
const sessions = new WeakMap<File, Session>()
const activeSessions = new Set<WeakRef<Session>>()

function trackSession(session: Session) {
  activeSessions.add(new WeakRef(session))
  return session
}

detectionAccount.subscribe(owner => {
  for (const reference of activeSessions) {
    const session = reference.deref()
    if (!session) { activeSessions.delete(reference); continue }
    if (!detectionAccount.sameAccount(session.owner)) {
      session.subscribers.clear()
      activeSessions.delete(reference)
      continue
    }
    if (!owner.key) {
      session.resumeOnReady = session.resumeOnReady || session.snapshot.running || Boolean(session.snapshot.paused && session.snapshot.runId)
      if (session.snapshot.running) {
        session.snapshot = { ...session.snapshot, running: false, paused: true, status: '连接恢复后继续查看同一任务。' }
        for (const notify of session.subscribers) notify()
      }
      continue
    }
    session.resumeOnReady = session.resumeOnReady || session.snapshot.running || Boolean(session.snapshot.paused && session.snapshot.runId)
    session.owner = owner
    if (session.resumeOnReady && session.snapshot.runId && !session.resumeOnMount) {
      session.resumeOnReady = false
      session.snapshot = { ...session.snapshot, running: true, paused: false, error: '' }
      for (const notify of session.subscribers) notify()
      void poll(session, session.snapshot.runId)
    }
  }
})
const allowedCsv = ['reviewed_events.csv', 'review_decisions.csv', 'device_events.csv', 'reviewed_waveforms.csv']

function update(session: Session, patch: Partial<Snapshot>, owner = session.owner) {
  if (session.owner !== owner || !detectionAccount.current(owner)) return
  session.snapshot = { ...session.snapshot, ...patch }
  for (const notify of session.subscribers) notify()
}

export async function request(path: string, init?: Init) {
  const owner = detectionAccount.capture()
  if (!detectionAccount.current(owner)) throw new Error('账号连接尚未就绪。')
  const bridge = (window as unknown as { somnusApi?: Service }).somnusApi
  if (!bridge) throw new Error('无法连接 Somnus 本机服务。')
  let timer: number | undefined
  let response: Reply
  const timeout = new AbortController()
  let detachAbort: (() => void) | undefined
  try {
    const { preserveAdmission, signal: operationSignal, ...options } = init ?? {}
    const signal = AbortSignal.any([timeout.signal, ...(!preserveAdmission ? [owner.signal] : []), ...(operationSignal ? [operationSignal] : [])])
    const aborted = new Promise<never>((_, reject) => {
      const cancel = () => reject(new Error(timeout.signal.aborted ? '本机服务暂未响应。' : '本次进度查看已暂停。'))
      signal.addEventListener('abort', cancel, { once: true })
      detachAbort = () => signal.removeEventListener('abort', cancel)
      if (signal.aborted) cancel()
    })
    response = await Promise.race([bridge.request(path, { ...options, signal }), aborted, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => { timeout.abort(); reject(new Error('本机服务暂未响应。')) }, 30000)
    })])
  } finally {
    window.clearTimeout(timer)
    detachAbort?.()
    timeout.abort()
  }
  if (init?.signal?.aborted) throw new Error('本次进度查看已暂停。')
  if (!detectionAccount.current(owner) && !(init?.preserveAdmission && detectionAccount.sameAccount(owner))) throw new Error('账号已变化，本次读取已停止。')
  if (response.status < 200 || response.status >= 300) {
    let message = ''
    try { const error = JSON.parse(new TextDecoder().decode(response.body)).error; message = typeof error === 'string' ? error : error?.message } catch { /* Non-JSON response. */ }
    throw Object.assign(new Error(message || `本机服务返回 ${response.status}。`), { httpStatus: response.status })
  }
  return response.body
}

async function json<T>(path: string, init?: Init): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await request(path, init))) as T
}

// Older local services expose complete published rows through the original CSV files.
function csvRows(bytes: ArrayBuffer): PublishedRow[] {
  const text = new TextDecoder().decode(bytes)
  const rows: PublishedRow[] = []
  let header: string[] | undefined, fields: string[] = [], value = '', quoted = false
  for (let i = 0; i <= text.length; i++) {
    const c = text[i]
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++ } else quoted = !quoted
    } else if (c === ',' && !quoted) {
      fields.push(value); value = ''
    } else if (c === undefined || (!quoted && (c === '\r' || c === '\n'))) {
      if (c === '\r' && text[i + 1] === '\n') i++
      fields.push(value)
      if (!header) header = fields
      else if (fields.some(Boolean)) rows.push(Object.fromEntries(header.map((key, col) => [key, fields[col] || ''])))
      fields = []; value = ''
    } else value += c
  }
  return rows
}

async function readPacket(base: string, files: string[], signal?: AbortSignal) {
  const packet = await json<DetectorPacket>(base + '/analysis', { signal })
  const read = async (file: string) => csvRows(await request(base + '/report?name=' + file, { signal }))
  if (!Array.isArray(packet.reviewed_events)) {
    if (!files.includes('reviewed_events.csv')) throw new Error('该任务未提供 Detector 正式事件清单。')
    packet.reviewed_events = await read('reviewed_events.csv')
  }
  if (!packet.review_decisions && files.includes('review_decisions.csv')) packet.review_decisions = await read('review_decisions.csv')
  if (!packet.device_events && files.includes('device_events.csv')) packet.device_events = await read('device_events.csv')
  if (!packet.auxiliary_events && files.includes('reviewed_waveforms.csv')) {
    packet.auxiliary_events = (await read('reviewed_waveforms.csv')).filter(row => row.waveform_disposition === 'auxiliary_evidence')
  }
  return packet
}

export type WorkspaceTask = { report_ref: string; name: string; bytes: number; mode: Mode; status: string; stage?: string }
const workspaceBase = '/api/assistant/detection-workspace/tasks'
export function isReportRef(value: unknown): value is string { return typeof value === 'string' && /^view_[a-f0-9]{64}$/.test(value) }
export async function listWorkspaceTasks() { return (await json<{items: WorkspaceTask[]}>(workspaceBase)).items }
export async function loadWorkspaceTask(ref: string) {
  if (!isReportRef(ref)) throw new Error('报告引用无效，请从会话任务中选择。')
  const base = workspaceBase + '/' + ref
  const task = await json<WorkspaceTask>(base)
  const bytes = await request(base + '/csv')
  const file = new File([bytes], task.name, { type: 'text/csv' })
  const analysis = task.status === 'done' ? await json<DetectorPacket>(base + '/analysis') : undefined
  return { task, file, analysis }
}
export function attachWorkspaceTask(file: File, task: WorkspaceTask, analysis?: DetectorPacket) {
  const session: Session = { owner: detectionAccount.capture(), snapshot: { ...empty, runId: task.report_ref, reportRef: task.report_ref,
    analysis, running: task.status === 'running', paused: false,
    status: analysis ? '已加载原会话批次结果，未重新检测。' : task.status === 'failed' ? '原任务已失败或中断，未重新启动。' : '原会话任务仍在运行，正在查询同一任务。' }, subscribers: new Set() }
  trackSession(session)
  sessions.set(file, session)
  if (task.status === 'running') void poll(session, task.report_ref)
}

export async function downloadRunFile(id: string, name: string) {
  if (!allowedCsv.includes(name)) throw new Error('未提供这份 Detector 导出。')
  const base = isReportRef(id) ? workspaceBase + '/' + id : '/api/expert/runs/' + encodeURIComponent(id)
  const bytes = await request(base + '/report?name=' + encodeURIComponent(name))
  saveEventCsv(name, bytes)
}

export function saveEventCsv(name: string, contents: string | ArrayBuffer) {
  const url = URL.createObjectURL(new Blob([contents], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url; link.download = name
  document.body.appendChild(link); link.click(); link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10000)
}

type Progress = { id?: string; status: string; elapsed?: number; stage?: string; stage_label?: string; error?: string; files?: string[] }
const stages: Record<string,string> = {
  starting: '等待 Detector 启动', reading: '读取波形', screening: '筛查候选', reviewing: '复核候选', publishing: '生成报告',
}

async function poll(session: Session, id: string) {
  const owner = session.owner
  session.pollController?.abort()
  const controller = new AbortController()
  session.pollController = controller
  const signal = AbortSignal.any([owner.signal, controller.signal])
  const publish = (patch: Partial<Snapshot>) => {
    if (!signal.aborted && session.pollController === controller) update(session, patch, owner)
  }
  const base = session.snapshot.reportRef ? workspaceBase + '/' + session.snapshot.reportRef : '/api/expert/runs/' + encodeURIComponent(id)
  const deadline = Date.now() + 30 * 60_000
  try {
    while (Date.now() < deadline && detectionAccount.current(owner) && !signal.aborted) {
      const reply = await json<Progress>(base, { signal })
      if (!detectionAccount.current(owner) || signal.aborted) return
      if (reply.status === 'failed') {
        publish({ running: false, paused: false, error: reply.error || 'Detector 未能完成。', status: '' })
        return
      }
      if (reply.status === 'done') {
        const files = reply.files || []
        publish({ status: '正在载入 Detector 发布结果…' })
        const analysis = session.snapshot.reportRef ? await json<DetectorPacket>(base + '/analysis', { signal }) : await readPacket(base, files, signal)
        publish({ analysis, files, running: false, paused: false,
          status: `检测完成 · 正式呼吸事件 ${analysis.reviewed_events?.length || 0} 段 · 呼吸周期 ${analysis.features?.length || 0} 个` })
        return
      }
      if (reply.status !== 'running') throw new Error('本机服务返回了未识别的任务状态。')
      const label = reply.stage_label || stages[reply.stage || ''] || '已提交，等待 Detector 更新进度'
      publish({ status: `${label} · 已用 ${Math.round(reply.elapsed || 0)} 秒` })
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) { reject(new Error('账号连接已变化。')); return }
        const finish = () => { signal.removeEventListener('abort', cancel); resolve() }
        const timer = window.setTimeout(finish, 1500)
        const cancel = () => { window.clearTimeout(timer); signal.removeEventListener('abort', cancel); reject(new Error('账号连接已变化。')) }
        signal.addEventListener('abort', cancel, { once: true })
      })
    }
    throw new Error('本次进度查看已超时。')
  } catch (err) {
    publish({ running: false, paused: true,
      error: (err instanceof Error ? err.message : '暂时无法读取任务。') + ' 可以继续查看同一任务。' })
  } finally {
    if (session.pollController === controller) session.pollController = undefined
  }
}

export function useDetectorRun(file?: File) {
  let session = file ? sessions.get(file) : undefined
  if (file && (!session || !detectionAccount.sameAccount(session.owner))) { session = trackSession({ owner: detectionAccount.capture(), snapshot: empty, subscribers: new Set() }); sessions.set(file, session) }
  const subscribe = useCallback((notify: () => void) => {
      session?.subscribers.add(notify)
      if (session?.resumeOnMount && detectionAccount.current(session.owner)) {
        session.resumeOnMount = false
        if (session.snapshot.runId) {
          update(session, { running: true, paused: false, error: '' })
          void poll(session, session.snapshot.runId)
        } else if (!session.snapshot.submissionUncertain) {
          update(session, { running: true, paused: false, status: '正在等待已提交任务的编号…' })
        }
      }
      return () => {
        if (!session) return
        session.subscribers.delete(notify)
        if (session.subscribers.size === 0 && (session.snapshot.running || Boolean(session.snapshot.paused && session.snapshot.runId))) {
          session.resumeOnMount = true
          session.pollController?.abort()
          session.pollController = undefined
          update(session, { running: false, paused: true, status: '返回检测页后继续查看同一任务。' })
        }
      }
    }, [session])
  const state = useSyncExternalStore(subscribe, () => session?.snapshot ?? empty)
  async function start(mode: Mode) {
    if (!session || !detectionAccount.current(session.owner) || !file || session.snapshot.reportRef || session.snapshot.running || session.snapshot.paused || session.snapshot.submissionUncertain) return
    const owner = session.owner
    update(session, { ...empty, running: true, status: '提交 Detector…', runId: undefined, analysis: undefined, submissionUncertain: false,
      submission: { name: file.name, bytes: file.size, mode, at: Date.now() } })
    let submitted = false
    try {
      const body = await file.arrayBuffer()
      if (!detectionAccount.current(owner)) {
        if (detectionAccount.sameAccount(owner)) {
          session.resumeOnReady = false
          session.snapshot = { ...session.snapshot, running: false, paused: false, status: '连接发生变化，文件尚未提交。请确认后重新开始。' }
          for (const notify of session.subscribers) notify()
        }
        return
      }
      submitted = true
      const result = await json<Progress>('/api/expert/runs', { method: 'POST',
        headers: { 'Content-Type': 'text/csv', 'X-Filename': encodeURIComponent(file.name), 'X-Mode': mode },
        body, preserveAdmission: true })
      if (!detectionAccount.sameAccount(owner)) return
      if (!result.id) throw new Error('本机服务未返回任务编号。')
      if (!detectionAccount.current(owner) || session.resumeOnMount) {
        session.snapshot = { ...session.snapshot, runId: result.id, running: false, paused: true }
        session.resumeOnReady = true
        if (detectionAccount.current(session.owner) && !session.resumeOnMount) {
          session.resumeOnReady = false
          update(session, { running: true, paused: false })
          void poll(session, result.id)
        }
        return
      }
      update(session, { runId: result.id }, owner)
      await poll(session, result.id)
    } catch (err) {
      if (!detectionAccount.sameAccount(owner)) return
      const status = (err as { httpStatus?: number })?.httpStatus
      const uncertain = submitted && !(typeof status === 'number' && status >= 400 && status < 500)
      session.resumeOnReady = false
      session.snapshot = { ...session.snapshot, running: false, paused: uncertain, submissionUncertain: uncertain,
        status: uncertain ? '提交结果尚未确认，未自动重发。请保留当前文件、模式和提交时间供核对。' : '',
        error: err instanceof Error ? err.message : '提交失败。' }
      for (const notify of session.subscribers) notify()
    }
  }
  function resume() {
    if (!session || !detectionAccount.current(session.owner) || !state.runId || !session.snapshot.paused || session.snapshot.running) return
    update(session, { paused: false, running: true, error: '' })
    void poll(session, state.runId)
  }
  async function refreshReport() {
    if (!session || !detectionAccount.current(session.owner) || !state.runId || state.running) return
    const owner = session.owner
    update(session, { status: '正在刷新报告数据…', error: '' })
    try {
      const base = session.snapshot.reportRef ? workspaceBase + '/' + session.snapshot.reportRef : '/api/expert/runs/' + encodeURIComponent(state.runId)
      const reply = await json<Progress>(base)
      if (reply.status !== 'done') throw new Error('该检测批次尚未完成')
      const files = reply.files || []
      const analysis = session.snapshot.reportRef ? await json<DetectorPacket>(base + '/analysis') : await readPacket(base, files)
      update(session, { analysis, files, status: '报告数据已刷新', error: '' }, owner)
    } catch (error) {
      update(session, { status: '', error: error instanceof Error ? error.message : '报告刷新失败' }, owner)
    }
  }
  return { ...state, start, resume, refreshReport }
}

import { detectionAccount } from './accountLifecycle.mjs'
import type { Dataset } from './signal'

/**
 * 工作台会话缓存。
 *
 * 目的：切到「会话」再回到工具页时，波形、检测结果和视口都还在，不用重新导入。
 *   - 数据集（几十万点的 Float32Array）放在模块级变量里：切页只卸载组件，
 *     不销毁模块，所以这些数组仍在内存里。
 *   - 视口、通道、参数存 localStorage：即使重载页面或重启客户端也能恢复上次视图。
 * 只缓存最近一次，不累积（数据集可达上百 MB）。
 *
 * 注意：localStorage 只在模块加载时读一次。曾经在 render 里读，
 * 每次渲染都访问存储并产生新对象，配合 effect 依赖导致无限重渲染。
 */

type Session = {
  file?: File
  dataset?: Dataset
  selectedKey?: string
  eventFilter?: string
  focusedRun?: string
  viewport?: { from: number; to: number }
  visible?: string[]
  cutoff?: number
  showRaw?: boolean
  showRhythm?: boolean
  showRate?: boolean
  status?: string
  mode?: 'light' | 'fast' | 'deep'
}

type StoredView = {
  fileName?: string
  viewport?: { from: number; to: number }
  visible?: string[]
  cutoff?: number
  showRaw?: boolean
  showRhythm?: boolean
  showRate?: boolean
  mode?: 'light' | 'fast' | 'deep'
}

const STORAGE_KEY = 'somnus-waveform-detector:view'

function accountStorageKey(): string | undefined {
  try {
    const scope = window.sessionStorage.getItem('somnus-account-scope')
    return scope && /^[a-f0-9]{64}$/.test(scope) ? STORAGE_KEY + ':' + scope : undefined
  } catch { return undefined }
}

let activeKey = typeof window === 'undefined' ? undefined : accountStorageKey()
let session: Session = {}
/** 只在模块初始化时读一次，之后都从内存取。 */
let storedView: StoredView | undefined

function loadStored(): StoredView | undefined {
  try {
    if (!activeKey) return undefined
    const raw = window.localStorage.getItem(activeKey)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as StoredView
    return parsed && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

storedView = typeof window === 'undefined' ? undefined : loadStored()

export function readSession(): Session {
  refreshAccount()
  return session
}

export function writeSession(next: Partial<Session>, owner = detectionAccount.capture()): void {
  if (!detectionAccount.sameAccount(owner)) return
  refreshAccount()
  session = { ...session, ...next }
}

export function clearSessionData(): void {
  session = { ...session, file: undefined, dataset: undefined, selectedKey: undefined, focusedRun: undefined }
}

/** 已缓存的上次视图（同步返回，不再访问存储）。 */
export function readStoredView(): StoredView | undefined {
  refreshAccount()
  return storedView
}

let writeTimer: number | undefined

function refreshAccount(): void {
  const next = typeof window === 'undefined' ? undefined : accountStorageKey()
  if (next === activeKey) return
  if (writeTimer !== undefined) window.clearTimeout(writeTimer)
  writeTimer = undefined
  activeKey = next
  session = {}
  storedView = activeKey ? loadStored() : undefined
}

detectionAccount.subscribe(owner => {
  const nextKey = accountStorageKey()
  if (!owner.accountChanged && nextKey && nextKey === activeKey) {
    if (writeTimer !== undefined && typeof window !== 'undefined') window.clearTimeout(writeTimer)
    writeTimer = undefined
    return
  }
  if (writeTimer !== undefined && typeof window !== 'undefined') window.clearTimeout(writeTimer)
  writeTimer = undefined
  session = {}
  storedView = undefined
  activeKey = undefined
  if (typeof window !== 'undefined') delete (window as unknown as { __somnusPendingDetectionTask?: unknown }).__somnusPendingDetectionTask
})

/** 视图参数节流写入，避免滚动/缩放时高频写 localStorage。 */
export function writeStoredView(view: StoredView, owner = detectionAccount.capture()): void {
  if (!detectionAccount.sameAccount(owner)) return
  refreshAccount()
  storedView = view
  if (typeof window === 'undefined' || !activeKey) return
  const key = activeKey
  if (writeTimer !== undefined) window.clearTimeout(writeTimer)
  writeTimer = window.setTimeout(() => {
    writeTimer = undefined
    try {
      if (detectionAccount.sameAccount(owner) && detectionAccount.current(detectionAccount.capture()) && accountStorageKey() === key) window.localStorage.setItem(key, JSON.stringify(storedView))
    } catch {
      /* 存储不可用时忽略 */
    }
  }, 800)
}

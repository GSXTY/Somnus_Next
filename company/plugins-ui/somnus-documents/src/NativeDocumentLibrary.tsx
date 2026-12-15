import {EmptyState} from '../../../page_design/frontend/src/shared/EmptyState'
import { useServiceRecovery } from '../../../page_design/frontend/src/shared/useServiceRecovery'
import { Fragment, useEffect, useId, useRef, useState } from 'react'
import type { DragEvent, ReactNode } from 'react'
// 共享数据桥：网页版与插件版引用同一位置，不搬走、不改动。
import { documentBridge, personalDocumentsChangedEvent } from '../../../page_design/frontend/src/documents/documentLibraryBridge'
import type { DocumentEntry, DocumentListing, DocumentScope } from '../../../page_design/frontend/src/documents/documentLibraryBridge'
import { describeError } from '../../../page_design/frontend/src/shared/errors.mjs'
import './native-documents.css'
import {DocumentPreview} from './DocumentPreview'

const labels: Record<DocumentScope, string> = { private: '个人文档', shared: '共享文档' }
const emptyPaths: Record<DocumentScope, string> = { private: '', shared: '' }
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

type EditDialog = { kind: 'folder' } | { kind: 'file' } | { kind: 'delete'; entry: DocumentEntry }
type ViewMode = 'list' | 'grid'
type SortMode = 'name' | 'modified' | 'size'

type FileType = { label: string; abbr: string; tone: string }
const fileTypes: Record<string, FileType> = {
  md: { label: 'Markdown', abbr: 'MD', tone: 'md' },
  markdown: { label: 'Markdown', abbr: 'MD', tone: 'md' },
  csv: { label: 'CSV', abbr: 'CSV', tone: 'txt' },
  tsv: { label: 'TSV', abbr: 'TSV', tone: 'txt' },
  txt: { label: '纯文本', abbr: 'TXT', tone: 'txt' },
  log: { label: '纯文本', abbr: 'TXT', tone: 'txt' },
  json: { label: 'JSON', abbr: 'JSON', tone: 'txt' },
  pdf: { label: 'PDF', abbr: 'PDF', tone: 'pdf' },
  doc: { label: 'Word', abbr: 'DOC', tone: 'doc' },
  docx: { label: 'Word', abbr: 'DOC', tone: 'doc' },
  docm: { label: 'Word', abbr: 'DOC', tone: 'doc' },
  xls: { label: 'Excel', abbr: 'XLS', tone: 'xls' },
  xlsx: { label: 'Excel', abbr: 'XLS', tone: 'xls' },
  xlsm: { label: 'Excel', abbr: 'XLS', tone: 'xls' },
  png: { label: '图片', abbr: 'IMG', tone: 'img' },
  jpg: { label: '图片', abbr: 'IMG', tone: 'img' },
  jpeg: { label: '图片', abbr: 'IMG', tone: 'img' },
  gif: { label: '图片', abbr: 'IMG', tone: 'img' },
  webp: { label: '图片', abbr: 'IMG', tone: 'img' },
  py: { label: '代码', abbr: 'PY', tone: 'txt' },
  js: { label: '代码', abbr: 'JS', tone: 'txt' },
  mjs: { label: '代码', abbr: 'JS', tone: 'txt' },
  ts: { label: '代码', abbr: 'TS', tone: 'txt' },
  tsx: { label: '代码', abbr: 'TS', tone: 'txt' },
  jsx: { label: '代码', abbr: 'JS', tone: 'txt' },
  java: { label: '代码', abbr: 'JAVA', tone: 'txt' },
  c: { label: '代码', abbr: 'C', tone: 'txt' },
  cpp: { label: '代码', abbr: 'C++', tone: 'txt' },
  h: { label: '代码', abbr: 'H', tone: 'txt' },
  go: { label: '代码', abbr: 'GO', tone: 'txt' },
  rs: { label: '代码', abbr: 'RS', tone: 'txt' },
  sql: { label: 'SQL', abbr: 'SQL', tone: 'txt' },
  sh: { label: '脚本', abbr: 'SH', tone: 'txt' },
  bat: { label: '脚本', abbr: 'BAT', tone: 'txt' },
  ps1: { label: '脚本', abbr: 'PS1', tone: 'txt' },
  yaml: { label: '配置', abbr: 'YML', tone: 'txt' },
  yml: { label: '配置', abbr: 'YML', tone: 'txt' },
  toml: { label: '配置', abbr: 'TOML', tone: 'txt' },
  ini: { label: '配置', abbr: 'INI', tone: 'txt' },
  conf: { label: '配置', abbr: 'CFG', tone: 'txt' },
  html: { label: '网页', abbr: 'HTML', tone: 'txt' },
  htm: { label: '网页', abbr: 'HTML', tone: 'txt' },
  xml: { label: 'XML', abbr: 'XML', tone: 'txt' },
}

function typeOf(entry: DocumentEntry): FileType {
  if (entry.kind === 'folder') return { label: '文件夹', abbr: 'DIR', tone: 'folder' }
  const extension = entry.name.includes('.') ? entry.name.split('.').pop()!.toLowerCase() : ''
  return fileTypes[extension] ?? {
    label: extension ? extension.toUpperCase() : '文件',
    abbr: extension ? extension.toUpperCase().slice(0, 4) : 'FILE',
    tone: 'txt',
  }
}

function extensionOf(entry: DocumentEntry) {
  return entry.kind === 'file' && entry.name.includes('.') ? entry.name.split('.').pop()!.toUpperCase() : 'DIR'
}

function formatSize(size?: number) {
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return '—'
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

function formatModified(value?: string) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function shortModified(value?: string) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function sortEntries(entries: DocumentEntry[], sort: SortMode) {
  const metric = (entry: DocumentEntry) => sort === 'modified'
    ? (entry.modifiedAt ? Date.parse(entry.modifiedAt) : Number.NaN)
    : sort === 'size' ? entry.size : undefined
  return [...entries].sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'folder' ? -1 : 1
    const a = metric(left), b = metric(right)
    if (typeof a === 'number' || typeof b === 'number') {
      const knownA = typeof a === 'number' && Number.isFinite(a), knownB = typeof b === 'number' && Number.isFinite(b)
      if (knownA && knownB && a !== b) return b - a
      if (knownA !== knownB) return knownA ? -1 : 1
    }
    return collator.compare(left.name, right.name)
  })
}

/** 类型色标 / 文件图标：配色与原型一致，tone 对应 CSS 变量。 */
function TypeBadge({ type }: { type: FileType }) {
  return <span className={`sd-type-badge tone-${type.tone}`} aria-hidden="true">{type.abbr}</span>
}

function FileIcon({ entry }: { entry: DocumentEntry }) {
  const type = typeOf(entry)
  const ext = extensionOf(entry)
  return <div className="sd-file-icon">
    <svg viewBox="0 0 48 48" fill="none" stroke={`var(--sd-${type.tone})`} strokeWidth="2.4"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {entry.kind === 'folder'
        ? <path d="M6 13h13l4 5h19v20H6z" fill={`var(--sd-${type.tone})`} fillOpacity=".08" />
        : <><path d="M11 5h18l9 9v29H11z" fill={`var(--sd-${type.tone})`} fillOpacity=".08" />
          <path d="M29 5v9h9" /><path d="M17 24h14M17 30h14M17 36h9" /></>}
    </svg>
    <span className="sd-file-ext" style={{ color: `var(--sd-${type.tone})` }}>{ext}</span>
  </div>
}

function DocumentModal({ title, busy = false, onClose, children }: {
  title: string; busy?: boolean; onClose(): void; children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} className="sd-dialog" aria-label={title}
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <header><h2>{title}</h2><button type="button" disabled={busy} onClick={onClose} aria-label="关闭">×</button></header>
    {children}
  </dialog>
}

function FolderIcon({ depth = 0, open = false }: { depth?: number; open?: boolean }) {
  return <svg className="sd-twisty" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"
    data-open={open ? 'true' : undefined}>
    <path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function DetailsIcon() {
  return <svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M7 4.5h8l3 3V19a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 19V6a1.5 1.5 0 0 1 1.5-1.5H7z" />
    <path d="M15 4.5V8h3" />
  </svg>
}

export function NativeDocumentLibrary() {
  const bridge = documentBridge()!
  const [scope, setScope] = useState<DocumentScope>('private')
  const [paths, setPaths] = useState<Record<DocumentScope, string>>(emptyPaths)
  const [listing, setListing] = useState<DocumentListing>()
  const [listingScope, setListingScope] = useState<DocumentScope>('private')
  const [listings, setListings] = useState<Record<string, DocumentListing>>({})
  const [loading, setLoading] = useState(true)
  const [mutating, setMutating] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useServiceRecovery(() => setRevision(value => value + 1))
  const [dialog, setDialog] = useState<EditDialog>()
  const [name, setName] = useState('')
  const [content, setContent] = useState('')
  const [dialogError, setDialogError] = useState('')
  const [preview, setPreview] = useState<{ scope:DocumentScope; entry: DocumentEntry }>()
  const [view, setView] = useState<ViewMode>('list')
  const [sort, setSort] = useState<SortMode>('modified')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<DocumentEntry>()
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({})
  const [dragging, setDragging] = useState(false)
  const [detailOpen, setDetailOpen] = useState(false)
  const [navOpen, setNavOpen] = useState(false)
  const railId=useId(),navToggle=useRef<HTMLButtonElement>(null),railElement=useRef<HTMLElement>(null)
  const [drawers,setDrawers]=useState(()=>({rail:window.matchMedia('(max-width:860px)').matches,detail:window.matchMedia('(max-width:1040px)').matches}))
  useEffect(()=>{const rail=window.matchMedia('(max-width:860px)'),detail=window.matchMedia('(max-width:1040px)'),update=()=>setDrawers({rail:rail.matches,detail:detail.matches});rail.addEventListener('change',update);detail.addEventListener('change',update);return()=>{rail.removeEventListener('change',update);detail.removeEventListener('change',update)}},[])
  useEffect(()=>{if(!drawers.rail||!navOpen)return;railElement.current?.querySelector<HTMLButtonElement>('button')?.focus();const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!event.isComposing&&!document.querySelector('dialog[open]')){event.preventDefault();event.stopPropagation();setNavOpen(false);navToggle.current?.focus()}};document.addEventListener('keydown',escape,true);return()=>document.removeEventListener('keydown',escape,true)},[drawers.rail,navOpen])
  const [dark, setDark] = useState(() => document.body.hasAttribute('data-ds-dark-theme'))
  const locked = useRef(false)
  const mounted = useRef(true)
  const folder = paths[scope]
  const current = listingScope === scope && listing?.folder === folder ? listing : undefined
  const busy = loading || mutating
  const cacheKey = (nextScope: DocumentScope, nextFolder: string) => `${nextScope}:${nextFolder}`

  // 明暗主题跟随宿主 body[data-ds-dark-theme]；不写 localStorage、不改宿主属性。
  useEffect(() => {
    const update = () => setDark(document.body.hasAttribute('data-ds-dark-theme'))
    const observer = new MutationObserver(update)
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
    update()
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    void bridge.list(scope, folder).then(value => {
      if (!active) return
      setListing(value)
      setListingScope(scope)
      setListings(cache => ({ ...cache, [cacheKey(scope, value.folder)]: value }))
    })
      .catch(failure => { if (active) setError(describeError(failure, '读取文档失败')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [bridge, scope, folder, revision])
  useEffect(() => {
    if (scope !== 'private') return
    const refresh = () => setRevision(value => value + 1)
    window.addEventListener(personalDocumentsChangedEvent, refresh)
    return () => window.removeEventListener(personalDocumentsChangedEvent, refresh)
  }, [scope])

  function navigate(path: string) {
    if (path === folder) return
    setPreview(undefined)
    setLoading(true)
    setListing(undefined)
    setSelected(undefined)
    setPaths(previous => ({ ...previous, [scope]: path }))
  }
  function switchScope(next: DocumentScope) {
    if (next === scope) return
    setPreview(undefined)
    setLoading(true)
    setListing(undefined)
    setScope(next)
    setSearch('')
    setSelected(undefined)
    setNavOpen(false)
  }
  async function run(action: () => Promise<DocumentListing | void>, report = setError) {
    if (locked.current) return false
    locked.current = true
    setMutating(true)
    setError('')
    try {
      const result = await action()
      if (mounted.current && result) {
        setListing(result)
        setListingScope(scope)
        setListings(cache => ({ ...cache, [cacheKey(scope, result.folder)]: result }))
        setRevision(value => value + 1)
      }
      return true
    } catch (failure) {
      if (mounted.current) report(describeError(failure, '文档操作失败'))
      return false
    } finally {
      locked.current = false
      if (mounted.current) setMutating(false)
    }
  }
  function edit(next: EditDialog) {
    setName('')
    setContent('')
    setDialogError('')
    setDialog(next)
  }
  async function confirm() {
    if (!dialog) return
    setDialogError('')
    const succeeded = await run(async () => {
      // 保留全部现有 bridge 调用，路径与参数不变。
      if (dialog.kind === 'folder') return bridge.createFolder(folder, name.trim())
      if (dialog.kind === 'file') return bridge.createFile!(folder, name.trim(), content)
      return bridge.deleteEntry!(dialog.entry.path)
    }, setDialogError)
    if (succeeded && mounted.current) setDialog(undefined)
  }
  function open(entry: DocumentEntry) {
    setPreview({scope,entry})
  }
  async function dropFiles(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    if (scope !== 'private' || busy) return
    const files = Array.from(event.dataTransfer.files)
    if (!files.length) return
    // 保留 importFiles：拖放导入与按钮导入走同一 bridge。
    await run(() => bridge.importFiles(folder, files))
  }

  const title = dialog?.kind === 'folder' ? '新建文件夹' : dialog?.kind === 'file' ? '新建文件' : '删除文档'
  const rootListing = listings[cacheKey(scope, '')]
  const rootCount = rootListing?.configured === false ? undefined : rootListing?.entries.length
  const filtered = sortEntries(
    (current?.entries ?? []).filter(entry => !search.trim() || entry.name.toLowerCase().includes(search.trim().toLowerCase())),
    sort)

  // 目录树：从递归 listing 缓存中收集文件夹，支持展开/收起；不做收藏/最近。
  const folders: { entry: DocumentEntry; depth: number; children: number }[] = []
  function collect(parent: string, depth: number) {
    const value = listings[cacheKey(scope, parent)]
    if (!value) return
    for (const entry of value.entries) {
      if (entry.kind !== 'folder') continue
      const childCount = listings[cacheKey(scope, entry.path)]?.entries.length ?? 0
      folders.push({ entry, depth, children: childCount })
      collect(entry.path, depth + 1)
    }
  }
  collect('', 0)

  const emptyState = (() => {
    if (loading) return <EmptyState className="sd-empty" tone="loading" title="正在读取文档" description="正在获取当前空间的文档列表…"/>
    if (!current) return <EmptyState className="sd-empty" tone="error" title="暂时无法显示文档" description="请确认文档服务可用，然后重试。"><button type="button" className="sd-btn" onClick={()=>setRevision(value=>value+1)}>刷新文档</button></EmptyState>
    if (scope === 'shared' && current.configured === false) return <EmptyState className="sd-empty" title="尚未配置共享文档" description="在配置中心授权共享目录后才可查看。未授权时不会展示示例文件。"/>
    if (search.trim() && !filtered.length) return <EmptyState className="sd-empty" title="没有匹配的文档" description={`当前文件夹没有名称包含“${search.trim()}”的文件。`}><button type="button" className="sd-btn" onClick={()=>setSearch('')}>清除搜索</button></EmptyState>
    if (!current.entries.length) return <EmptyState className="sd-empty" title={folder?'此文件夹暂无文档':'暂无文档'} description={scope==='private'?'将文件拖入导入区，或使用「新建」开始整理。':'此目录为空。'}/>
    return null
  })()

  function selectEntry(entry: DocumentEntry) {
    setSelected(entry)
    setDetailOpen(true)
  }
  function activate(entry: DocumentEntry) {
    if (entry.kind === 'folder') navigate(entry.path)
    else void open(entry)
  }

  function detailPanel() {
    if (!selected) return <EmptyState className="sd-detail-empty" title="尚未选择文件" description="选择一份文档，查看文件信息与预览。"/>
    const type = typeOf(selected)
    const isFolder = selected.kind === 'folder'
    return <>
      <button type="button" className="sd-detail-close" aria-label="关闭详情" onClick={() => setDetailOpen(false)}>×</button>
      <div className="sd-detail-top">
        <FileIcon entry={selected} />
        <h3>{selected.name}</h3>
        <div className="sd-detail-where">{folder || labels[scope]}</div>
        <div className="sd-detail-actions">
          {isFolder
            ? <button type="button" className="sd-btn primary" disabled={mutating}
              onClick={() => navigate(selected.path)}>打开文件夹</button>
            : <><button type="button" className="sd-btn primary" disabled={busy}
              onClick={() => void open(selected)}>预览</button>
              <button type="button" className="sd-btn" disabled={busy}
                onClick={() => void run(() => bridge.openFile(scope, selected.path))}>下载</button></>}
          {scope === 'private' && bridge.deleteEntry &&
            <button type="button" className="sd-btn" disabled={busy}
              onClick={() => edit({ kind: 'delete', entry: selected })}>删除</button>}
        </div>
      </div>
      <div className="sd-detail-body">
        <div className="sd-detail-section">
          <h4>基本信息</h4>
          <dl className="sd-meta-list">
            <div className="sd-meta-row"><dt>类型</dt><dd>
              <span className={`sd-tag-inline tone-${type.tone}`}>{type.label}</span>
            </dd></div>
            <div className="sd-meta-row"><dt>大小</dt><dd>{isFolder ? '—' : formatSize(selected.size)}</dd></div>
            <div className="sd-meta-row"><dt>修改时间</dt><dd>{formatModified(selected.modifiedAt)}</dd></div>
            <div className="sd-meta-row"><dt>所在位置</dt><dd>{folder || '根目录'} / {labels[scope]}</dd></div>
          </dl>
        </div>
        {isFolder ? <div className="sd-detail-section">
          <h4>目录内容</h4>
          <p className="sd-detail-note">该文件夹包含 {listings[cacheKey(scope, selected.path)]?.entries.length ?? 0} 项。点击「打开文件夹」浏览。</p>
        </div> : <div className="sd-detail-section">
          <h4>文件预览</h4>
          <div className="sd-preview-box">
            <div className="sd-preview-head"><span>内容预览</span><span className="sd-dots"><i /><i /><i /></span></div>
            <div className="sd-preview-canvas">
              <pre>{`${selected.name}\n\n类型：${type.label}\n大小：${formatSize(selected.size)}\n修改时间：${formatModified(selected.modifiedAt)}\n\n点击「预览」读取真实文件内容。`}</pre>
            </div>
          </div>
        </div>}
      </div>
    </>
  }

  return <main className="sd-documents somnus-ui" data-dark={dark ? 'true' : undefined}
    data-detail-open={detailOpen ? 'true' : undefined} data-nav-open={navOpen ? 'true' : undefined}>
    <div className="sd-nav-backdrop" aria-hidden="true" onClick={() => setNavOpen(false)} />
    <div className="sd-detail-backdrop" aria-hidden="true" onClick={() => setDetailOpen(false)} />

    <div className="sd-panel">
      {/* 左栏：个人/共享切换 + 目录树（无收藏/最近） */}
      <aside ref={railElement} id={railId} className="sd-rail" aria-label="文档空间与目录" inert={drawers.rail&&!navOpen} aria-hidden={drawers.rail&&!navOpen||undefined}>
        <div className="sd-rail-scroll">
          <div className="sd-rail-label">文档空间</div>
          {(['private', 'shared'] as const).map(value => <button type="button" key={value}
            className={`sd-rail-item${scope === value ? ' active' : ''}`}
            aria-current={scope === value ? 'true' : undefined} onClick={() => switchScope(value)}>
            {value === 'private'
              ? <svg className="sd-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M7 4.5h8l3 3V19a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 19V6a1.5 1.5 0 0 1 1.5-1.5H7z" /><path d="M15 4.5V8h3" /></svg>
              : <svg className="sd-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="9" cy="8" r="3" /><path d="M3.5 19c0-3 2.5-4.8 5.5-4.8s5.5 1.8 5.5 4.8" /><path d="M17 5.4a3 3 0 0 1 0 5.6M18.5 14.6c1.7.5 2.8 1.9 2.8 4.4" /></svg>}
            <span>{labels[value]}</span>
            {value === 'shared' ? <span className="sd-ro">只读</span>
              : rootCount === undefined ? null : <span className="sd-count">{rootCount}</span>}
          </button>)}

          <div className="sd-rail-sep" />
          <div className="sd-rail-label">目录树</div>
          <nav className="sd-tree" aria-label="文件夹层级">
            <button type="button" className={`sd-tree-node${folder === '' ? ' active' : ''}`}
              aria-current={folder === '' ? 'true' : undefined} disabled={mutating} onClick={() => navigate('')}>
              <FolderIcon open />
              <svg className="sd-folder-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M3.5 6.5h6l1.8 2.2h9.2v9.8h-17z" /></svg>
              <span className="sd-label">全部文件</span>
              {rootCount !== undefined && <span className="sd-count">{rootCount}</span>}
            </button>
            {folders.map(item => {
              const isOpen = openFolders[item.entry.path] ?? false
              return <Fragment key={item.entry.path}>
                <div className="sd-tree-node-wrap" data-depth={item.depth}>
                  <button type="button"
                    className={`sd-tree-node${isOpen ? ' open' : ''}${folder === item.entry.path ? ' active' : ''}`}
                    aria-expanded={isOpen} aria-current={folder === item.entry.path ? 'true' : undefined} disabled={mutating}
                    onClick={() => { setOpenFolders(prev => ({ ...prev, [item.entry.path]: !isOpen })); navigate(item.entry.path) }}>
                    <span className="sd-twisty-btn" aria-hidden="true"
                      onClick={event => { event.stopPropagation(); setOpenFolders(prev => ({ ...prev, [item.entry.path]: !isOpen })) }}>
                      <FolderIcon open={isOpen} />
                    </span>
                    <svg className="sd-folder-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M3.5 6.5h6l1.8 2.2h9.2v9.8h-17z" /></svg>
                    <span className="sd-label">{item.entry.name}</span>
                    <span className="sd-count">{item.children}</span>
                  </button>
                </div>
              </Fragment>
            })}
          </nav>
          <p className="sd-rail-foot">本机个人文档与团队共享资料 · 供会话与工具引用<br />共享目录需在配置中心授权后可见。</p>
        </div>
      </aside>

      <div className="sd-main">
        <div className="sd-workspace">
          {/* 中栏：搜索 + 视图/排序/导入/新建 + 文件列表 */}
          <section className="sd-list" aria-label="文件列表" aria-busy={busy}>
            <div className="sd-panel-head">
              <button type="button" ref={navToggle} className="sd-icon-btn sd-nav-toggle" aria-label="展开或收起左栏" aria-expanded={navOpen} aria-controls={railId}
                onClick={() => setNavOpen(value => !value)}>
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
              </button>
              <div className="sd-heading">
                <h1>{scope === 'private' ? '个人文档' : '共享文档'}</h1>
                <p className="sd-sub">
                  <span>{folder || '全部文件'}</span><span className="sd-dot" aria-hidden="true" />
                  <span>{scope === 'private' ? '本机个人文档 · 可导入、新建与删除' : '团队共享资料 · 只读，不能导入或新建'}</span>
                </p>
              </div>
              <div className="sd-toolbar">
                <label className="sd-search">
                  <svg className="sd-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4 4" strokeLinecap="round" /></svg>
                  <input type="search" value={search} onChange={event => setSearch(event.target.value)}
                    placeholder="搜索文档名…" aria-label="搜索文档名" />
                </label>
                {scope === 'private' && <>
                  <button type="button" className="sd-btn" disabled={busy || !current}
                    onClick={() => void run(() => bridge.importFiles(folder))}>
                    <svg className="sd-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 16V5M8 9l4-4 4 4" /><path d="M5 15v3.5h14V15" /></svg>
                    导入文件
                  </button>
                  {bridge.createFile && <button type="button" className="sd-btn primary" disabled={busy || !current}
                    onClick={() => edit({ kind: 'file' })}>
                    <svg className="sd-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
                    新建文件
                  </button>}
                  {bridge.createFile && <button type="button" className="sd-btn" disabled={busy || !current}
                    onClick={() => edit({ kind: 'folder' })}>新建文件夹</button>}
                </>}
                <button type="button" className="sd-btn" disabled={busy} onClick={() => setRevision(value => value + 1)}>刷新</button>
              </div>
            </div>

            {error && <p className="sd-error" role="alert">
              {error} <button type="button" onClick={() => setRevision(value => value + 1)}>重试</button>
            </p>}

            <div className="sd-listing">
              <div className="sd-listing-head">
                <h2>文件列表</h2>
                <div className="sd-listing-tools">
                  <span className="sd-cap">{filtered.length} 项</span>
                  <div className="sd-segments" role="group" aria-label="视图切换">
                    {(['list', 'grid'] as const).map(mode => <button type="button" key={mode}
                      aria-pressed={view === mode} onClick={() => setView(mode)}>
                      {mode === 'list'
                        ? <svg className="sd-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><path d="M3.5 9.5h17M9 9.5v10" /></svg>
                        : <svg className="sd-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3.5" y="3.5" width="7" height="7" rx="1.3" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.3" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.3" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.3" /></svg>}
                      {mode === 'list' ? '列表' : '网格'}
                    </button>)}
                  </div>
                  <select className="sd-sort" aria-label="排序方式" value={sort}
                    onChange={event => setSort(event.target.value as SortMode)}>
                    <option value="name">按名称</option>
                    <option value="modified">按修改时间</option>
                    <option value="size">按大小</option>
                  </select>
                </div>
              </div>

              {emptyState ?? (view === 'list'
                ? <div className="sd-table-wrap">
                  <table className="sd-table">
                    <thead><tr>
                      <th scope="col">名称</th><th scope="col">类型</th><th scope="col">修改时间</th>
                      <th scope="col">大小</th><th scope="col">操作</th>
                    </tr></thead>
                    <tbody>{filtered.map(entry => {
                      const type = typeOf(entry)
                      return <tr key={entry.path} tabIndex={0}
                        className={selected?.path === entry.path ? 'selected' : undefined}
                        onClick={() => selectEntry(entry)}
                        onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); selectEntry(entry) } }}
                        onDoubleClick={() => activate(entry)}>
                        <td>
                          <div className="sd-name-cell">
                            <TypeBadge type={type} />
                            <span>
                              <span className="sd-name-text">{entry.name}</span>
                              <span className="sd-name-sub">{folder || labels[scope]}</span>
                            </span>
                          </div>
                        </td>
                        <td><span className={`sd-tag-inline tone-${type.tone}`}>{type.label}</span></td>
                        <td className="sd-meta">{shortModified(entry.modifiedAt)}</td>
                        <td className="sd-meta">{entry.kind === 'folder' ? '—' : formatSize(entry.size)}</td>
                        <td className="sd-row-actions-cell">
                          <button type="button" className="sd-btn" disabled={mutating}
                            aria-label={(entry.kind==='folder'?'打开文件夹：':'查看详情：')+entry.name} onClick={event => { event.stopPropagation(); activate(entry) }}>
                            {entry.kind === 'folder' ? '打开' : '详情'}
                          </button>
                        </td>
                      </tr>
                    })}</tbody>
                  </table>
                </div>
                : <div className="sd-grid-view">{filtered.map(entry => {
                  const type = typeOf(entry)
                  return <article key={entry.path} tabIndex={0}
                    className={`sd-tile${selected?.path === entry.path ? ' selected' : ''}`}
                    onClick={() => selectEntry(entry)}
                    onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); selectEntry(entry) } }}
                    onDoubleClick={() => activate(entry)}>
                    <FileIcon entry={entry} />
                    <div className="sd-tile-name">{entry.name}</div>
                    <div className="sd-tile-meta">
                      <span className={`sd-tag-inline tone-${type.tone}`}>{type.label}</span>
                      {entry.kind === 'folder' ? '' : ` · ${formatSize(entry.size)}`}
                    </div>
                  </article>
                })}</div>)}

              {scope === 'private'
                ? <div className="sd-drop" data-dragging={dragging}
                  onDragEnter={event => { event.preventDefault(); if (!busy) setDragging(true) }}
                  onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true) }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={event => void dropFiles(event)}>
                  <svg className="sd-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 16V5M8 9l4-4 4 4" /><path d="M5 15v3.5h14V15" /></svg>
                  <div><b>把文件拖到这里即可导入</b><span>导入后保存到当前文件夹，原始文件内容不被改写</span></div>
                  <button type="button" className="sd-btn" disabled={busy}
                    onClick={() => void run(() => bridge.importFiles(folder))}>选择文件</button>
                </div>
                : <p className="sd-shared-note">共享文档为只读，无法导入、新建或删除文件。</p>}
            </div>
          </section>

          {/* 右栏：选中文件详情 + 预览 */}
          <aside className="sd-detail" aria-label="文件详情与预览" inert={drawers.detail&&!detailOpen} aria-hidden={drawers.detail&&!detailOpen||undefined}>
            {detailPanel()}
          </aside>
        </div>
      </div>
    </div>

    {dialog && <DocumentModal title={title} busy={mutating} onClose={() => setDialog(undefined)}>
      <form onSubmit={event => { event.preventDefault(); void confirm() }}>
        {dialogError && <p className="sd-error" role="alert">{dialogError}</p>}
        {dialog.kind === 'delete'
          ? <p>删除“{dialog.entry.name}”？{dialog.entry.kind === 'folder' ? '文件夹及其内容将被删除。' : '删除后无法恢复。'}</p>
          : <label><span>{dialog.kind === 'folder' ? '文件夹名称' : '文件名'}</span>
            <input autoFocus required value={name} disabled={mutating}
              placeholder={dialog.kind === 'file' ? '例如 notes.md' : '例如：项目资料'}
              onChange={event => setName(event.target.value)} /></label>}
        {dialog.kind === 'file' && <>
          <p className="sd-hint">支持 TXT、Markdown、CSV 和 TSV。</p>
          <label><span>文件内容（可选）</span>
            <textarea rows={7} value={content} disabled={mutating} onChange={event => setContent(event.target.value)} /></label>
        </>}
        <footer>
          <button type="button" className="sd-btn" disabled={mutating} onClick={() => setDialog(undefined)}>取消</button>
          <button type="submit" className="sd-btn primary" disabled={mutating || (dialog.kind !== 'delete' && !name.trim())}>
            {mutating ? '正在处理…' : dialog.kind === 'delete' ? '确认删除' : '创建'}
          </button>
        </footer>
      </form>
    </DocumentModal>}
    {preview && <DocumentPreview scope={preview.scope} entry={preview.entry} bridge={bridge} onClose={() => setPreview(undefined)}
      onDownload={() => void run(() => bridge.openFile(preview.scope, preview.entry.path))} />}
  </main>
}

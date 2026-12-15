/**
 * CSV 解析 + Detector 同款一阶 RC 低通滤波。
 *
 * 滤波公式与 Detector 一致（breath_cycle_compare.py）：
 *   alpha = 1 - exp(-dt / tau),  tau = 1 / (2π·cutoff)
 *   filtered[i] = filtered[i-1] + alpha·(raw[i] - filtered[i-1])
 * 同一源秒内多行按该秒行数均匀展开（Detector 的时基约定）。
 *
 * 纯函数，不依赖 React/DOM，便于用 node 直接测。
 */

export type Track = {
  name: string
  raw: Float32Array
  filtered: Float32Array
  color: string
  /** 后端算出来的派生通道（差压/补偿），不是 CSV 原始列。 */
  derived?: boolean
}

export type Dataset = {
  name: string
  start: string
  duration: number
  times: Float32Array
  /** 显示断点：缺少源时间批次，或逐点时间戳出现长间隔。 */
  breakIndices: number[]
  minutePrecision: boolean
  tracks: Track[]
  /** 通道分组：同组叠加到一张图共用纵轴（沿用内置波形页布局）。 */
  groups: string[][]
  cutoff: number
}

export const COLORS = [
  '#2f7d6b', '#c9761f', '#8b8f96', '#b8860b', '#7a4fb5',
  '#1f5fa8', '#c0392b', '#0e7490', '#a16207', '#4d7c0f',
]

/**
 * 通道分组：沿用内置波形页的默认布局（viewer.js 第 99 行）：
 *   [气压1, 气压2, 差压, 控制压力, 治疗压]  ← 同一张图里叠加，便于比较压力平台
 *   [流量]                                  ← 单独一张
 *   [漏气量]                                ← 单独一张
 * 同组内共用一个纵轴，不同组各自缩放，和原版观感一致。
 */
export const DEFAULT_GROUPS: readonly string[][] = [
  // 与内置波形页一致：压力组里放的是「差压 / 补偿」通道（量级 100~1500），
  // 不是原始气压（约 100000），这样同一纵轴才看得出平台和呼吸波动。
  ['气压1−气压3（补偿）', '气压2−气压3（补偿）', '气压1−气压2（差压）', '控制压力', '治疗压'],
  ['流量'],
  ['漏气量'],
]

/** Move an existing F3 panel above leak; never invent or recalculate a channel. */
export function orderDisplayGroups(groups: readonly string[][]): string[][] {
  const f3 = groups.filter(group => group.some(name => /\bF\s*3\b/i.test(name)))
  if (!f3.length) return [...groups]
  const others = groups.filter(group => !f3.includes(group))
  const leak = others.findIndex(group => group.some(name => /漏气量/.test(name)))
  if (leak < 0) return [...groups]
  return [...others.slice(0, leak), ...f3, ...others.slice(leak)]
}

/** 备选压力通道（原版没列但设备 CSV 常见）。 */
const EXTRA_PRESSURE = [/^压力$/, /^吸气压$/, /^呼气压$/]
const EXTRA_FLOW = [/流速/, /气流/]

/** 看图时不关心的列（开关量/环境量/算法调试量）。 */
const IGNORED = /^(时间|模式|运行状态|光亮|环境|电流|湿度|温度\d|加热板温度|风机档位|公司|多特征|动态|优化|患者流量)/

export function resolveGroups(header: string[], derivedNames: string[] = []): string[][] {
  // 派生通道（差压/补偿）不在 CSV 表头里，单独并入可选集合。
  const available = new Set([
    ...header.map(name => name.replace(/^\uFEFF/, '').trim()),
    ...derivedNames,
  ])
  const used = new Set<string>()
  const groups: string[][] = []

  for (const group of DEFAULT_GROUPS) {
    const kept = group.filter(name => available.has(name) && !used.has(name))
    if (kept.length) {
      kept.forEach(name => used.add(name))
      groups.push(kept)
    }
  }

  // 第一组补压力类，第二组补其他气流类
  const pressureExtras = [...available].filter(name =>
    !used.has(name) && !IGNORED.test(name) && EXTRA_PRESSURE.some(pattern => pattern.test(name)))
  if (pressureExtras.length && groups.length) {
    pressureExtras.forEach(name => used.add(name))
    groups[0] = [...groups[0], ...pressureExtras]
  }
  const flowExtras = [...available].filter(name =>
    !used.has(name) && !IGNORED.test(name) && EXTRA_FLOW.some(pattern => pattern.test(name)))
  if (flowExtras.length) {
    flowExtras.forEach(name => used.add(name))
    groups.push(flowExtras)
  }

  // 剩下的数值列各成一组（最多再加 3 组）。
  // 但原始气压 1/2/3 已通过差压通道参与显示，不再单独成组，避免和原版不一致。
  const rest = [...available].filter(name =>
    !used.has(name) && !IGNORED.test(name) && !/^气压[123]$/.test(name))
  for (const name of rest.slice(0, 3)) {
    used.add(name)
    groups.push([name])
  }
  return orderDisplayGroups(groups.filter(group => group.length))
}

/** 绘图用的通道顺序（按分组展开）。 */
export function orderedChannels(groups: string[][]): string[] {
  return groups.flat()
}

export function decodeText(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    return new TextDecoder('gbk').decode(buffer)
  }
}

export function splitLine(line: string): string[] {
  if (!line.includes('"')) return line.split(',')
  const out: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"') { if (line[i + 1] === '"') { field += '"'; i += 1 } else quoted = false } else field += ch
      continue
    }
    if (ch === '"') { quoted = true; continue }
    if (ch === ',') { out.push(field); field = ''; continue }
    field += ch
  }
  out.push(field)
  return out
}

/** `YYYY-MM-DD HH:MM:SS` → 秒（只用于做差）。 */
export function parseStamp(text: string): number {
  const m = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/.exec(text.trim())
  if (!m) return NaN
  const year = Number(m[1]), month = Number(m[3]), day = Number(m[4])
  const hour = Number(m[5]), minute = Number(m[6]), second = Number(m[7] ?? 0)
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return NaN
  const base = Date.UTC(year, month - 1, day, hour, minute, second)
  if (new Date(base).getUTCDate() !== day) return NaN
  return base / 1000 + (m[8] ? Number('0.' + m[8]) : 0)
}

function median(values: number[]): number {
  values.sort((a, b) => a - b)
  const middle = Math.floor(values.length / 2)
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2
}

/** 与 Detector V31 preprocessing.time_axis 共用源时间分组及批次跨度规则。 */
function sampleTimes(stamps: Float64Array, rows: number) {
  const starts = [0]
  for (let i = 1; i < rows; i++) if (stamps[i] !== stamps[i - 1]) starts.push(i)
  const repeated = starts.length < rows
  let span = 1, gapLimit = 1
  if (repeated) {
    const intervals: number[] = [], counts: number[] = []
    for (let i = 0; i < starts.length; i++) {
      const first = starts[i], next = starts[i + 1] ?? rows
      const offset = stamps[first] - stamps[0]
      if (Math.abs(offset - Math.round(offset)) > 1e-7)
        throw new Error('存在重复的非整秒时间戳，无法估算采样时刻。请核对原始时间列。')
      counts.push(next - first)
      if (next < rows) intervals.push(stamps[next] - stamps[first])
    }
    const typical = intervals.length ? median(intervals) : 1
    if (typical > 1 && median(counts) >= 20) {
      // Python round 在 n + 0.5 时取最近的偶数。
      const whole = Math.floor(typical)
      span = typical - whole === 0.5 ? whole + whole % 2 : Math.round(typical)
      gapLimit = typical
    }
  }
  const times = new Float32Array(rows)
  const breakIndices: number[] = []
  for (let i = 0; i < starts.length; i++) {
    const first = starts[i], end = starts[i + 1] ?? rows
    if (repeated && i > 0 && stamps[first] - stamps[starts[i - 1]] > gapLimit + 1e-6)
      breakIndices.push(first)
    const offset = stamps[first] - stamps[0]
    for (let k = first; k < end; k++) times[k] = offset + (k - first) / (end - first) * span
  }
  // 批内时刻是估算值。批内行数少只会增大均摊间隔，不能据此认定源记录中断。
  if (repeated) return { times, breakIndices }

  // 逐点时间戳可直接比较实际采样间隔，不经过 Float32 显示坐标取整。
  const sorted = new Float64Array(rows - 1)
  for (let i = 1; i < rows; i++) sorted[i - 1] = stamps[i] - stamps[i - 1]
  sorted.sort()
  const mid = Math.floor(sorted.length / 2)
  const gap = 3 * (sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2)
  for (let i = 1; i < rows; i++) if (stamps[i] - stamps[i - 1] > gap) breakIndices.push(i)
  return { times, breakIndices }
}

/** 一阶 RC 低通（单程），返回新数组。 */
export function lowPass(values: Float32Array, times: Float32Array, cutoff: number, breaks: readonly number[] = []): Float32Array {
  const out = new Float32Array(values.length)
  const tau = 1 / (2 * Math.PI * Math.max(0.05, cutoff))
  let previous = NaN
  let nextBreak = 0
  for (let i = 0; i < values.length; i += 1) {
    if (breaks[nextBreak] === i) { previous = NaN; nextBreak++ }
    const value = values[i]
    if (!Number.isFinite(value)) { out[i] = NaN; previous = NaN; continue }
    if (!Number.isFinite(previous)) { out[i] = value; previous = value; continue }
    const dt = i > 0 ? Math.max(0, times[i] - times[i - 1]) : 1
    const alpha = 1 - Math.exp(-dt / tau)
    previous = previous + alpha * (value - previous)
    out[i] = previous
  }
  return out
}

export function pickChannels(header: string[]): { index: number; name: string }[] {
  // 保留旧接口，内部改为「分组展开后的通道」，供只关心列表的调用方使用。
  const columns = header.map((name, index) => ({ name: name.trim(), index })).slice(1)
  const usable = columns.filter(column => column.name && !IGNORED.test(column.name))
  const picked: { index: number; name: string }[] = []
  for (const name of orderedChannels(resolveGroups(header))) {
    const found = usable.find(column => column.name === name)
    if (found) picked.push(found)
  }
  for (const column of usable) {
    if (picked.length >= 10) break
    if (!picked.includes(column)) picked.push(column)
  }
  return picked
}

export type ParseResult = { dataset: Dataset; rows: number; milliseconds: number }

export function parseDataset(text: string, name: string, cutoff = 1): ParseResult {
  const started = Date.now()
  const lines = text.split('\n')
  if (lines.length < 3) throw new Error('CSV 至少需要两行数据')
  const headerIndex = lines.findIndex(line => line.trim() && !line.trimStart().startsWith('#'))
  const firstLines = lines.slice(0, headerIndex + 1).join('\n')
  if (/(血氧|SpO2)/i.test(firstLines) && /(脉率|脉搏|pulse|bpm)/i.test(firstLines) && !/(流量|气压|airflow)/i.test(firstLines))
    throw new Error('这是血氧和脉率 CSV。Detector 气流事件检测需要设备导出的流量或压力波形 CSV。')
  if (headerIndex === -1) throw new Error('没有找到设备 CSV 的表头。')
  const header = splitLine(lines[headerIndex]).map(value => value.replace(/^\uFEFF/, '').trim())
  const DERIVED_NAMES = ['气压1−气压3（补偿）', '气压2−气压3（补偿）', '气压1−气压2（差压）']
  const groups = resolveGroups(header, DERIVED_NAMES)

  /* 需要读取的 CSV 列 = 分组里的真实列 ∪ 派生通道的原料列（气压1/2/3）。
   * 派生通道本身不在 CSV 里，稍后由原料算出来。 */
  const needed = new Set<string>()
  for (const group of groups) {
    for (const item of group) {
      if (header.includes(item)) needed.add(item)
    }
  }
  for (const base of ['气压1', '气压2', '气压3']) {
    if (header.includes(base)) needed.add(base)
  }
  const columns = [...needed].map(name => ({ name, index: header.indexOf(name) }))
  if (!columns.length) throw new Error('没有找到可绘制的数值通道')

  const capacity = lines.length
  const stampAt = new Float64Array(capacity)
  const values = columns.map(() => new Float32Array(capacity))
  let n = 0
  let startText = ''
  let previousText = '', previousStamp = NaN, minutePrecision = false
  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line || !line.trim()) continue
    const cells = splitLine(line)
    const raw = (cells[0] ?? '').trim()
    const stamp = raw === previousText ? previousStamp : parseStamp(raw)
    if (!Number.isFinite(stamp)) throw new Error('CSV 第 ' + (i + 1) + ' 行时间无效，请核对年月日和时分秒。')
    if (stamp < previousStamp) throw new Error('CSV 第 ' + (i + 1) + ' 行时间倒序，请核对原记录。')
    if (!startText) startText = new Date(Math.round(stamp * 1000)).toISOString().slice(0, -1).replace('T', ' ')
    if (raw !== previousText && /[ T]\d{1,2}:\d{2}$/.test(raw)) minutePrecision = true
    previousText = raw
    previousStamp = stamp
    stampAt[n] = stamp
    for (let c = 0; c < columns.length; c += 1) {
      const cell = cells[columns[c].index]?.trim()
      const value = cell ? Number(cell) : NaN
      values[c][n] = Number.isFinite(value) ? value : NaN
    }
    n += 1
  }
  if (n < 2) throw new Error('没有解析到有效数据行')

  const { times, breakIndices } = sampleTimes(stampAt, n)

  /* 派生通道：
   *   气压1−气压3（补偿）、气压2−气压3（补偿）、气压1−气压2（差压）
   * 原版压力组里显示的就是这几个差压值（量级 100~1500），
   * 而不是原始气压（量级约 100000），否则同轴会压成一条直线。 */
  const columnIndex = new Map(columns.map((column, index) => [column.name, index]))
  const derivedDefs: { name: string; left: string; right: string }[] = [
    { name: '气压1−气压3（补偿）', left: '气压1', right: '气压3' },
    { name: '气压2−气压3（补偿）', left: '气压2', right: '气压3' },
    { name: '气压1−气压2（差压）', left: '气压1', right: '气压2' },
  ]
  const derived: { name: string; values: Float32Array }[] = []
  for (const def of derivedDefs) {
    const a = columnIndex.get(def.left)
    const b = columnIndex.get(def.right)
    if (a === undefined || b === undefined) continue
    const out = new Float32Array(n)
    for (let i = 0; i < n; i += 1) {
      const va = values[a][i]
      const vb = values[b][i]
      out[i] = Number.isFinite(va) && Number.isFinite(vb) ? va - vb : NaN
    }
    derived.push({ name: def.name, values: out })
  }

  const tracks: Track[] = columns.map((column, index) => {
    const raw = values[index].subarray(0, n)
    return {
      name: column.name,
      raw,
      filtered: lowPass(raw, times, cutoff, breakIndices),
      color: COLORS[index % COLORS.length],
    }
  })

  const derivedTracks: Track[] = derived.map((item, index) => ({
    name: item.name,
    raw: item.values,
    filtered: lowPass(item.values, times, cutoff, breakIndices),
    color: COLORS[(columns.length + index) % COLORS.length],
    derived: true,
  }))
  const allTracks = [...tracks, ...derivedTracks]

  return {
    dataset: {
      name, start: startText, minutePrecision, duration: times[n - 1], times, breakIndices, tracks: allTracks, cutoff,
      groups: groups.map(group => group.filter(name => allTracks.some(track => track.name === name))).filter(group => group.length),
    },
    rows: n,
    milliseconds: Date.now() - started,
  }
}

/** 把起始时间 + 偏移秒数格式化成时钟。 */
export function makeClock(start: string | undefined, milliseconds = false) {
  const base = start ? Math.round(parseStamp(start) * 1000) : NaN
  return (seconds: number): string => {
    if (!Number.isFinite(base)) {
      const total = Math.max(0, Math.floor(seconds))
      return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
    }
    const at = new Date(base + (milliseconds ? Math.round(seconds * 1000) : Math.floor(seconds * 1000)))
    const clock = [at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds()].map(value => String(value).padStart(2, '0')).join(':')
    return milliseconds ? clock + '.' + String(at.getUTCMilliseconds()).padStart(3, '0') : clock
  }
}

/** 第一个 ≥ value 的下标。 */
export function lowerBound(times: ArrayLike<number>, value: number): number {
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (times[mid] < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

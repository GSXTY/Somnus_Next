const MIN_BLOCK = 16
const cache = new WeakMap<Float32Array, {
  breaks: readonly number[]
  gaps: Set<number>
  levels: Map<number, Map<number, readonly number[]>>
}>()

function blockSize(samples: number, pixels: number) {
  const density = samples / Math.max(1, pixels)
  let block = MIN_BLOCK
  if (density < block) return 0
  while (block * 4 <= density && block < 256) block *= 4
  return block
}

/** Ordinary zoom uses direct sample iteration, with no per-frame index array. */
export function denseEnvelopeIndices(values: Float32Array, lo: number, hi: number, pixels: number, breaks: readonly number[]) {
  const block = blockSize(hi - lo, pixels)
  if (!block) return undefined
  let indexed = cache.get(values)
  if (!indexed || indexed.breaks !== breaks) {
    indexed = { breaks, gaps: new Set(breaks), levels: new Map() }
    cache.set(values, indexed)
  }
  let blocks = indexed.levels.get(block)
  if (!blocks) { blocks = new Map(); indexed.levels.set(block, blocks) }
  const output: number[] = []
  for (let start = lo; start < hi;) {
    const end = Math.min(hi, (Math.floor(start / block) + 1) * block)
    if (start % block === 0 && end - start === block) {
      let summary = blocks.get(start)
      if (!summary) {
        let min = start, max = start, interrupted = false
        for (let i = start; i < end; i++) {
          if (!Number.isFinite(values[i]) || (i > start && indexed.gaps.has(i))) interrupted = true
          if (values[i] < values[min]) min = i
          if (values[i] > values[max]) max = i
        }
        summary = interrupted ? [] : [...new Set([start, min, max, end - 1])].sort((a, b) => a - b)
        blocks.set(start, summary)
      }
      if (summary.length) output.push(...summary)
      else for (let i = start; i < end; i++) output.push(i)
    } else for (let i = start; i < end; i++) output.push(i)
    start = end
  }
  return output
}

/** Test/consumer adapter retaining the complete-index API. */
export function envelopeIndices(values: Float32Array, lo: number, hi: number, pixels: number, breaks: readonly number[]) {
  return denseEnvelopeIndices(values, lo, hi, pixels, breaks) ?? Array.from({ length: hi - lo }, (_, i) => lo + i)
}

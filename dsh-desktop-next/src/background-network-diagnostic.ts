/** Bounded diagnostic for owned background networking; never includes URLs or payloads. */
export function backgroundNetworkFailure(component: 'cloud-experiments' | 'updates', error: unknown): string {
  const labels: string[] = []
  const seen = new Set<object>()
  let current = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    if (seen.has(current)) break
    seen.add(current)
    const record = current as { name?: unknown; code?: unknown; cause?: unknown }
    // Only known-shaped identifiers are safe. Error messages may contain credential-bearing URLs.
    for (const value of [record.name, record.code]) {
      if (typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value) && !labels.includes(value)) labels.push(value)
    }
    current = record.cause
  }
  return `${component}: background request failed (${labels.join(', ') || 'unknown'})`
}

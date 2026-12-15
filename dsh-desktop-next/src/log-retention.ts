/**
 * Keep the log directory bounded.
 *
 * Every launch appends to the same files, and a desktop application is left running for
 * weeks, so without this the logs grow without limit. Two rules are enough: a log that
 * passes its size limit is moved aside once (one previous generation is kept), and
 * dated reports older than the retention window are removed.
 */
import { readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** A log larger than this is rotated on the next launch. */
const MAX_LOG_BYTES = 5 * 1024 * 1024
/** Dated reports and event streams older than this many days are deleted. */
const KEEP_DAYS = 14
/** Files this old are considered stale when their name carries a date. */
const MS_PER_DAY = 24 * 60 * 60 * 1000

/** Files whose content is the current log; `.1` is the previous generation. */
const ROTATED = /\.log$/u
/** Files that accumulate one per run and are only useful recently. */
const DATED = /^(?:dsh-desktop-next-failure-.*\.log|desktop-next-\d{4}-\d{2}-\d{2}\.\d+\.jsonl)$/u

/**
 * Rotate and prune a log directory.
 *
 * Never throws: log housekeeping must not be able to stop the application from starting.
 * @param home - DSH home; its `logs` directory is the target.
 * @param now - current time, injectable for tests.
 * @returns what was rotated and removed, for the start-up log line.
 */
export function applyLogRetention(home: string, now = Date.now()): { rotated: string[], removed: string[] } {
  const rotated: string[] = []
  const removed: string[] = []
  const directory = join(home, 'logs')
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return { rotated, removed }
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const path = join(directory, entry.name)
    try {
      if (ROTATED.test(entry.name) && !entry.name.endsWith('.1')) {
        if (statSync(path).size <= MAX_LOG_BYTES) continue
        // One previous generation is enough to explain a failure; older ones are dropped.
        rmSync(`${path}.1`, { force: true })
        renameSync(path, `${path}.1`)
        rotated.push(entry.name)
        continue
      }
      if (!DATED.test(entry.name)) continue
      const info = statSync(path)
      if (now - info.mtimeMs <= KEEP_DAYS * MS_PER_DAY) continue
      rmSync(path, { force: true })
      removed.push(entry.name)
    } catch {
      // A file another process is holding open is skipped rather than retried.
    }
  }
  return { rotated, removed }
}

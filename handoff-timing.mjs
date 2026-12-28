import { posix, win32 } from 'node:path'

const metrics = ['queueWaitMs', 'recoveryReads', 'recoveryReadMs', 'firstActionMs']
const valid = value => Number.isSafeInteger(value) && value >= 0

function pathKey(path) {
  if (typeof path !== 'string' || !path.trim()) return null
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(path)) return win32.normalize(path).toLowerCase()
  return posix.normalize(path.replaceAll('\\', '/'))
}

// Only direct requests for a known artifact count, never a basename or text match.
function isRecovery(call, result, paths) {
  if (call?.name !== 'read' && call?.name !== 'grep') return false
  if (!paths.length) return null
  let args
  try { args = JSON.parse(call.arguments) } catch { return null }
  if (call.name === 'grep' && args && args.path === undefined) return false
  const path = pathKey(call.name === 'read' ? result?.data.meta?.path ?? args?.file_path : args?.path)
  return path === null ? null : paths.includes(path)
}

/**
 * Offline DSH 0.4.0-rc.1 snapshot of one fresh target. Keep consecutive seq,
 * type, time (epoch ms) and structural data from turn/start through turn/end.
 * Redact paths consistently, preserving read.file_path / grep.path in JSON arguments.
 * firstActionId is the human-reviewed numeric seq of a substantive assistant reply
 * or successful tool/call, never an inferred acknowledgment or routine inspection.
 */
export function analyzeHandoff({ startedAt, queuedAt, events, handoffPath, transcriptPath, firstActionId }) {
  const out = Object.fromEntries(metrics.map(key => [key, null]))
  if (!Array.isArray(events)) return out
  const start = events.findIndex(e => e?.type === 'turn/start')
  const open = events[start]
  if (open?.data?.turn !== 1 || !valid(open.seq) || !valid(open.time)) return out

  const turn = []
  const results = new Map()
  for (let i = start + 1; i < events.length; i++) {
    const e = events[i]
    if (e?.seq !== events[i - 1].seq + 1 || !valid(e.time) || e.time < events[i - 1].time ||
        !e.type || e.type === 'turn/start' || (e.data?.turn !== undefined && e.data.turn !== 1)) break
    turn.push(e)
    if (e.type === 'turn/end') break
    if (e.type === 'tool/result') {
      const id = e.data?.message?.toolCallId
      if (id) results.set(id, results.has(id) ? null : e)
    }
  }

  // turn/start precedes the claim. queuedAt is sampled before prompt(), not at its receipt.
  const claim = turn.find(({ type, data }) => type === 'agent/inbox/spliced' && data?.target === 'next-turn' &&
    data.start === 0 && data.removedCount === 1 && data.inserted?.length === 0 && data.outcome === undefined)
  if (claim && valid(queuedAt) && queuedAt <= open.time) out.queueWaitMs = claim.time - queuedAt

  const paths = [handoffPath, transcriptPath].map(pathKey).filter(Boolean)
  const reads = []
  let unknown = false
  let action
  for (const e of turn) {
    const marked = e.seq === firstActionId
    if (e.type === 'tool/call') {
      const result = results.get(e.data?.callId)
      const paired = result && result.seq > e.seq && result.data.step === e.data.step
      const recovery = isRecovery(e.data, paired ? result : null, paths)
      if (recovery === null || !e.data?.name) unknown = true
      else if (recovery) reads.push([e.time, paired ? result.time : null])
      else if (marked && paired && !result.data.message.isError && !result.data.error) action = e
    } else if (marked && e.type === 'assistant/message' && e.data && !e.data.interrupted) {
      action = e
    }
    if (action) break
  }
  if (action && valid(startedAt) && startedAt <= open.time &&
      (!valid(queuedAt) || (startedAt <= queuedAt && queuedAt <= open.time))) {
    out.firstActionMs = action.time - startedAt
  }

  // Without a boundary, an empty prefix is not evidence of zero recovery.
  if (unknown || (!action && turn.at(-1)?.type !== 'turn/end')) return out
  out.recoveryReads = reads.length
  let elapsed = 0
  let until = 0
  for (const [from, to] of reads) {
    if (to === null) return out
    // Union of call-to-result intervals within the pre-action window, including failed attempts.
    const end = Math.min(to, action?.time ?? to)
    elapsed += Math.max(0, end - Math.max(from, until))
    until = Math.max(until, end)
  }
  out.recoveryReadMs = elapsed
  return out
}

/** Nearest-rank percentiles over analyzed samples. Report the known denominator per metric. */
export function aggregateTimings(rows) {
  return Object.fromEntries(metrics.map(key => {
    const values = rows.map(row => row[key]).filter(valid).sort((a, b) => a - b)
    const n = values.length
    const rank = p => values[Math.ceil(n * p / 100) - 1] ?? null
    return [key, { n, p50: rank(50), p95: rank(95) }]
  }))
}

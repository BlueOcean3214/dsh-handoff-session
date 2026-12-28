import assert from 'node:assert/strict'
import { aggregateTimings, analyzeHandoff } from './handoff-timing.mjs'

const startedAt = 1_800_000_000_000
const handoffPath = 'C:\\demo\\a.md'
const transcriptPath = 'C:\\demo\\a.transcript.md'
const event = (seq, ms, type, data = { turn: 1 }) => ({ seq, time: startedAt + ms, type, data })
const call = (seq, ms, name, callId, args) => event(seq, ms, 'tool/call',
  { turn: 1, step: 1, name, callId, arguments: JSON.stringify(args) })
const result = (seq, ms, toolCallId, isError = false) => event(seq, ms, 'tool/result',
  { turn: 1, step: 1, message: { toolCallId, isError } })
const claim = { target: 'next-turn', start: 0, inserted: [], removedCount: 1 }
const events = [
  event(0, 25, 'turn/start'),
  event(1, 27, 'agent/inbox/spliced', claim),
  event(2, 30, 'assistant/message'), // acknowledgment
  call(3, 36, 'read', 'code', { file_path: 'C:/src/a.md' }),
  result(4, 39, 'code'),
  call(5, 40, 'read', 'doc', { file_path: 'c:/demo/a.md' }),
  call(6, 45, 'grep', 'log', { path: transcriptPath, pattern: 'x' }),
  result(7, 50, 'doc'),
  result(8, 60, 'log'),
  call(9, 75, 'edit', 'fix', {}),
  result(10, 85, 'fix'),
  call(11, 90, 'read', 'late', { file_path: handoffPath }),
  result(12, 94, 'late'),
  event(13, 100, 'turn/end'),
  event(14, 110, 'turn/start', { turn: 2 }),
  event(15, 120, 'assistant/message', { turn: 2 }),
]
const sample = { startedAt, queuedAt: startedAt + 20, handoffPath, transcriptPath, firstActionId: 9, events }
const run = change => analyzeHandoff({ ...sample, ...change })
assert.deepEqual(run(), { queueWaitMs: 7, recoveryReads: 2, recoveryReadMs: 20, firstActionMs: 75 })
for (const firstActionId of [undefined, 1, 5, 6, 10, 15]) assert.equal(run({ firstActionId }).firstActionMs, null)
assert.equal(run({ events: [...events.slice(0, 10), result(10, 85, 'fix', true)] }).firstActionMs, null)
assert.equal(run({ events: [events[0], event(1, 27, 'agent/inbox/spliced', { ...claim, outcome: 'canceled' })] }).queueWaitMs, null)
assert.equal(run({ events: [] }).recoveryReads, null)
assert.equal(run({ events: events.slice(0, 3) }).recoveryReads, null)
assert.equal(run({ events: events.filter(e => e.seq !== 5) }).firstActionMs, null)
assert.equal(run({ events: [...events.slice(0, 7), event(7, 50, 'turn/end')] }).recoveryReadMs, null)
assert.equal(run({ startedAt: startedAt + 30 }).firstActionMs, null)
assert.equal(run({ events: [...events.slice(0, 5), call(5, 40, 'read', 'x', {}), event(6, 45, 'turn/end')] }).recoveryReads, null)
assert.deepEqual(run({ events: [...events.slice(0, 5), event(5, 40, 'assistant/message')], firstActionId: 5 }),
  { queueWaitMs: 7, recoveryReads: 0, recoveryReadMs: 0, firstActionMs: 40 })
const rows = Array.from({ length: 20 }, (_, i) => ({ firstActionMs: 20 - i }))
assert.deepEqual(aggregateTimings([...rows, { firstActionMs: null }]).firstActionMs, { n: 20, p50: 10, p95: 19 })
assert.deepEqual(aggregateTimings([]).queueWaitMs, { n: 0, p50: null, p95: null })
console.log('timing selftest: ok')

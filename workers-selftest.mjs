import assert from 'node:assert/strict'
import { collectSubagents, subagentIndexText } from './workers.js'

const config = { language: 'zh', subagents: 'interrupt', subagentMaxItems: 2, subagentChars: 900 }
const session = { id: 'root' }
const agent = { session }
const child = (id, activity, parentId = 'root', label) => ({
  id, activity, kind: 'child', parentId, depth: parentId === 'root' ? 1 : 2, label,
})
const rows = [
  child('done', 'inactive'), child('live', 'running'),
  child('nested', 'running', 'live', 'nested label'), child('broken', 'inactive'),
  child('nested-done', 'inactive', 'broken'), child('missing', undefined, 'broken'),
  child('failed', 'running', 'broken'), child('lost', 'running', 'broken'),
  { kind: 'diagnostic', id: 'branch', depth: 2, parentId: 'broken', reason: 'corrupt' },
]
let active = 0
let peak = 0
const query = {
  async readSession(id) {
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    if (id === 'broken') throw Error('bad log')
    return { id }
  },
}
function summarizeSubagentEvents({ id }, maximum, parentId) {
  return {
    task: `task ${id} from ${parentId}`, progress: `progress ${id}`, tools: [],
    turns: 1, steps: 1, lastTime: 0, lastTurnReason: 'completed',
  }
}
const options = { config, session, agent, query, summarizeSubagentEvents }
let saved
const requests = []
const service = {
  async listDescendants() {
    if (!requests.length) return rows
    return [...rows.filter(row => row.id !== 'lost').map(row =>
      row.id === 'live' ? { ...row, activity: 'inactive' } : row), child('late', 'running', 'broken', 'late label')]
  },
  async interrupt(id, authority) {
    assert.equal(authority.kind, 'ancestor')
    assert.equal(authority.agent, agent)
    assert.ok(saved.includes(id))
    requests.push(id)
    if (id === 'failed') throw Error('rejected')
  },
}
await assert.rejects(collectSubagents({ ...options, service, async beforeInterrupt() { throw Error('write failed') } }), /write failed/)
assert.deepEqual(requests, [])
const report = await collectSubagents({ ...options, service, async beforeInterrupt(snapshot) {
  assert.equal(active, 0)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(snapshot.interruptRequested, 0)
  saved = subagentIndexText(snapshot, config)
} })
assert.deepEqual(requests, ['live', 'nested', 'failed', 'lost'])
assert.ok(peak > 1 && peak <= 4)
assert.equal(report.total, 3)
assert.equal(report.omitted, 1)
assert.equal(report.running, 4)
assert.deepEqual(report.items.map(item => item.id), ['live', 'done'])
assert.deepEqual(report.items.map(item => item.unfinished), [true, false])
assert.equal(report.interruptRequested, 3)
assert.equal(report.interruptConfirmed, 1)
assert.equal(report.interruptFailed, 1)
assert.match(saved, /nested.*live.*nested label.*task nested from live/)
assert.match(saved, /missing.*broken.*task missing from broken/)
assert.match(saved, /branch.*broken.*未知/)
assert.doesNotMatch(saved, /done|late|已请求打断|确认停止|progress/)
const zh = subagentIndexText(report, config)
assert.match(zh, /live.*已请求打断.*确认停止/)
assert.match(zh, /nested.*已请求打断/)
assert.match(zh, /failed.*打断请求失败/)
assert.match(zh, /lost.*未知/)
assert.match(zh, /late.*broken.*late label.*task late from broken/)
const en = subagentIndexText(report, { ...config, language: 'en' })
assert.match(en, /live.*interrupt requested.*confirmed inactive/)
assert.match(en, /branch.*unknown/)
assert.match(en, /failed.*interrupt request failed/)

const noInterrupt = () => assert.fail('no interrupt expected')
let emptyReads = 0
const late = await collectSubagents({ ...options, service: {
  listDescendants: () => ++emptyReads === 1 ? [] : [child('late-only', 'running')], interrupt: noInterrupt,
} })
assert.match(subagentIndexText(late, config), /late-only.*快照后首次发现/)
let reads = 0
const kept = await collectSubagents({ ...options, beforeInterrupt: noInterrupt,
  config: { ...config, subagents: 'keep', subagentMaxItems: 0 },
  service: { interrupt: noInterrupt, listDescendants: () => [
    child('changed', ++reads === 1 ? 'inactive' : 'running'), child('done', 'inactive'),
    child('unknown', undefined, 'root', 'line 1\n## line 2' + 'x'.repeat(500)),
  ] },
})
assert.equal(kept.omitted, 3)
assert.deepEqual(kept.items, [])
const keptText = subagentIndexText(kept, config)
assert.match(keptText, /changed.*运行/)
assert.doesNotMatch(keptText, /done|\n## line 2|x{150}/)
const zero = await collectSubagents({ ...options, config: { ...config, subagentMaxItems: 0 },
  service: {
    listDescendants: () => [child('active', 'running'), { ...child('external', 'inactive'), mode: 'external' }],
    interrupt: () => ({ accepted: false }),
  },
  beforeInterrupt(snapshot) {
    assert.equal(snapshot.items.length, 0)
    assert.match(subagentIndexText(snapshot, config), /active.*task active from root/)
    assert.match(subagentIndexText(snapshot, config), /external.*未知/)
  },
})
assert.equal(zero.omitted, 2)
assert.equal(zero.interruptRequested, 0)
assert.equal(zero.interruptFailed, 1)
assert.match(subagentIndexText(zero, config), /active.*打断请求失败/)
const bad = await collectSubagents({ ...options, query: undefined, agent: undefined,
  service: {
    listDescendants() { if (this.sent) throw Error('offline'); return [child('one', 'running')] },
    interrupt(id, authority) { assert.equal(authority.kind, 'user'); this.sent = true },
  },
})
assert.equal(bad.interruptRequested, 1)
assert.equal(bad.interruptConfirmed, 0)
assert.match(subagentIndexText(bad, config), /one.*未知/)
const diagnostic = await collectSubagents({ ...options, service: { listDescendants: () => [rows.at(-1)] }, beforeInterrupt: noInterrupt })
assert.equal(diagnostic.total, 0)
assert.match(subagentIndexText(diagnostic, config), /branch/)
assert.equal((await collectSubagents({ ...options, service: { listDescendants: () => null } })).available, false)
assert.equal((await collectSubagents({ ...options, config: { ...config, subagents: 'off' }, service: { listDescendants: noInterrupt } })).available, false)
console.log('workers-selftest: ok')

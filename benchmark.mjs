// Create .tmp/compare-iteration, then extract the pre-continuity baseline:
// git archive -o .tmp/baseline.tar 2aaf89c07427 index.js package.json
// tar -xf .tmp/baseline.tar -C .tmp/compare-iteration
// Measures plugin work up to the mock queue, never model or first-action latency.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply as baseline } from './.tmp/compare-iteration/index.js'
import { apply as current } from './index.js'

const cwd = await mkdtemp(fileURLToPath(new URL('./.tmp/bench-', import.meta.url)))
const args = {
  goal: '导出库存 CSV', summary: '已写表头，尚缺空行处理。', completed: ['表头已完成'],
  remaining: ['过滤空行', '运行回归'], decisions: ['仅离线', '不覆盖原文件'], files: ['export.js：导出器'],
  verification: ['表头测试通过'], nextPrompt: '为全空行补测试并验证输出只有表头。', model: 'mock/local', agentPreset: 'fixture',
}
const agent = { status: 'running', session: { id: 'fake-00000000', seq: 1, header: { cwd, agentPreset: 'fixture' },
  readEvents: async () => [{ seq: 0, type: 'user/message', data: { source: { kind: 'user', rpcId: 'demo' }, content: [{ type: 'text', text: args.goal }] } }],
} }
const variants = { old: baseline, now: current }
let sample
async function run(key, i, history) {
  const handoffDir = join(cwd, `${key}-${i}-${Number(history)}`)
  await mkdir(handoffDir)
  if (history) {
    for (let n = 1; n <= 100; n++) {
      const id = String(n).padStart(8, '0')
      await writeFile(join(handoffDir, `handoff-2025-01-01T00-00-00-000Z-000000-${id}.md`),
        sample.replaceAll('fake-00000000', `past-${id}`).replaceAll('fake-99999999', `next-${id}`))
    }
  }
  const queue = [], unexpected = []
  let tool, stop, selected, started, ms
  const ctx = {
    effect(f) { stop = f() }, tools: { register(t) { tool = t } }, systemPrompt: { section() {}, context() {} }, commands: { register() {} },
    sessionProjections: { register() {}, getProjections: () => ({ values: {} }) },
    llm: new Proxy({ listProviders: () => [{ id: 'mock' }], listModels: async () => [{ id: 'local' }],
      isModelInCatalog: () => true, resolveCallConfig: c => c }, {
      get: (o, p) => p in o ? o[p] : () => { unexpected.push(p); throw Error(`Unexpected LLM call: ${String(p)}`) },
    }),
    sessionController: {
      create(r) { assert.deepEqual(r, { cwd, agentPreset: 'fixture' }); return { sessionId: 'fake-99999999' } },
      rename: r => r, resolveAgent: () => ({ agent: { model: { select(c) { selected = c } } } }),
      prompt(r) { ms = performance.now() - started; queue.push(r); return { accepted: true } },
    },
  }
  try {
    await variants[key](ctx, { handoffDir, language: 'zh', transcript: true, subagents: 'off', autoArchiveOldSession: false })
    const exec = { agent, signal: new AbortController().signal, concludeTurn() {} }
    started = performance.now()
    const result = await tool.execute(args, exec)
    assert.deepEqual(selected, { provider: 'mock', model: 'local' })
    assert.equal(result.status, 'created')
    assert.deepEqual(unexpected, [])
    assert.equal(queue.length, 1)
    assert.equal(queue[0].mode, 'queue')
    assert.deepEqual(queue[0].content.map(b => b.type), ['text'])
    const text = queue[0].content[0].text
    for (const item of [args.goal, ...args.decisions, ...args.remaining, args.nextPrompt]) assert.ok(text.includes(item))
    if (key === 'now' && !sample) sample = await readFile(result.handoffPath, 'utf8')
    return { ms, chars: text.length }
  } finally { stop?.() }
}

try {
  for (const history of [false, true]) {
    const rows = { old: [], now: [] }
    for (let i = -1; i < 10; i++) {
      for (const key of i % 2 ? ['now', 'old'] : ['old', 'now']) {
        const result = await run(key, i, history)
        if (i >= 0) rows[key].push(result)
      }
    }
    for (const [key, group] of Object.entries(rows)) {
      const ms = group.map(r => r.ms).sort((a, b) => a - b)
      console.log(key, { history: history ? 100 : 0, n: group.length, chars: group[0].chars,
        toMockQueueP50: +ms[4].toFixed(3), toMockQueueP95: +ms[9].toFixed(3) })
    }
  }
} finally { await rm(cwd, { recursive: true, force: true }) }

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { apply, Config } from './index.js'

// The shipped patch has one flat config of simple scalars; no YAML dependency.
const patch = await readFile(new URL('./cordis.patch.yml', import.meta.url), 'utf8')
const defaults = Object.fromEntries(Array.from(patch.matchAll(/^ {8}(\w+): (.+)$/gm), ([, key, raw]) => [
  key, /^(?:true|false|\d+(?:\.\d+)?)$/.test(raw) ? JSON.parse(raw) : raw.replace(/^'(.*)'$/, '$1'),
]))
assert.equal(Object.keys(defaults).length, 31)
assert.equal(defaults.autoArchiveOldSession, true)
if (Config === undefined) {
  assert.throws(() => import.meta.resolve('@deepseek-ai/schemastery'), { code: 'ERR_MODULE_NOT_FOUND' })
  console.warn('selftest: skipped native Config defaults, volatile fields and validation (@deepseek-ai/schemastery not installed)')
} else {
  const fields = Config({})
  assert.deepEqual(Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.get()])), defaults)
  for (const [key, value] of Object.entries({
    turnsEnabled: 'no', stepsEnabled: 'no', contextEnabled: 'no',
    turnsWatch: -1, stepsSoft: 1.5, contextUrgent: 1.1, coldCacheBoost: 5, handoffDir: ' ', language: 'bad',
    handoffPrompt: 'x'.repeat(4001), autoHandoff: 'no', autoArchiveOldSession: 'no', transcriptMaxChars: 9999,
    subagents: 'other', subagentMaxItems: 51,
  })) assert.throws(() => Config({ [key]: value }), { name: 'ValidationError' }, key)
}

const temp = await mkdtemp(join(tmpdir(), 'session-handoff-test-'))
const cleanup = []

let projection
let tool
let command
let volatileUpdate
const selectedModels = new Map()
let modelAtPrompt
let pressureContext
let policySection
let concluded = false
let createdRequest
let promptedRequest
let sourceTitle = '培训、干部模块开发'
const renamedRequests = []
const sessionTitles = new Map()
// Two independent facts, exactly like the Host: an Agent can stay attached to
// this process after its stored log directory was deleted.
const liveSessions = new Set()
const persistedSessions = new Set()
let createdCount = 0
let queryAvailable = true
let persistenceAvailable = true
// Preset ids the fixture profile no longer has; requesting one fails like a
// real session.create does after a DSH upgrade or a preset rename.
const stalePresets = new Set()
// Workspaces the fixture registry reports; a handoff into a subdirectory of one
// exercises the refused-attach path.
const workspaces = []
// Workspace membership per workspace id. A Session whose stored log exists but
// which no workspace lists is the refused-attach leftover that must never be
// reused, so the registry has to answer with real sessionIds.
const workspaceMembers = new Map()

const state = {
  turn: 22,
  step: 677,
  contextWindow: 128000,
  lastInputTokens: 31200,
  totalTokens: 55_500_000,
  inputTokens: 56_000_000,
  cacheReadTokens: 54_880_000,
  handoffPending: [],
  handoffSucceeded: false,
}

const session = {
  id: 'old-session-1',
  header: { version: 1, createdAt: Date.now(), cwd: temp, isSeeded: false, agentPreset: 'desktop' },
  snapshotEvents() {
    return [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Please ship the handoff plugin.' }] } },
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Installing the bundle now.' }] } } },
      { type: 'tool/call', data: { name: 'bash', arguments: '{"command":"node selftest.mjs"}' } },
      { type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'selftest: ok' }] } } },
    ]
  },
}

// Subagent fixtures: one still running, one finished, one that stopped
// unfinished, and a grandchild that needs an index entry but no detail card.
const subagentLogs = {
  'child-running': [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Refactor the parser module.\nYour parent agent id is "session-parent". Before you finish, send your result to that agent with send_message({ agent_id: "session-parent", message: "<self-contained result>" }). The parent shares your workspace but does not automatically receive your transcript.' }] } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Parser split is done; one edge case still fails.' }] } } },
    { type: 'tool/call', data: { name: 'read' } },
    { type: 'tool/call', data: { name: 'bash' } },
    { type: 'turn/end', data: { reason: { kind: 'interrupted' } } },
  ],
  'child-done': [
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Write the CHANGELOG entry.' }] } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'CHANGELOG updated and verified.' }] } } },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ],
  'child-failed': [
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Inherited parent task' }] } },
    { type: 'tool/call', data: { name: 'parent-only-tool' } },
    { type: 'user/message', data: { source: { kind: 'agent-message', senderSessionId: 'sibling' }, content: [{ type: 'text', text: 'Sibling message' }] } },
    { type: 'user/message', data: {
      source: { kind: 'agent-message', form: 'relay', senderSessionId: session.id },
      content: [
        { type: 'text', text: 'Agent lead sent a message: ' },
        { type: 'text', text: 'Run the benchmark suite.' },
        { type: 'text', text: 'Your final answer is delivered automatically if your parent is still online.' },
      ],
    } },
    { type: 'turn/end', data: { reason: { kind: 'error' } } },
  ],
  grandchild: [
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'nested work that belongs to its parent' }] } },
  ],
}
const interrupted = []
let subagentAvailable = true
let subagentReadFails = false
const subagents = {
  async listDescendants(rootSessionId) {
    assert.equal(rootSessionId, 'old-session-1')
    return [
      { id: 'child-running', createdAt: 1, mode: 'continuable', label: 'builder', kind: 'child', hasChildren: true, parentId: 'old-session-1', depth: 1, activity: 'running' },
      { id: 'child-done', createdAt: 2, mode: 'continuable', label: 'scribe', kind: 'child', hasChildren: false, parentId: 'old-session-1', depth: 1, activity: 'inactive' },
      { id: 'child-failed', createdAt: 3, mode: 'continuable', kind: 'child', hasChildren: false, parentId: 'old-session-1', depth: 1, activity: 'inactive' },
      { id: 'grandchild', createdAt: 4, mode: 'continuable', label: 'nested', kind: 'child', hasChildren: false, parentId: 'child-running', depth: 2, activity: 'running' },
    ]
  },
  interrupt(id, authority) {
    interrupted.push({ id, authority })
  },
}

const ctx = {
  on(event, handler) {
    if (event === 'loader/volatile-update') volatileUpdate = handler
    return () => {}
  },
  effect(setup) {
    const disposer = setup()
    cleanup.push(disposer)
    return disposer
  },
  logger: { warn() {} },
  sessionProjections: {
    register(definition) {
      projection = definition
      return Promise.resolve({
        stateOf(_session) {
          return state
        },
        readerFor(_session) {
          return () => state
        },
        async dispose() {},
      })
    },
    stateOf() {
      throw new Error('registry-level stateOf is deprecated in DSH 0.3')
    },
  },
  systemPrompt: {
    section(section) {
      policySection = section
      return () => {}
    },
    context(context) {
      pressureContext = context
      return () => {}
    },
  },
  tools: {
    register(definition) {
      tool = definition
      return () => {}
    },
  },
  workspaceRegistry: {
    list: () => workspaces.map((workspace) => ({ ...workspace, sessionIds: [...(workspaceMembers.get(workspace.id) ?? [])] })),
  },
  agents: { currentInitiator: () => undefined },
  // Host services the durability probe reaches through ctx.get: optional, so
  // the fallback chain stays testable by switching them off.
  sessionQuery: {
    async listSessions() {
      const ids = [...new Set([...persistedSessions, ...liveSessions])]
      return ids.map((id) => ({
        header: { id, createdAt: 0, cwd: temp },
        live: liveSessions.has(id),
        persisted: persistedSessions.has(id),
      }))
    },
    async readSession(sessionId) {
      if (subagentReadFails && sessionId === 'child-failed') throw new Error('corrupt subagent log')
      return { session: { id: sessionId }, inheritedEventCount: sessionId === 'child-failed' ? 2 : 0, events: subagentLogs[sessionId] ?? [] }
    },
    async readTitleSnapshots(ids) {
      return ids.map((sessionId) => sessionTitles.has(sessionId)
        ? { sessionId, status: 'fulfilled', value: { session: { id: sessionId }, title: { title: sessionTitles.get(sessionId) } } }
        : { sessionId, status: 'fulfilled', value: { session: { id: sessionId } } })
    },
  },
  sessionPersistence: {
    async stat(sessionId) {
      return persistedSessions.has(sessionId) ? { header: { id: sessionId }, revision: 'r1' } : undefined
    },
  },
  sessionTitle: {
    get(target) {
      if (target.id === 'old-session-1' && sourceTitle !== undefined) return { title: sourceTitle }
      return undefined
    },
  },
  get(name) {
    if (name === 'sessionQuery' && queryAvailable) return ctx.sessionQuery
    if (name === 'sessionPersistence' && persistenceAvailable) return ctx.sessionPersistence
    if (name === 'subagents' && subagentAvailable) return subagents
    // Every other registered service resolves like a real Host would; services
    // switched off above stay absent, which is what the lookup contract means.
    if (name === 'sessionQuery' || name === 'sessionPersistence') return undefined
    return ctx[name]
  },
  sessionController: {
    // The real contract reports domain failures as { error }, never as a throw.
    async resolveAgent(sessionId) {
      if (!liveSessions.has(sessionId)) return { error: { code: 'session/not-found', message: `session "${sessionId}" not found` } }
      return {
        agent: {
          id: sessionId,
          model: {
            select(selection) {
              selectedModels.set(sessionId, { ...selection })
            },
          },
        },
      }
    },
    async create(request) {
      createdRequest = request
      if (request.agentPreset !== undefined && stalePresets.has(request.agentPreset)) {
        throw new Error(`session/create-failed: agent preset "${request.agentPreset}" is not in this profile`)
      }
      const sessionId = `new-session-${++createdCount}`
      liveSessions.add(sessionId)
      persistedSessions.add(sessionId)
      // Real DSH lists a freshly created Session in the workspace it belongs to.
      if (typeof request.workspaceId === 'string') {
        const members = workspaceMembers.get(request.workspaceId) ?? []
        members.push(sessionId)
        workspaceMembers.set(request.workspaceId, members)
      }
      return { sessionId, agentPreset: request.agentPreset }
    },
    async prompt(request, signal) {
      assert.equal(signal.aborted, false)
      modelAtPrompt = selectedModels.get(request.sessionId)
      promptedRequest = request
      return { accepted: true }
    },
    async rename(request) {
      renamedRequests.push(request)
      sessionTitles.set(request.sessionId, request.title)
      return { title: request.title, seq: 1 }
    },
  },
  commands: {
    register(definition) {
      assert.equal(command, undefined, 'unregister the previous command before replacing it')
      command = definition
      return () => { command = undefined }
    },
  },
  llm: {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
    async isModelInCatalog(provider, model) {
      return (await this.listModels(provider)).some(entry => entry.id === model)
    },
    async resolveCallConfig(choice) {
      if (choice.reasoningEffort === 'unsupported') throw new Error('unsupported effort')
      return { reasoningEffort: 'medium', ...choice }
    },
    async listModels(provider) {
      return provider === 'deepseek'
        ? [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }]
        : []
    },
  },
}

// Model the Loader's stable field handles, including on Hosts without the schema peer.
const settings = { ...defaults }
await apply(ctx, Object.fromEntries(Object.keys(settings).map(key => [key, { get: () => settings[key] }])))
function updateSettings(changes) {
  Object.assign(settings, changes)
  volatileUpdate(Object.keys(changes).map(key => [key]))
}
assert.ok(projection, 'projection registered')
assert.ok(tool, 'tool registered')
assert.ok(command, 'handoff command registered')
assert.equal(command.name, 'handoff')
assert.ok(policySection, 'policy section registered')
assert.ok(pressureContext, 'pressure context registered')
assert.equal(tool.name, 'session_handoff')
assert.deepEqual(tool.parameters.required, ['summary', 'nextPrompt'])
assert.ok(tool.output.schema.properties.transcriptPath, 'output schema declares transcriptPath')
assert.ok(tool.output.schema.required.includes('transcriptPath'), 'output schema requires transcriptPath')
assert.ok(tool.output.schema.properties.subagents, 'output schema declares subagents')
assert.ok(tool.output.schema.required.includes('subagents'), 'output schema requires subagents')
assert.deepEqual(tool.output.presentationMeta({}, { newSessionId: 'new-session-1', handoffPath: 'x', transcriptPath: 'y' }), {
  newSessionId: 'new-session-1',
  handoffPath: 'x',
  transcriptPath: 'y',
})

// Fold a few durable events through the projection.
let folded = projection.init(session.header, 0)
folded = projection.apply(folded, { type: 'turn/start', data: { turn: 1 } })
folded = projection.apply(folded, { type: 'step/start', data: { turn: 1, step: 1 } })
folded = projection.apply(folded, { type: 'step/start', data: { turn: 1, step: 2 } })
folded = projection.apply(folded, { type: 'step/start', data: { turn: 1, step: 3 } })
folded = projection.apply(folded, { type: 'request/context', data: { contextWindow: 128000 } })
folded = projection.apply(folded, {
  type: 'assistant/message',
  data: { usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 800 } },
})
assert.equal(folded.turn, 1)
assert.equal(folded.step, 3)
assert.equal(folded.contextWindow, 128000)
assert.equal(folded.lastInputTokens, 1800)
assert.equal(folded.inputTokens, 1800)
assert.equal(folded.totalTokens, 2000)
assert.equal(folded.cacheReadTokens, 800)
assert.ok(Math.abs(folded.lastCacheHit - 800 / 1800) < 0.0001, `expected lastCacheHit 800/1800, got ${folded.lastCacheHit}`)

// A successful tool result flips the handoff flag; a failed one does not.
folded = projection.apply(folded, { type: 'tool/call', data: { name: 'session_handoff', callId: 'call-1' } })
assert.deepEqual(folded.handoffPending, ['call-1'])
folded = projection.apply(folded, { type: 'tool/result', data: { error: { name: 'x' }, message: { toolCallId: 'call-1' } } })
assert.equal(folded.handoffSucceeded, false)
folded = projection.apply(folded, { type: 'tool/call', data: { name: 'session_handoff', callId: 'call-2' } })
folded = projection.apply(folded, { type: 'tool/result', data: { message: { toolCallId: 'call-2' }, meta: { newSessionId: 'new-session-1' } } })
assert.equal(folded.handoffSucceeded, true)
assert.equal(folded.newSessionId, 'new-session-1')

// The model-facing context reflects "recommended" at 22 turns / 677 steps.
const pressure = pressureContext.text({ agent: { session } })
assert.match(pressure, /<session-pressure /)
assert.match(pressure, /turn="22"/)
assert.match(pressure, /step="677"/)
assert.match(pressure, /level: recommended/)
assert.match(pressure, /handoff: recommended/)
assert.match(pressure, /cache_read="98%"/)

const policy = policySection.text()
assert.match(policy, /session_handoff/)
assert.match(policy, /recommended at turn 20/)

// Adaptive thresholds: absolute token count and a cold-cache boost, not only a
// window-relative percentage. A small ratio in a huge window still warns once
// the prompt itself passes the soft token threshold.
const tokenView = projection.wire.view({
  ...folded,
  turn: 1,
  step: 3,
  contextWindow: 1000000,
  lastInputTokens: 120000,
  lastCacheHit: 1,
})
assert.equal(tokenView.tokenLevel, 'recommended')
assert.equal(tokenView.ratioLevel, 'low')
assert.equal(tokenView.level, 'recommended')
assert.equal(tokenView.tokenCount, 120000)
const coldView = projection.wire.view({
  ...folded,
  turn: 1,
  step: 3,
  contextWindow: 128000,
  lastInputTokens: 60000,
  lastCacheHit: 0.1,
})
assert.ok(coldView.effectiveRatio > coldView.ratio, 'cold cache must boost the effective ratio')
assert.equal(coldView.level, 'recommended')
const savedCache = { lastCacheHit: state.lastCacheHit, lastInputTokens: state.lastInputTokens }
state.lastCacheHit = 0.1
state.lastInputTokens = 60000
const coldPressureText = pressureContext.text({ agent: { session } })
assert.match(coldPressureText, /cold cache/)

// Only the selected metric is urgent; the other two still recommend a handoff.
for (const [id, high, omitted] of [
  ['turns', { turn: 30 }, /\bturn(?:>=| )\d/],
  ['steps', { step: 900 }, /\bstep(?:>=| )\d/],
  ['context', { lastInputTokens: 120000 }, /\bcontext(?:>=| )\d|\b(?:cache|tokens)\b/],
]) {
  const key = `${id}Enabled`
  assert.equal(defaults[key], true, key)
  const sample = { ...state, ...high }
  const before = projection.wire.view(sample)
  assert.equal(before.level, 'urgent', id)
  updateSettings({ [key]: false })
  const view = projection.wire.view(sample)
  assert.equal(view.level, 'recommended', id)
  assert.deepEqual(view.metrics, before.metrics.map(metric =>
    metric.id === id ? { ...metric, enabled: false, level: 'low' } : metric))
  if (id === 'context') {
    assert.equal(view.ratioLevel, 'low')
    assert.equal(view.tokenLevel, 'low')
    assert.equal(view.effectiveRatio, view.ratio)
    assert.equal(view.tokenCount, sample.lastInputTokens)
  }
  const text = pressureContext.text({ agent: { session } })
  assert.match(text, /handoff: recommended/)
  assert.doesNotMatch(text, omitted)
  assert.doesNotMatch(policySection.text(), omitted)
  updateSettings({ [key]: true })
  assert.equal(projection.wire.view(sample).level, 'urgent', id)
}
if (savedCache.lastCacheHit === undefined) delete state.lastCacheHit
else state.lastCacheHit = savedCache.lastCacheHit
state.lastInputTokens = savedCache.lastInputTokens

// Model catalog and the /handoff command are exposed through ctx services.
await new Promise((resolve) => setTimeout(resolve, 0))
const catalogView = projection.wire.view(folded)
assert.ok(Array.isArray(catalogView.models))
assert.ok(catalogView.models.some((row) => row.id === 'deepseek/deepseek-chat'))

// Exercise the full handoff.
const result = await tool.execute(
  {
    goal: 'Ship the session handoff plugin.',
    summary: 'Host half is implemented; install and integration verification remain.\n## 待办\nExample heading in user text.',
    completed: ['Registered projection, policy section, context block, and tool.'],
    remaining: ['Install the bundle.', 'Run an end-to-end handoff in the desktop app.'],
    decisions: ['Host-only; no Client half in v1.'],
    files: ['index.js` with a backtick inside', 'cordis.patch.yml'],
    verification: ['node --check index.js'],
    nextPrompt: 'Install the bundle, then start a session and call session_handoff.\n\n```bash\n## 目标\nnode selftest.mjs\n```',
  },
  {
    agent: { session },
    signal: new AbortController().signal,
    concludeTurn() {
      concluded = true
    },
  },
)

assert.equal(result.status, 'created')
assert.equal(result.sourceChanged, false)
assert.equal(result.receiptSaved, true)
assert.match(result.message, /3 direct, 2 running across all depths.*3 to verify, 2 detailed resume prompts/)
assert.ok(result.timings.queuedAt >= result.timings.startedAt)
for (const field of ['documentMs', 'createMs', 'snapshotMs', 'admissionMs']) {
  assert.ok(Number.isFinite(result.timings[field]) && result.timings[field] >= 0, field)
}
assert.equal(result.newSessionId, 'new-session-1')
assert.ok(result.transcriptPath, 'transcript sidecar path returned')
assert.equal(concluded, true)
assert.equal(createdRequest.cwd, temp)
assert.equal(createdRequest.agentPreset, 'desktop')
assert.equal(promptedRequest.sessionId, 'new-session-1')
assert.equal(promptedRequest.mode, 'queue')
assert.ok(promptedRequest.requestId)
assert.deepEqual(renamedRequests[0], { sessionId: 'new-session-1', title: '培训、干部模块开发（续 1）' })
const continuationText = promptedRequest.content[0].text
assert.match(continuationText, /接手任务：培训、干部模块开发（续 1）/)
assert.match(continuationText, /直接推进/)
assert.doesNotMatch(continuationText, /请先阅读交接文档|先简短确认|完整转录/)
assert.match(continuationText, /可能裁剪/)
assert.match(continuationText, /Install the bundle\.[\s\S]*Run an end-to-end handoff/)
for (const detail of [
  'Ship the session handoff plugin.', 'Host half is implemented', 'Registered projection',
  'Host-only; no Client half in v1.', 'cordis.patch.yml', 'node --check index.js',
  'then start a session and call session_handoff.', result.handoffPath, result.transcriptPath,
]) assert.ok(continuationText.includes(detail), `missing from queued handoff: ${detail}`)

const markdown = await readFile(result.handoffPath, 'utf8')
assert.match(markdown, /# 会话交接文档/)
assert.match(markdown, /轮次 \/ 步数: 22 \/ 677/)
assert.match(markdown, /## 已完成/)
assert.match(markdown, /## 继续指令/)
assert.match(markdown, /^## 转录$/m)
assert.match(markdown, /````text/, 'fence grows past inner backticks')

// Match real line numbers, not lookalike headings inside the summary or code fence.
const lines = markdown.split(/\r?\n/)
for (const [section, lastLine] of [
  ['目标', 'Ship the session handoff plugin.'], ['当前状态', 'Example heading in user text.'],
  ['待办', 'Run an end-to-end handoff in the desktop app.'], ['继续指令', '````'],
]) {
  const end = lines.findIndex(line => line.endsWith(lastLine))
  const start = lines.lastIndexOf(`## ${section}`, end)
  assert.ok(start >= 0 && end > start, section)
  const location = `${section} L${start + 1}-L${end + 1}`
  assert.ok(continuationText.includes(location), `missing evidence range: ${location}`)
}

// Subagents: the running direct child and the failed one are handed over; the
// completed one is documented but not respawned; the grandchild is not detailed.
assert.deepEqual(result.subagents, { available: true, total: 3, running: 2, interrupted: 2, takeover: 2, omitted: 0 })
assert.match(markdown, /## 子智能体 \(3\/3\)/)
assert.match(markdown, /Refactor the parser module\./)
assert.doesNotMatch(markdown, /Your parent agent id/, 'old parent delivery boilerplate is stripped')
assert.match(markdown, /Write the CHANGELOG entry\./)
assert.match(markdown, /Parser split is done; one edge case still fails\./)
assert.match(markdown, /交接时仍在运行/)
assert.match(markdown, /Run the benchmark suite\./)
assert.doesNotMatch(markdown, /Inherited parent task|parent-only-tool|Sibling message|Agent lead sent|delivered automatically/)
for (const text of [markdown, continuationText]) {
  assert.match(text, /grandchild.*child-running.*nested work that belongs to its parent/)
  assert.match(text, /已请求打断[；;]复查：运行中/)
}
assert.equal(interrupted.length, 2, 'both running descendants were interrupted')
assert.deepEqual(interrupted.map((entry) => entry.id).sort(), ['child-running', 'grandchild'])
assert.equal(interrupted[0].authority.kind, 'ancestor')

assert.match(continuationText, /## 子智能体接手/)
assert.match(continuationText, /Refactor the parser module\./)
assert.match(continuationText, /Parser split is done; one edge case still fails\./)
assert.match(continuationText, /Run the benchmark suite\./)
assert.doesNotMatch(continuationText, /Write the CHANGELOG entry\./, 'completed subagent is not handed over')

const transcript = await readFile(result.transcriptPath, 'utf8')
assert.match(transcript, /Please ship the handoff plugin/)
assert.match(transcript, /Installing the bundle now/)
assert.match(transcript, /selftest: ok/)

// The same old Session is idempotent while the recorded Session is durable.
const retry = () => tool.execute(
  { summary: 'again', nextPrompt: 'again' },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
const again = await retry()
assert.equal(again.status, 'reused')
assert.equal(again.newSessionId, 'new-session-1')
assert.equal(again.transcriptPath, result.transcriptPath)
assert.deepEqual(again.subagents, { available: false, total: 0, running: 0, interrupted: 0, takeover: 0, omitted: 0 })
await writeFile(result.handoffPath, markdown.replace(/^## 转录$/m, '## 完整转录'))
assert.equal((await retry()).transcriptPath, result.transcriptPath, 'legacy transcript heading remains readable')

// forceNew bypasses reuse even when the recorded Session is still durable.
sourceTitle = '你正在接手一个已经交接的会'
const forced = await tool.execute(
  { summary: 'forced', nextPrompt: 'forced', forceNew: true },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(forced.status, 'created')
assert.equal(forced.newSessionId, 'new-session-2')
assert.equal(renamedRequests.at(-1).title, 'forced（续 1）', 'generic takeover title yields to the handoff summary')

// The regression this version fixes: the stored log of the recorded Session is
// deleted while its Agent stays attached to the process. Reuse would strand the
// user in a conversation that cannot survive a restart, so a replacement is
// created without asking for forceNew.
persistedSessions.delete('new-session-2')
assert.ok(liveSessions.has('new-session-2'), 'the stale Session is still live in memory')
const recreated = await tool.execute(
  { summary: 'recreated', nextPrompt: 'recreated' },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(recreated.status, 'created')
assert.equal(recreated.newSessionId, 'new-session-3')
assert.match(recreated.message, /Replaced: new-session-2/)
assert.match(recreated.message, /stored log is gone/)

// A recorded Session that is neither live nor stored is replaced as well.
liveSessions.clear()
persistedSessions.delete('new-session-3')
const recovered = await tool.execute(
  { summary: 'recovered', nextPrompt: 'recovered' },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(recovered.status, 'created')
assert.equal(recovered.newSessionId, 'new-session-4')
assert.match(await readFile(recovered.handoffPath, 'utf8'), /recovered/)

// Fallback 1: without sessionQuery the live-Agent probe decides, and its
// { error } answer now counts as a dead Session.
queryAvailable = false
persistenceAvailable = false
liveSessions.delete('new-session-4')
persistedSessions.delete('new-session-4')
const errorProbe = await tool.execute(
  { summary: 'error probe', nextPrompt: 'error probe' },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(errorProbe.status, 'created')
assert.equal(errorProbe.newSessionId, 'new-session-5')
assert.match(errorProbe.message, /Replaced: new-session-4/)
assert.match(errorProbe.message, /resolveAgent reported/)

// Fallback 2: persistence.stat still catches a stored-log deletion even when
// the Agent answers as live.
liveSessions.add('new-session-5')
persistedSessions.delete('new-session-5')
persistenceAvailable = true
const statProbe = await tool.execute(
  { summary: 'stat probe', nextPrompt: 'stat probe' },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(statProbe.status, 'created')
assert.equal(statProbe.newSessionId, 'new-session-6')
assert.match(statProbe.message, /Replaced: new-session-5/)
assert.match(statProbe.message, /no stored log/)

// Last resort: with no durability service and a live Agent, reuse is allowed so
// the tool never punishes a Host that predates these services.
persistedSessions.add('new-session-6')
persistenceAvailable = false
const unverified = await tool.execute(
  { summary: 'unverified', nextPrompt: 'unverified' },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(unverified.status, 'reused')
assert.equal(unverified.newSessionId, 'new-session-6')

// A mode chosen in the handoff panel overrides inheritance and is recorded in
// both the creation request and the handoff document.
const chosenMode = await tool.execute(
  { summary: 'chosen mode', nextPrompt: 'chosen mode', forceNew: true, agentPreset: 'ptc' },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(chosenMode.status, 'created')
assert.equal(chosenMode.newSessionId, 'new-session-7')
assert.equal(createdRequest.agentPreset, 'ptc')
assert.match(await readFile(chosenMode.handoffPath, 'utf8'), /- Agent 预设: `ptc`/)

// A corrupt subagent log is warned about, never fatal: the handoff still lands.
queryAvailable = true
subagentReadFails = true
const unreadable = await tool.execute(
  { summary: 'unreadable subagent', nextPrompt: 'unreadable subagent', forceNew: true },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(unreadable.status, 'created')
assert.match(await readFile(unreadable.handoffPath, 'utf8'), /## 子智能体/)
assert.match(promptedRequest.content[0].text, /child-failed/)
assert.doesNotMatch(promptedRequest.content[0].text, /Run the benchmark suite\.|全部完成/)
subagentReadFails = false
queryAvailable = false

// A preset id this profile no longer has must not cost the user a new Session:
// creation is retried once with the profile default, and the result says so.
stalePresets.add('retired')
const stalePreset = await tool.execute(
  { summary: 'stale preset', nextPrompt: 'stale preset', forceNew: true, agentPreset: 'retired' },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(stalePreset.status, 'created')
assert.equal(createdRequest.agentPreset, undefined)
assert.match(stalePreset.message, /retired/)
assert.match(stalePreset.message, /default preset/)
stalePresets.clear()

// A Session started in a subdirectory of a workspace still gets a successor: DSH
// refuses to attach it to the parent workspace, but the new Session already
// exists in the right cwd, so the handoff must not be reported as a failure.
workspaces.push({
  id: 'ws-parent',
  path: join(temp, '..'),
  async attachSession(sessionId) {
    throw new Error(`cannot attach session '${sessionId}' to workspace 'ws-parent': its cwd resolves to '${temp}'`)
  },
})
const nestedCwd = await tool.execute(
  { summary: 'nested cwd', nextPrompt: 'nested cwd', forceNew: true },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(nestedCwd.status, 'created')
assert.match(nestedCwd.message, /could not join workspace ws-parent/)
// The attach was refused, so no workspace lists the new Session. Handing over
// again must not reuse that stranded Session: it is exactly the leftover that
// strands the user in a conversation the UI cannot open.
assert.equal(workspaceMembers.get('ws-parent')?.length ?? 0, 0)
const strandedRetry = await tool.execute(
  { summary: 'stranded retry', nextPrompt: 'stranded retry' },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
if (process.env.EXPECT_OLD) console.error('DIAG nested=', nestedCwd.newSessionId, 'status=', strandedRetry.status, 'new=', strandedRetry.newSessionId)
assert.equal(strandedRetry.status, 'created')
assert.notEqual(strandedRetry.newSessionId, nestedCwd.newSessionId)

// A Session the registry does list stays reusable, so the guard above does not
// turn every handoff into a fresh Session.
workspaces.pop()
workspaces.push({ id: 'ws-home', path: join(temp, '..') })
workspaceMembers.set('ws-home', [strandedRetry.newSessionId])
const listedRetry = await tool.execute(
  { summary: 'listed retry', nextPrompt: 'listed retry' },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(listedRetry.status, 'reused', 'a listed Session is reusable')
assert.equal(listedRetry.newSessionId, strandedRetry.newSessionId)
workspaces.pop()

// Compatibility: a DSH build that exposes only the hard requirements (tools +
// systemPrompt) must still activate. Missing optional services produce warnings,
// and the tool fails with a clear message instead of crashing the Host.
{
  let compatTool
  const warnings = []
  const bare = {
    effect(setup) {
      const disposer = setup()
      cleanup.push(disposer)
      return disposer
    },
    logger: { warn: (message) => warnings.push(String(message)) },
    // A Host that moved every optional service behind a throwing lookup.
    get() {
      throw new Error('unknown service')
    },
    agentPresets: {
      async remoteExportList() {
        return { presets: [{ id: 'ptc', name: 'PTC' }] }
      },
    },
    systemPrompt: {
      section() { return () => {} },
      context() { return () => {} },
    },
    tools: {
      register(definition) {
        compatTool = definition
        return () => {}
      },
    },
  }
  await apply(bare, {})
  assert.equal(typeof compatTool?.execute, 'function')
  assert.ok(warnings.some((line) => /sessionProjections/.test(line)), `expected a projection warning, got ${JSON.stringify(warnings)}`)
  await assert.rejects(
    () => compatTool.execute(
      { summary: 'bare host', nextPrompt: 'bare host' },
      { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
    ),
    /sessionController/,
  )
}

// Compatibility: DSH 0.2.0/0.2.1 return a synchronous disposer from
// sessionProjections.register() and expose the state only through the
// registry-level stateOf(session, key) call.
{
  let legacyPressure
  let registryReads = 0
  const legacy = {
    effect(setup) {
      const disposer = setup()
      cleanup.push(disposer)
      return disposer
    },
    logger: { warn() {} },
    get() {
      throw new Error('unknown service')
    },
    sessionProjections: {
      register() {
        return () => {}
      },
      stateOf(sessionArg, key) {
        registryReads += 1
        assert.equal(sessionArg, session)
        assert.equal(key, 'sessionHandoffPressure')
        return state
      },
    },
    systemPrompt: {
      section() { return () => {} },
      context(context) {
        legacyPressure = context
        return () => {}
      },
    },
    tools: {
      register() {
        return () => {}
      },
    },
  }
  await apply(legacy, { turnsUrgent: 22, autoHandoff: false })
  assert.ok(legacyPressure, 'legacy pressure context registered')
  const legacyText = legacyPressure.text({ agent: { session } })
  assert.match(legacyText, /<session-pressure /)
  assert.match(legacyText, /turn="22"/)
  assert.match(legacyText, /step="677"/)
  assert.match(legacyText, /level: urgent/)
  assert.match(legacyText, /autoHandoff: false/)
  assert.ok(registryReads > 0, 'legacy registry stateOf was read')
}

// A repeated handoff from the same task gets the next number, never a duplicate.
queryAvailable = true
persistenceAvailable = true
sourceTitle = '培训、干部模块开发（续 1）'
const numbered = await tool.execute(
  { summary: 'numbered', nextPrompt: 'numbered', forceNew: true },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(numbered.status, 'created')
assert.equal(renamedRequests.at(-1).title, '培训、干部模块开发（续 2）')

// Selecting the next-Session model: validated against the catalog, recorded in
// the handoff document, and applied to the fresh Session before its prompt.
const route = { provider: 'deepseek', model: 'deepseek-chat' }
const targetModel = 'deepseek/deepseek-chat'
const liveModel = { ...route, reasoningEffort: 'high' }
const modelAgent = { session, model: { current: () => ({ ...liveModel }) } }
let defaultWrites = 0
ctx.sessionController.selectModel = async ({ sessionId, ...selected }) => {
  defaultWrites++
  await setImmediate()
  selectedModels.set(sessionId, selected)
  return { selected }
}
async function checkModel(agent, model, expected) {
  const result = await tool.execute(
    { summary: 'modeled', nextPrompt: 'modeled', model, forceNew: true },
    { agent, signal: new AbortController().signal, concludeTurn() {} },
  )
  assert.equal(result.status, 'created')
  assert.equal(result.model, targetModel)
  assert.equal(promptedRequest.sessionId, result.newSessionId)
  assert.deepEqual(modelAtPrompt, expected)
  return result
}
const withModel = await checkModel(modelAgent, targetModel, liveModel)
const modelDoc = await readFile(withModel.handoffPath, 'utf8')
assert.match(modelDoc, /模型: `deepseek\/deepseek-chat`/)
await assert.rejects(
  () => tool.execute(
    { summary: 'bad model', nextPrompt: 'bad model', model: 'nope/missing', forceNew: true },
    { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
  ),
  /Unknown model provider/,
)

const inherited = await checkModel(modelAgent, undefined, liveModel)
assert.match(inherited.message, /- Model: inherited deepseek\/deepseek-chat/)
ctx.agents.currentInitiator = () => modelAgent
await checkModel(undefined, targetModel, liveModel)
ctx.agents.currentInitiator = () => undefined

// A route change or a pending reset to Auto must not revive a previous effort.
const recordedSession = { ...session, requestHeader: () => ({ config: { ...liveModel } }) }
for (const current of [{ ...liveModel, provider: 'other' }, { ...liveModel, model: 'other' }, route]) {
  await checkModel({ session: recordedSession, model: { current: () => ({ ...current }) } }, targetModel, route)
}

// With no live selection, only an explicit effort in the header is portable.
await checkModel({ session: recordedSession }, undefined, liveModel)
const autoSession = { ...session, requestHeader: () => ({ config: liveModel, adapterDefaults: { reasoningEffort: true } }) }
await checkModel({ session: autoSession }, undefined, route)

// Never queue a default-effort request when a selected effort cannot be applied.
const beforeRejection = promptedRequest
const unsupported = { session, model: { current: () => ({ ...route, reasoningEffort: 'unsupported' }) } }
await assert.rejects(() => checkModel(unsupported, undefined, route), /unsupported effort/)
assert.equal(promptedRequest, beforeRejection)

// DSH's controller also persists the profile default. Use it only as a fallback.
assert.equal(defaultWrites, 0, 'handoff should only select the model on the new Agent')
const { resolveAgent } = ctx.sessionController
delete ctx.sessionController.resolveAgent
await checkModel(modelAgent, targetModel, liveModel)
ctx.sessionController.resolveAgent = resolveAgent
delete ctx.sessionController.selectModel

// Existing callbacks must see edits without a new apply() or a Session event.
{
  assert.equal(projection.wire.view(state).level, 'recommended')
  updateSettings({ turnsSoft: 25, stepsSoft: 700, handoffPrompt: 'Continue at {step}', autoOpenNewSession: false })
  const view = projection.wire.view(state)
  assert.equal(view.level, 'watch')
  assert.equal(view.handoffPrompt, 'Continue at {step}')
  assert.equal(view.autoOpenNewSession, false)
  assert.match(policySection.text(), /recommended at turn 25, step 700/)
  assert.match(pressureContext.text({ agent: { session } }), /level: watch/)

  updateSettings({ autoHandoff: false, language: 'en', handoffDir: 'custom', transcript: false, subagents: 'off', concludeTurn: false })
  assert.match(policySection.text(), /autoHandoff: false/)
  assert.match(pressureContext.text({ agent: { session } }), /autoHandoff: false/)
  assert.match(command.input.hint, /instruction/)
  const manual = await tool.execute(
    { goal: 'Ship it', summary: 'manual handoff', remaining: ['test'], decisions: ['  '], nextPrompt: 'continue', forceNew: true },
    { agent: { session }, signal: new AbortController().signal, concludeTurn: () => assert.fail('concludeTurn disabled') },
  )
  assert.equal(dirname(manual.handoffPath), join(temp, 'custom'))
  assert.equal(manual.transcriptPath, null)
  assert.equal(manual.subagents.available, false)
  assert.match(promptedRequest.content[0].text, /Incomplete handoff/)
  assert.match(promptedRequest.content[0].text, /Transcript disabled/)
  assert.doesNotMatch(promptedRequest.content[0].text, /Proceed directly|Transcript export failed/)

  const action = 'Verify the release build.'
  const constraint = 'No changes to ' + 'protected/'.repeat(500) + 'config.'
  const complete = { goal: 'Release v2', summary: 'Build ready', remaining: [action], decisions: [constraint], nextPrompt: action, forceNew: true }
  updateSettings({ transcript: true, subagents: 'keep' })
  const before = interrupted.length
  const kept = await tool.execute(complete, { agent: { session }, signal: new AbortController().signal })
  const english = promptedRequest.content[0].text
  assert.match(english, /Task to continue:/)
  assert.match(english, /Proceed directly/)
  assert.doesNotMatch(english, /Read the handoff document first|Briefly confirm|Incomplete handoff/i)
  assert.equal(english.split(action).length, 2, 'identical first action and nextPrompt appear once')
  assert.ok(english.includes(constraint), 'long constraints survive the compact prompt')
  assert.match(english, /may be truncated/)
  assert.match(await readFile(kept.handoffPath, 'utf8'), /^## Transcript$/m)
  assert.equal(interrupted.length, before, 'keep does not interrupt running descendants')
  assert.match(english, /do not duplicate/i)
  assert.match(english, /Refactor the parser module\./)

  updateSettings({ language: 'zh', subagentMaxItems: 0 })
  const brokenLog = { ...session, async readEvents() { throw new Error('log unavailable') } }
  const limited = await tool.execute(complete, { agent: { session: brokenLog }, signal: new AbortController().signal })
  assert.equal(limited.transcriptPath, null)
  assert.equal(limited.subagents.omitted, 3)
  assert.match(promptedRequest.content[0].text, /转录导出失败 \(readEvents\)/)
  assert.match(promptedRequest.content[0].text, /grandchild.*nested work/)
  assert.match(promptedRequest.content[0].text, /未列出/)
  assert.doesNotMatch(promptedRequest.content[0].text, /全部完成|转录已关闭/)
  updateSettings(defaults)
  assert.equal(policySection.text(), policy)
  assert.match(command.input.hint, /续接指令/)
}

// Disabling all thresholds retains statistics and allows manual /handoff.
updateSettings({ turnsEnabled: false, stepsEnabled: false, contextEnabled: false })
const allOff = projection.wire.view(state)
assert.equal(allOff.level, 'low')
assert.deepEqual(allOff.metrics.map(m => m.value), [state.turn, state.step, state.lastInputTokens / state.contextWindow])
assert.ok(allOff.metrics.every(m => m.enabled === false && m.level === 'low'))
assert.doesNotMatch(pressureContext.text({ agent: { session } }), /signals:|handoff: (?:recommended|urgent)|recommended at/)
assert.doesNotMatch(policySection.text(), /recommended at/)
const archives = []
ctx.workspaceRegistry.archiveSession = async (...args) => { archives.push(args) }
const session2 = {
  id: 'old-session-2',
  header: { ...session.header },
  snapshotEvents: () => session.snapshotEvents(),
}
const commandResult = await command.handler({
  agent: { session: session2, status: 'idle' },
  rawInput: 'deepseek/deepseek-chat Continue the plugin work',
  signal: new AbortController().signal,
})
assert.equal(commandResult.kind, 'success', commandResult.text)
updateSettings(defaults)
assert.ok(projection.wire.view(state).metrics.every(m => m.enabled === true))
assert.match(commandResult.text, /Handoff complete/)
assert.match(promptedRequest.content[0].text, /Continue the plugin work/)
assert.match(promptedRequest.content[0].text, /信息不足/)
assert.doesNotMatch(promptedRequest.content[0].text, /直接推进/)
await setImmediate()
assert.deepEqual(archives.splice(0), [[session2.id]], 'idle legacy Host: archive only the source, without stopActivity')
const subagentCommand = await command.handler({
  agent: { session: { ...session2, id: 'child-1', header: { ...session2.header, origin: 'subagent' } } },
  rawInput: '',
  signal: new AbortController().signal,
})
assert.equal(subagentCommand.kind, 'error')
assert.match(subagentCommand.text, /subagent/)

// Only an accepted continuation earns an archive. The tool must return before
// the source Agent can go idle, or the two would wait for each other forever.
{
  subagentAvailable = false
  const agent = { session: { ...session, id: 'archive-source' }, status: 'idle' }
  const handoff = (forceNew = false) => tool.execute(
    { summary: 'archive', nextPrompt: 'continue', forceNew },
    { agent, signal: new AbortController().signal, concludeTurn() {} },
  )
  const { create, prompt } = ctx.sessionController
  ctx.sessionController.create = async () => { throw new Error('create failed') }
  await assert.rejects(handoff(), /create failed/)
  ctx.sessionController.create = create
  ctx.sessionController.prompt = async () => { throw new Error('prompt refused') }
  await assert.rejects(handoff(), /prompt refused/)
  ctx.sessionController.prompt = async () => ({ accepted: false })
  await assert.rejects(handoff(), /continuation prompt was rejected/)
  ctx.sessionController.prompt = prompt
  await setImmediate()
  assert.deepEqual(archives, [])

  let releaseIdle
  agent.status = 'running'
  agent.whenIdle = () => new Promise(resolve => { releaseIdle = resolve })
  assert.equal((await handoff()).status, 'created', 'a rejected prompt must not leave a reusable handoff')
  assert.match(promptedRequest.content[0].text, /未能读取子智能体列表/)
  assert.doesNotMatch(promptedRequest.content[0].text, /全部完成/)
  assert.deepEqual(archives, [])
  agent.status = 'idle'
  releaseIdle()
  await setImmediate()
  assert.deepEqual(archives.splice(0), [[agent.session.id]])

  // Neither activity during creation nor an input arriving after queue acceptance
  // may be silently hidden by automatic archiving.
  const lateEvents = []
  agent.session.seq = 0
  agent.session.readEvents = async (from = 0, to) => lateEvents.slice(from, to)
  const addInput = () => {
    lateEvents.push({ type: 'agent/inbox/spliced', data: { inserted: [{ role: 'user' }] } })
    agent.session.seq = lateEvents.length
  }
  agent.status = 'running'
  await handoff(true)
  addInput()
  agent.status = 'idle'
  releaseIdle()
  await setImmediate()
  assert.deepEqual(archives, [])
  ctx.sessionController.create = req => { addInput(); return create(req) }
  const stale = await handoff(true)
  ctx.sessionController.create = create
  assert.equal(stale.sourceChanged, true)
  assert.match(promptedRequest.content[0].text, /快照后原会话有变动/)
  assert.match(await readFile(stale.handoffPath, 'utf8'), /快照后原会话有变动/)
  assert.deepEqual(archives, [])
  delete agent.session.seq
  delete agent.session.readEvents

  releaseIdle = undefined
  agent.status = 'running'
  assert.equal((await handoff(true)).status, 'created')
  updateSettings({ autoArchiveOldSession: false })
  agent.status = 'idle'
  releaseIdle()
  await setImmediate()
  assert.deepEqual(archives, [], 'disabling archive while waiting cancels it')

  delete agent.whenIdle
  assert.equal((await handoff(true)).status, 'created')
  updateSettings({ autoArchiveOldSession: true })
  assert.equal((await handoff()).status, 'reused')
  agent.status = 'running'
  assert.equal((await handoff(true)).status, 'created')
  await setImmediate()
  assert.deepEqual(archives, [], 'no archive on reuse, when disabled, or on a busy legacy Host')

  agent.status = 'idle'
  ctx.workspaceRegistry.archiveSession = async (...args) => {
    archives.push(args)
    throw new Error('archive refused')
  }
  assert.equal((await handoff(true)).status, 'created')
  await setImmediate()
  assert.deepEqual(archives, [[agent.session.id]])
  delete ctx.workspaceRegistry.archiveSession
}

// DSH 0.4: directory, workspace membership and the recorded preset can all
// differ from the values at Session creation. Two workspaces may share a root.
{
  const cwd = join(temp, 'checkout')
  const source = {
    ...session, id: 'continued',
    async readEvents() {
      return [{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Current log' }] } }]
    },
  }
  const owner = {
    id: 'owner', defaultEnvironmentId: 'env-owner',
    async attachSession(id) { workspaceMembers.get(this.id).push(id) },
  }
  workspaces.push({ id: 'other', defaultEnvironmentId: 'env-other' }, owner)
  workspaceMembers.set(owner.id, [source.id])
  const roots = new Map(workspaces.map(ws => [ws.defaultEnvironmentId, cwd]))
  ctx.workspaceRegistry.environments = { mainDirectory: id => roots.get(id) }
  ctx.workspaceRegistry.resolveBySession = id => workspaces.find(ws => workspaceMembers.get(ws.id)?.includes(id))
  ctx.workingDirectory = { get: () => cwd }
  ctx.agentPresets = { presetForSession: () => 'standard' }
  const handoff = (options = {}) => tool.execute(
    { summary: 'continue', nextPrompt: 'continue', ...options },
    { agent: { session: source }, signal: new AbortController().signal, concludeTurn() {} },
  )
  const first = await handoff()
  assert.deepEqual(createdRequest, { workspaceId: owner.id, agentPreset: 'standard' })
  assert.equal(dirname(first.handoffPath), join(cwd, '.dsh', 'handoffs'))
  assert.match(await readFile(first.handoffPath, 'utf8'), /- Agent 预设: `standard`/)
  assert.match(await readFile(first.transcriptPath, 'utf8'), /Current log/)
  assert.equal((await handoff()).status, 'reused')

  // Changing the main directory must not move ongoing work to the new root.
  roots.set(owner.defaultEnvironmentId, temp)
  const moved = await handoff({ agentPreset: 'ptc', forceNew: true })
  assert.deepEqual(createdRequest, { cwd, agentPreset: 'ptc' })
  assert.equal(ctx.workspaceRegistry.resolveBySession(moved.newSessionId), owner)

  // Ungrouped Sessions must neither pick a workspace by path nor reuse a
  // successor from another workspace. Their own successors are reusable.
  workspaceMembers.get(owner.id).shift()
  const ungrouped = await handoff()
  assert.equal(ungrouped.status, 'created')
  assert.deepEqual(createdRequest, { cwd, agentPreset: 'standard' })
  assert.equal(ctx.workspaceRegistry.resolveBySession(ungrouped.newSessionId), undefined)
  assert.equal((await handoff()).newSessionId, ungrouped.newSessionId)
}

// A later assignment replaces the first completed one. An image is not progress text.
{
  subagentAvailable = true
  updateSettings({ subagentMaxItems: 0, subagents: 'keep', transcript: false, autoArchiveOldSession: false })
  subagentLogs['child-done'].push(
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'user/message', data: { source: { kind: 'agent-message', senderSessionId: session.id }, content: [{ type: 'text', text: 'Second assignment' }] } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'image', attachment: { name: 'plot.png' } }] } } },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
  )
  const exec = { agent: { session }, signal: new AbortController().signal, concludeTurn() {} }
  const args = { summary: 'Quoted example:\n## 转录\n\n`wrong.transcript.md`', nextPrompt: 'next' }
  const fresh = await tool.execute({ ...args, forceNew: true }, exec)
  assert.match(promptedRequest.content[0].text, /child-done.*Second assignment/)
  assert.doesNotMatch(promptedRequest.content[0].text, /Write the CHANGELOG/)
  const cached = await tool.execute(args, exec)
  assert.equal(cached.status, 'reused')
  assert.equal(cached.handoffPath, fresh.handoffPath)
  assert.equal(cached.transcriptPath, null)
  ctx.sessionProjections.getProjections = () => ({ values: {
    goal: { goal: { objective: 'Offline inventory', phase: 'active' } },
    agentTeam: { tasks: [{ id: 'old-handle', subject: 'Reconcile rows', status: 'pending', blockedBy: [] }] },
  } })
  const manual = await command.handler({ agent: { session: { ...session, id: 'manual-recovery' } },
    rawInput: '', signal: new AbortController().signal })
  assert.equal(manual.kind, 'success')
  assert.match(promptedRequest.content[0].text, /信息不足[\s\S]*Offline inventory[\s\S]*Reconcile rows/)
  assert.doesNotMatch(promptedRequest.content[0].text, /old-handle|直接推进|Please ship the handoff plugin/)
}

for (const dispose of cleanup.reverse()) dispose?.()
await rm(temp, { recursive: true, force: true })
console.log('selftest: ok')

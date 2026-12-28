import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, Config } from './index.js'

const temp = await mkdtemp(join(tmpdir(), 'session-handoff-test-'))
const cleanup = []

let projection
let tool
let command
const selectedModels = []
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
const intervalDelays = []
const originalSetInterval = globalThis.setInterval
globalThis.setInterval = (fn, delay, ...args) => {
  intervalDelays.push(delay)
  return originalSetInterval(fn, delay, ...args)
}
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
// unfinished, and a grandchild that must not get its own handoff entry.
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
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Run the benchmark suite.' }] } },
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
    list: () => workspaces.map((workspace) => {
      const view = {
        id: workspace.id,
        sessionIds: [...(workspaceMembers.get(workspace.id) ?? [])],
        ...(typeof workspace.attachSession === 'function' ? { attachSession: workspace.attachSession } : {}),
      }
      if (typeof workspace.defaultEnvironmentId === 'string') view.defaultEnvironmentId = workspace.defaultEnvironmentId
      if (typeof workspace.path === 'string') view.path = workspace.path
      return view
    }),
    environments: {
      mainDirectory(environmentId) {
        const workspace = workspaces.find((item) => item.defaultEnvironmentId === environmentId)
        if (workspace === undefined || typeof workspace.root !== 'string') {
          throw new Error(`environment directory "${environmentId}" not found`)
        }
        return workspace.root
      },
    },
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
      return { session: { id: sessionId }, inheritedEventCount: 0, events: subagentLogs[sessionId] ?? [] }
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
              selectedModels.push({ sessionId, ...selection })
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
      command = definition
      return () => {}
    },
  },
  llm: {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
    async listModels(provider) {
      return provider === 'deepseek'
        ? [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }]
        : []
    },
  },
}

await apply(ctx, {})
assert.ok(projection, 'projection registered')
assert.ok(intervalDelays.includes(300000), 'default model catalog refresh interval is 300000ms')
assert.ok(tool, 'tool registered')
assert.ok(command, 'handoff command registered')
assert.equal(command.name, 'handoff')
assert.ok(policySection, 'policy section registered')
assert.ok(pressureContext, 'pressure context registered')
assert.equal(tool.name, 'session_handoff')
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
  contextWindow: 4000000,
  lastInputTokens: 1200000,
  lastCacheHit: 1,
})
assert.equal(tokenView.tokenLevel, 'recommended')
assert.equal(tokenView.ratioLevel, 'low')
assert.equal(tokenView.level, 'recommended')
assert.equal(tokenView.tokenCount, 1200000)
assert.equal(tokenView.percentDisplay, 'auto')
assert.equal(tokenView.showTurns, true)
assert.equal(tokenView.showSteps, true)
assert.equal(tokenView.showContext, true)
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
    summary: 'Host half is implemented; install and integration verification remain.',
    completed: ['Registered projection, policy section, context block, and tool.'],
    remaining: ['Install the bundle.', 'Run an end-to-end handoff in the desktop app.'],
    decisions: ['Host-only; no Client half in v1.'],
    files: ['index.js` with a backtick inside', 'cordis.patch.yml'],
    verification: ['node --check index.js'],
    nextPrompt: 'Install the bundle, then start a session and call session_handoff.\n\n```bash\nnode selftest.mjs\n```',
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
assert.equal(result.newSessionId, 'new-session-1')
assert.ok(result.transcriptPath, 'transcript sidecar path returned')
assert.equal(concluded, true)
assert.equal(createdRequest.cwd, temp)
assert.equal(createdRequest.agentPreset, 'desktop')
assert.equal(promptedRequest.sessionId, 'new-session-1')
assert.equal(promptedRequest.mode, 'queue')
assert.ok(promptedRequest.requestId)
assert.deepEqual(renamedRequests[0], { sessionId: 'new-session-1', title: '培训、干部模块开发（续 1）' })
assert.match(promptedRequest.content[0].text, /接手任务：培训、干部模块开发（续 1）/)
assert.match(promptedRequest.content[0].text, /请先阅读交接文档/)
assert.match(promptedRequest.content[0].text, /完整转录/)
assert.match(promptedRequest.content[0].text, /Install the bundle/)

const markdown = await readFile(result.handoffPath, 'utf8')
assert.match(markdown, /# 会话交接文档/)
assert.match(markdown, /轮次 \/ 步数: 22 \/ 677/)
assert.match(markdown, /## 已完成/)
assert.match(markdown, /## 继续指令/)
assert.match(markdown, /## 完整转录/)
assert.match(markdown, /````text/, 'fence grows past inner backticks')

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
assert.doesNotMatch(markdown, /nested work that belongs to its parent/)
assert.equal(interrupted.length, 2, 'both running descendants were interrupted')
assert.deepEqual(interrupted.map((entry) => entry.id).sort(), ['child-running', 'grandchild'])
assert.equal(interrupted[0].authority.kind, 'ancestor')

const continuationText = promptedRequest.content[0].text
assert.match(continuationText, /## 子智能体接手/)
assert.match(continuationText, /你接替旧会话里一个尚未完成的子智能体任务/)
assert.match(continuationText, /Refactor the parser module\./)
assert.match(continuationText, /Run the benchmark suite\./)
assert.doesNotMatch(continuationText, /Write the CHANGELOG entry\./, 'completed subagent is not handed over')

const transcript = await readFile(result.transcriptPath, 'utf8')
assert.match(transcript, /Please ship the handoff plugin/)
assert.match(transcript, /Installing the bundle now/)
assert.match(transcript, /selftest: ok/)

// The same old Session is idempotent while the recorded Session is durable.
const again = await tool.execute(
  { summary: 'again', nextPrompt: 'again' },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(again.status, 'reused')
assert.equal(again.newSessionId, 'new-session-1')
assert.deepEqual(again.subagents, { available: false, total: 0, running: 0, interrupted: 0, takeover: 0, omitted: 0 })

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
subagentReadFails = true
const unreadable = await tool.execute(
  { summary: 'unreadable subagent', nextPrompt: 'unreadable subagent', forceNew: true },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(unreadable.status, 'created')
assert.match(await readFile(unreadable.handoffPath, 'utf8'), /## 子智能体/)
subagentReadFails = false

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
assert.match(nestedCwd.message, /refused to attach/)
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

// DSH 0.4 workspaces no longer expose `path`; the directory comes from the
// default environment. A Session started in a subdirectory is now attachable,
// so the successor must be grouped with its workspace.
workspaces.push({
  id: 'ws-v4-sub',
  defaultEnvironmentId: 'env-v4-sub',
  root: join(temp, '..'),
  async attachSession(sessionId) {
    const members = workspaceMembers.get('ws-v4-sub') ?? []
    if (!members.includes(sessionId)) members.push(sessionId)
    workspaceMembers.set('ws-v4-sub', members)
  },
})
const v4Nested = await tool.execute(
  { summary: 'v4 nested cwd', nextPrompt: 'v4 nested cwd', forceNew: true },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(v4Nested.status, 'created')
assert.equal(createdRequest.workspaceId, undefined)
assert.equal(createdRequest.cwd, temp)
assert.ok(workspaceMembers.get('ws-v4-sub')?.includes(v4Nested.newSessionId), 'DSH 0.4 attach groups the successor')
assert.doesNotMatch(v4Nested.message, /Workspace:/)
const v4Reuse = await tool.execute(
  { summary: 'v4 reuse', nextPrompt: 'v4 reuse' },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(v4Reuse.status, 'reused')
assert.equal(v4Reuse.newSessionId, v4Nested.newSessionId)
workspaces.pop()

// When the Session runs in the workspace's main directory, create directly by
// workspaceId (no cwd/attach step) using the environment-resolved directory.
workspaces.push({ id: 'ws-v4-exact', defaultEnvironmentId: 'env-v4-exact', root: temp })
const v4Exact = await tool.execute(
  { summary: 'v4 exact cwd', nextPrompt: 'v4 exact cwd', forceNew: true },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(v4Exact.status, 'created')
assert.equal(createdRequest.workspaceId, 'ws-v4-exact')
assert.equal(createdRequest.cwd, undefined)
assert.ok(workspaceMembers.get('ws-v4-exact')?.includes(v4Exact.newSessionId))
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
  await apply(legacy, {})
  assert.ok(legacyPressure, 'legacy pressure context registered')
  const legacyText = legacyPressure.text({ agent: { session } })
  assert.match(legacyText, /<session-pressure /)
  assert.match(legacyText, /turn="22"/)
  assert.match(legacyText, /step="677"/)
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
const withModel = await tool.execute(
  { summary: 'modeled', nextPrompt: 'modeled', model: 'deepseek/deepseek-chat', forceNew: true },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(withModel.status, 'created')
assert.equal(withModel.model, 'deepseek/deepseek-chat')
assert.ok(selectedModels.some((entry) =>
  entry.sessionId === withModel.newSessionId && entry.provider === 'deepseek' && entry.model === 'deepseek-chat'))
const modelDoc = await readFile(withModel.handoffPath, 'utf8')
assert.match(modelDoc, /模型: `deepseek\/deepseek-chat`/)
await assert.rejects(
  () => tool.execute(
    { summary: 'bad model', nextPrompt: 'bad model', model: 'nope/missing', forceNew: true },
    { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
  ),
  /Unknown model provider/,
)

// Without an explicit model, the fresh Session inherits the initiating agent's
// live model selection (including reasoning effort) instead of the default.
const inherited = await tool.execute(
  { summary: 'inherited model', nextPrompt: 'inherited model', forceNew: true },
  {
    agent: {
      session,
      model: { current: () => ({ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' }) },
    },
    signal: new AbortController().signal,
    concludeTurn() {},
  },
)
assert.equal(inherited.status, 'created')
assert.equal(inherited.model, 'deepseek/deepseek-chat')
assert.match(inherited.message, /- Model: inherited deepseek\/deepseek-chat/)
assert.ok(selectedModels.some((entry) =>
  entry.sessionId === inherited.newSessionId
  && entry.provider === 'deepseek'
  && entry.model === 'deepseek-chat'
  && entry.reasoningEffort === 'high'))

// /handoff: immediate handoff from a command, optional provider/model and
// continuation instruction.
const session2 = {
  id: 'old-session-2',
  header: { ...session.header },
  snapshotEvents: () => session.snapshotEvents(),
}
const commandResult = await command.handler({
  agent: { session: session2 },
  rawInput: 'deepseek/deepseek-chat Continue the plugin work',
  signal: new AbortController().signal,
})
assert.equal(commandResult.kind, 'success', commandResult.text)
assert.match(commandResult.text, /Handoff complete/)
assert.match(promptedRequest.content[0].text, /Continue the plugin work/)
const subagentCommand = await command.handler({
  agent: { session: { ...session2, id: 'child-1', header: { ...session2.header, origin: 'subagent' } } },
  rawInput: '',
  signal: new AbortController().signal,
})
assert.equal(subagentCommand.kind, 'error')
assert.match(subagentCommand.text, /subagent/)

// Display switches are exposed through the projection, and modelRefreshMs: 0
// keeps the startup read while opting out of periodic catalog polling.
{
  const customDelays = []
  const previousSetInterval = globalThis.setInterval
  globalThis.setInterval = (fn, delay, ...args) => {
    customDelays.push(delay)
    return previousSetInterval(fn, delay, ...args)
  }
  let customProjection
  const customDisposers = []
  const custom = {
    effect(setup) {
      const dispose = setup()
      customDisposers.push(dispose)
      return dispose
    },
    logger: { warn() {} },
    sessionProjections: {
      register(definition) {
        customProjection = definition
        return Promise.resolve({ async dispose() {} })
      },
    },
    systemPrompt: {
      section() { return () => {} },
      context() { return () => {} },
    },
    tools: { register() { return () => {} } },
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      async listModels() { return [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] },
    },
  }
  try {
    await apply(custom, {
      modelRefreshMs: 0,
      percentDisplay: 'never',
      showTurns: false,
      showSteps: false,
      showContext: false,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(customDelays.length, 0, 'modelRefreshMs 0 must not install a model polling interval')
    const customView = customProjection.wire.view(state)
    assert.equal(customView.percentDisplay, 'never')
    assert.equal(customView.showTurns, false)
    assert.equal(customView.showSteps, false)
    assert.equal(customView.showContext, false)
    assert.ok(Array.isArray(customView.models))
    assert.ok(customView.models.some((row) => row.id === 'deepseek/deepseek-chat'))
  } finally {
    globalThis.setInterval = previousSetInterval
    for (const dispose of customDisposers.reverse()) dispose?.()
  }
}

// Thresholds are editable in the DSH plugin page (volatile schema fields), and
// a volatile update must change the live health verdict and model instructions
// without restarting the plugin.
{
  const defaults = Config({})
  for (const key of ['turnsWatch', 'turnsSoft', 'turnsUrgent', 'stepsWatch', 'stepsSoft', 'stepsUrgent', 'contextWatch', 'contextSoft', 'contextUrgent', 'contextTokensWatch', 'contextTokensSoft', 'contextTokensUrgent', 'coldCacheBoost']) {
    assert.equal(typeof defaults[key]?.get, 'function', `${key} must be a volatile config field`)
    assert.equal(Config.dict[key].meta.volatile, true)
  }
  assert.equal(defaults.turnsSoft.get(), 20)
  assert.equal(defaults.stepsSoft.get(), 500)
  assert.equal(defaults.contextTokensWatch.get(), 480000)
  assert.equal(defaults.contextTokensSoft.get(), 1000000)
  assert.equal(defaults.contextTokensUrgent.get(), 1600000)
  assert.ok(Config.dict.turnsSoft.meta.description.includes('50'))
  const parsed = Config({ turnsSoft: 50, turnsUrgent: 60, stepsSoft: 1000, stepsUrgent: 1200, keepMe: 'yes' })
  assert.equal(parsed.turnsSoft.get(), 50)
  assert.equal(parsed.keepMe, 'yes')
  assert.throws(() => Config({ turnsWatch: -1 }))
  const minimums = Config({ turnsSoft: 5, turnsUrgent: 10, stepsSoft: 100, stepsUrgent: 200 })
  assert.equal(minimums.turnsSoft.get(), 5, 'the schema stores fields independently; apply() orders them')

  const resolved = Config({ turnsSoft: 50, turnsUrgent: 60, stepsSoft: 1000, stepsUrgent: 1200 })
  const listeners = new Map()
  let liveProjection
  let livePolicy
  const liveDisposers = []
  const live = {
    on(name, callback) { listeners.set(name, callback); return () => listeners.delete(name) },
    effect(setup) { const dispose = setup(); liveDisposers.push(dispose); return dispose },
    logger: { warn() {} },
    sessionProjections: { register(definition) { liveProjection = definition; return Promise.resolve({ async dispose() {} }) } },
    systemPrompt: {
      section(section) { livePolicy = section; return () => {} },
      context() { return () => {} },
    },
    tools: { register() { return () => {} } },
  }
  const disposed = await apply(live, resolved)
  const youthful = { ...state, turn: 22, step: 677, handoffPending: [], handoffSucceeded: false }
  const before = liveProjection.wire.view(youthful)
  assert.equal(before.level, 'watch', '22 turns / 677 steps is only a watch when suggested at 50 / 1000')
  assert.equal(before.metrics.find((row) => row.id === 'turns').level, 'watch')
  assert.equal(before.metrics.find((row) => row.id === 'steps').level, 'watch')
  assert.equal(before.metrics.find((row) => row.id === 'turns').soft, 50)
  assert.equal(before.metrics.find((row) => row.id === 'steps').soft, 1000)
  assert.match(livePolicy.text(), /recommended at turn 50, step 1000/)
  // Simulate a volatile form edit: update the refs in place, then emit.
  const writes = Object.getOwnPropertySymbols(resolved.turnsSoft).filter((key) => String(key).includes('volatile.write'))
  assert.equal(writes.length, 1)
  resolved.turnsSoft[writes[0]](35)
  resolved.turnsUrgent[writes[0]](40)
  resolved.stepsSoft[writes[0]](400)
  resolved.stepsUrgent[writes[0]](800)
  assert.equal(typeof listeners.get('loader/volatile-update'), 'function')
  listeners.get('loader/volatile-update')()
  const after = liveProjection.wire.view(youthful)
  assert.equal(after.metrics.find((row) => row.id === 'turns').level, 'watch', '35 turns still only reaches the watch threshold')
  assert.equal(after.metrics.find((row) => row.id === 'steps').level, 'recommended', '677 steps reaches the edited suggested threshold of 400')
  assert.equal(after.level, 'recommended')
  assert.equal(after.metrics.find((row) => row.id === 'steps').soft, 400)
  assert.match(livePolicy.text(), /recommended at turn 35, step 400/)
  for (const dispose of liveDisposers.reverse()) dispose?.()
  disposed?.()
}

for (const dispose of cleanup.reverse()) dispose?.()
await rm(temp, { recursive: true, force: true })
console.log('selftest: ok')

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from './index.js'

const temp = await mkdtemp(join(tmpdir(), 'session-handoff-test-'))
const cleanup = []

let projection
let tool
let pressureContext
let policySection
let concluded = false
// Every ctx.logger.warn the main fixture hears, so a test can assert that a
// degraded path warns instead of failing hard.
const warnings = []
let createdRequest
let promptedRequest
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
  logger: { warn(line) { warnings.push(String(line)) } },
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
      return { session: { id: sessionId }, inheritedEventCount: 0, events: subagentLogs[sessionId] ?? [] }
    },
  },
  sessionPersistence: {
    async stat(sessionId) {
      return persistedSessions.has(sessionId) ? { header: { id: sessionId }, revision: 'r1' } : undefined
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
      return { agent: { id: sessionId } }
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
  },
}

await apply(ctx, {})
assert.ok(projection, 'projection registered')
assert.ok(tool, 'tool registered')
assert.ok(policySection, 'policy section registered')
assert.ok(pressureContext, 'pressure context registered')
assert.equal(tool.name, 'session_handoff')
// The model argument is offered even with no configured roster: the roster now
// comes from the live model catalog, so the schema states the contract instead of
// enumerating pairs it cannot see yet.
const liveModelParam = tool.parameters.properties.model
assert.ok(liveModelParam, 'model parameter offered with no configured roster')
assert.deepEqual(liveModelParam.required, ['provider', 'model'])
assert.equal(liveModelParam.additionalProperties, false)
assert.match(liveModelParam.description, /provider\/model pair the panel offered/)
assert.ok(!/demo-local|demo-small|demo-big|demo-cloud/.test(liveModelParam.description), 'nothing machine-specific in the schema')
// This fixture exposes neither modelController nor settings, so the panel has to
// be told the truth: a fallback roster and the reason it is not a live catalog.
assert.deepEqual(projection.wire.view(state).models, [
  { provider: 'deepseek', model: 'deepseek-chat', label: 'deepseek/deepseek-chat' },
], 'the fallback roster is shown when no catalog is reachable')
assert.equal(projection.wire.view(state).modelSource, 'fallback')
assert.match(
  JSON.stringify(projection.wire.view(state).modelFailures),
  /this DSH build exposes no model catalog/,
  'the panel is told where the rows came from',
)
assert.equal(projection.wire.view(state).autoHandoff, true, 'no live value yet: the activation value stands')
assert.equal(projection.wire.view(state).autoHandoffSource, 'config')
assert.match(projection.wire.view(state).autoHandoffError, /no settings service/)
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

// A policy section may be a factory; the plugin uses one so the wording follows
// the live autoHandoff value. Read it through whichever shape the Host accepted.
const policyText = () => (typeof policySection.text === 'function' ? policySection.text({}) : policySection.text)
const policy = policyText()
assert.match(policy, /session_handoff/)
assert.match(policy, /recommended at turn 20/)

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
const forced = await tool.execute(
  { summary: 'forced', nextPrompt: 'forced', forceNew: true },
  { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
)
assert.equal(forced.status, 'created')
assert.equal(forced.newSessionId, 'new-session-2')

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
assert.match(nestedCwd.message, /subdirectory/)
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
  await apply(legacy, {})
  assert.ok(legacyPressure, 'legacy pressure context registered')
  const legacyText = legacyPressure.text({ agent: { session } })
  assert.match(legacyText, /<session-pressure /)
  assert.match(legacyText, /turn="22"/)
  assert.match(legacyText, /step="677"/)
  assert.ok(registryReads > 0, 'legacy registry stateOf was read')
}

// Configuration variant: autoHandoff: false keeps the pressure hint but tells
// the model never to start a handoff on its own.
{
  let variantPressure
  let variantPolicy
  const variant = {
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
        return Promise.resolve({
          stateOf() {
            return state
          },
          readerFor() {
            return () => state
          },
          async dispose() {},
        })
      },
    },
    systemPrompt: {
      section(section) {
        variantPolicy = section
        return () => {}
      },
      context(context) {
        variantPressure = context
        return () => {}
      },
    },
    tools: {
      register() {
        return () => {}
      },
    },
  }
  await apply(variant, { autoHandoff: false })
  assert.ok(variantPressure, 'variant pressure context registered')
  const variantText = variantPressure.text({ agent: { session } })
  assert.match(variantText, /automatic handoff is disabled/)
  assert.ok(!/handoff: recommended/.test(variantText), 'no automatic handoff instruction')
  assert.ok(variantPolicy, 'variant policy section registered')
  const variantPolicyText = typeof variantPolicy.text === 'function' ? variantPolicy.text({}) : variantPolicy.text
  assert.match(variantPolicyText, /never call `session_handoff` on your own/)
}

// Configuration variant: handoffModels drives the projection roster, the tool
// schema, and the model argument. Garbage rows are dropped instead of half-accepted,
// and a model the operator did not declare is refused before any Session is made.
{
  let rosterTool
  let rosterProjection
  const rosterWarnings = []
  const modelSelections = []
  const roster = {
    effect(setup) {
      const disposer = setup()
      cleanup.push(disposer)
      return disposer
    },
    logger: { warn(line) { rosterWarnings.push(String(line)) } },
    sessionProjections: {
      register(definition) {
        rosterProjection = definition
        return Promise.resolve({
          stateOf() {
            return state
          },
          readerFor() {
            return () => state
          },
          async dispose() {},
        })
      },
    },
    systemPrompt: {
      section() { return () => {} },
      context() { return () => {} },
    },
    tools: {
      register(definition) {
        rosterTool = definition
        return () => {}
      },
    },
    agents: { currentInitiator: () => undefined },
    sessionController: {
      async create() {
        return { sessionId: 'roster-session-1' }
      },
      async prompt() {
        return { accepted: true }
      },
      async selectModel(request) {
        modelSelections.push(request)
        return { accepted: true }
      },
    },
    get(name) {
      if (name === 'sessionProjections') return this.sessionProjections
      if (name === 'systemPrompt') return this.systemPrompt
      if (name === 'tools') return this.tools
      if (name === 'agents') return this.agents
      if (name === 'sessionController') return this.sessionController
      return undefined
    },
  }
  await apply(roster, {
    // A directory of its own: the plugin recovers earlier handoffs by scanning
    // the handoff directory, and the default directory still holds the handoff
    // the main fixture recorded for this same Session.
    handoffDir: join(temp, 'roster-handoffs'),
    handoffModels: [
      { provider: 'demo-local', model: 'demo-small', label: 'demo-small（demo）' },
      { provider: 'demo-local', model: 'demo-small' },
      { provider: 'demo-cloud', model: ' cloud-long ' },
      { provider: '', model: 'no-provider' },
      { model: 'missing-provider' },
      { provider: 'demo-unavailable' },
      'demo-local/demo-big',
      null,
      0,
    ],
  })
  const normalized = [
    { provider: 'demo-local', model: 'demo-small' },
    { provider: 'demo-cloud', model: 'cloud-long' },
  ]
  assert.ok(rosterTool, 'roster variant registered the tool')
  assert.ok(rosterProjection, 'roster variant registered the projection')
  // The projection exposes the normalized pairs, labelled for the picker. The
  // declared roster came from config, so it is the source the view reports.
  const rosterView = rosterProjection.wire.view(state)
  assert.deepEqual(rosterView.models, [
    { provider: 'demo-local', model: 'demo-small', label: 'demo-local/demo-small' },
    { provider: 'demo-cloud', model: 'cloud-long', label: 'demo-cloud/cloud-long' },
  ])
  assert.equal(rosterView.modelSource, 'config', 'a declared roster is reported as configured')
  // The model argument exists only because a roster was configured, and its
  // description names the allowed pairs.
  const modelParam = rosterTool.parameters.properties.model
  assert.ok(modelParam, 'model parameter offered when handoffModels is configured')
  assert.deepEqual(modelParam.required, ['provider', 'model'])
  assert.equal(modelParam.additionalProperties, false)
  assert.match(modelParam.description, /demo-local\/demo-small/)
  assert.match(modelParam.description, /demo-cloud\/cloud-long/)
  // A configured model switches the fresh Session onto it.
  const rostered = await rosterTool.execute(
    { summary: 'roster handoff', nextPrompt: 'roster handoff', model: { provider: 'demo-local', model: 'demo-small' } },
    { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
  )
  assert.equal(rostered.status, 'created')
  assert.deepEqual(modelSelections, [{ sessionId: 'roster-session-1', provider: 'demo-local', model: 'demo-small' }])
  // A pair outside the roster is refused, and nothing is switched.
  await assert.rejects(
    () => rosterTool.execute(
      { summary: 'invented model', nextPrompt: 'invented model', model: { provider: 'openai', model: 'gpt-4o' } },
      { agent: { session }, signal: new AbortController().signal, concludeTurn() {} },
    ),
    /model openai\/gpt-4o is not one of the configured handoffModels \(demo-local\/demo-small, demo-cloud\/cloud-long\)/,
  )
  assert.equal(modelSelections.length, 1, 'the rejected call attempted no model switch')
}

// Feature variant: the project name. A projectName argument names the fresh
// Session (through sessionController.rename) and leads the continuation prompt;
// without it the name is derived from the folder layout or from the summary, and
// the Host is never asked to rename a Session the user did not name.
{
  let nameTool
  const nameCreates = []
  const namePrompts = []
  const nameRenames = []
  const nameWarnings = []
  // A top-level Session whose cwd is whatever the case needs; the header carries
  // no parent, so the tool accepts it like any other handoff source.
  const named = (id, cwd) => ({
    id,
    header: { version: 1, createdAt: 1, cwd, isSeeded: false },
    snapshotEvents() {
      return []
    },
  })
  const execFor = (source) => ({
    agent: { session: source },
    signal: new AbortController().signal,
    concludeTurn() {},
  })
  const nameVariant = {
    effect(setup) {
      const disposer = setup()
      cleanup.push(disposer)
      return disposer
    },
    logger: { warn(line) { nameWarnings.push(String(line)) } },
    sessionProjections: {
      register() {
        return Promise.resolve({
          stateOf() {
            return state
          },
          readerFor() {
            return () => state
          },
          async dispose() {},
        })
      },
    },
    systemPrompt: {
      section() { return () => {} },
      context() { return () => {} },
    },
    tools: {
      register(definition) {
        nameTool = definition
        return () => {}
      },
    },
    agents: { currentInitiator: () => undefined },
    sessionController: {
      async create(request) {
        nameCreates.push(request)
        return { sessionId: 'named-session-1' }
      },
      async prompt(request) {
        namePrompts.push(request)
        return { accepted: true }
      },
      async rename(request) {
        nameRenames.push(request)
        return { accepted: true }
      },
    },
    get(name) {
      if (name === 'sessionProjections') return this.sessionProjections
      if (name === 'systemPrompt') return this.systemPrompt
      if (name === 'tools') return this.tools
      if (name === 'agents') return this.agents
      if (name === 'sessionController') return this.sessionController
      return undefined
    },
  }
  await apply(nameVariant, {
    // A directory of its own: the plugin recovers earlier handoffs by scanning
    // the handoff directory, and the default directory still holds the handoffs
    // the main fixture recorded.
    handoffDir: join(temp, 'project-name-handoffs'),
  })
  assert.ok(nameTool, 'project-name variant registered the tool')
  const firstLine = (request) => String(request.content[0].text).split('\n')[0]

  // A Session working in a project folder under a `workspaces` root is named by
  // that folder, and no rename is requested: the name only informs the prompt.
  const projectCwd = join(temp, 'workspaces', 'gatenet-v3')
  const fromFolder = await nameTool.execute(
    { summary: 'v3 的进度已经落库，待办见文档', nextPrompt: 'continue the v3 work' },
    execFor(named('named-folder-1', projectCwd)),
  )
  assert.equal(fromFolder.status, 'created')
  assert.equal(namePrompts.length, 1, 'the continuation prompt was sent')
  assert.equal(firstLine(namePrompts[0]), '你正在接手项目「gatenet-v3」的交接会话。')
  assert.equal(namePrompts[0].sessionId, 'named-session-1')
  assert.deepEqual(nameCreates[0], { cwd: projectCwd }, 'the fresh Session keeps the project cwd')
  assert.deepEqual(nameRenames, [], 'no rename without a projectName argument')

  // When the folder says nothing about the project, the summary names it instead.
  await nameTool.execute(
    { summary: '接着做项目「密钥本」的轮换流程', nextPrompt: 'continue the vault work' },
    execFor(named('named-summary-1', temp)),
  )
  assert.equal(firstLine(namePrompts[1]), '你正在接手项目「密钥本」的交接会话。')
  assert.deepEqual(nameRenames, [], 'a derived name never renames the Session')

  // A projectName argument wins over any derivation, is trimmed, and renames the
  // Session the Host just created - here a cwd whose own name is unusable.
  const explicit = await nameTool.execute(
    { summary: 'explicit handoff', nextPrompt: 'continue', projectName: '  密钥本 ' },
    execFor(named('named-explicit-1', join(temp, 'workspaces'))),
  )
  assert.equal(explicit.status, 'created')
  assert.equal(firstLine(namePrompts[2]), '你正在接手项目「密钥本」的交接会话。')
  assert.deepEqual(nameRenames, [{ sessionId: 'named-session-1', title: '密钥本' }], 'the trimmed name renames the new Session')
  assert.deepEqual(nameWarnings, [], 'the rename needed no warning')

  // A DSH build without sessionController.rename still hands off: the prompt
  // keeps the name, the title is simply left as the Host made it.
  delete nameVariant.sessionController.rename
  const namelessHost = await nameTool.execute(
    { summary: 'rename-less handoff', nextPrompt: 'continue', projectName: 'gatenet-v3' },
    execFor(named('named-noname-1', join(temp, 'workspaces', 'gatenet-v3'))),
  )
  assert.equal(namelessHost.status, 'created')
  assert.equal(nameRenames.length, 1, 'nothing was renamed on a build without rename')
  assert.equal(firstLine(namePrompts[3]), '你正在接手项目「gatenet-v3」的交接会话。')
  assert.deepEqual(nameWarnings, [], 'a missing rename service is not worth a warning')
}

// Shared fixture for the live-source variants: a Host that looks like the one the
// panel talks to (a model catalog plus a settings row) and the Session services a
// handoff needs. `services[name]` is what `serviceOf` finds, so a variant without
// a key exercises the absent-service path.
function liveCtx(label, services) {
  const ctx = {
    effect(setup) {
      const disposer = setup()
      cleanup.push(disposer)
      return disposer
    },
    logger: { warn(line) { ctx.warnings.push(String(line)) } },
    sessionProjections: {
      register(definition) {
        ctx.projection = definition
        return Promise.resolve({
          stateOf() {
            return state
          },
          readerFor() {
            return () => state
          },
          async dispose() {},
        })
      },
    },
    systemPrompt: {
      section(section) {
        ctx.policy = section
        return () => {}
      },
      context(context) {
        ctx.pressure = context
        return () => {}
      },
    },
    tools: {
      register(definition) {
        ctx.tool = definition
        return () => {}
      },
    },
    agents: { currentInitiator: () => undefined },
    sessionController: {
      async create() {
        return { sessionId: `${label}-session-1` }
      },
      async prompt(request) {
        ctx.prompts.push(request)
        return { accepted: true }
      },
      async selectModel(request) {
        ctx.selections.push(request)
        return { accepted: true }
      },
    },
    projection: undefined,
    policy: undefined,
    pressure: undefined,
    tool: undefined,
    warnings: [],
    prompts: [],
    selections: [],
    get(name) {
      if (name === 'sessionProjections') return ctx.sessionProjections
      if (name === 'systemPrompt') return ctx.systemPrompt
      if (name === 'tools') return ctx.tools
      if (name === 'agents') return ctx.agents
      if (name === 'sessionController') return ctx.sessionController
      return services[name]
    },
  }
  return ctx
}

const liveExec = (id) => ({
  agent: {
    session: {
      id,
      header: { version: 1, createdAt: 1, cwd: temp, isSeeded: false },
      snapshotEvents() {
        return []
      },
    },
  },
  signal: new AbortController().signal,
  concludeTurn() {},
})

const policyOf = (ctx) => (typeof ctx.policy?.text === 'function' ? ctx.policy.text({}) : ctx.policy?.text)

/** Wait for an async refresh to land; the reads themselves are synchronous. */
async function settle(predicate, reason) {
  const deadline = Date.now() + 3000
  for (;;) {
    if (await predicate()) return true
    if (Date.now() >= deadline) throw new Error(`selftest: timed out waiting for ${reason}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

// Variant: the live sources. The picker list comes from the Host model catalog and
// the switch state from the settings row, so a flip the user makes is followed
// without reloading the plugin; the tool only accepts a pair the panel offered.
{
  const catalog = {
    groups: [
      { id: 'demo-local', name: 'Demo Local', models: [{ id: 'demo-small', name: 'demo-small' }, { id: '', name: 'ghost' }] },
      { id: 'demo-cloud', name: 'Demo Cloud', models: [{ id: 'cloud-long', name: 'Cloud Long' }] },
    ],
    failures: [{ id: 'demo-unavailable', message: 'registry offline' }],
  }
  const settingsValue = { ns: 'session-handoff', value: { autoHandoff: false }, revision: 7 }
  const live = liveCtx('live', {
    modelController: {
      async catalog() {
        return catalog
      },
    },
    settings: {
      async describe() {
        return [settingsValue]
      },
    },
  })
  await apply(live, { handoffDir: join(temp, 'live-handoffs') })
  const liveView = () => live.projection.wire.view(state)
  await settle(() => liveView().modelSource === 'catalog', 'the catalog roster to reach the projection')
  assert.deepEqual(liveView().models, [
    { provider: 'demo-local', model: 'demo-small', label: 'Demo Local · demo-small' },
    { provider: 'demo-cloud', model: 'cloud-long', label: 'Demo Cloud · Cloud Long' },
  ], 'the picker list is the catalog, labelled and with the empty ids dropped')
  assert.deepEqual(liveView().modelFailures, [{ provider: 'demo-unavailable', message: 'registry offline' }], 'the unreadable provider is reported')
  await settle(() => liveView().autoHandoffSource === 'settings', 'the settings row to drive the switch')
  assert.equal(liveView().autoHandoff, false, 'the live setting outranks the config default')
  assert.match(policyOf(live), /never call `session_handoff` on your own/)
  assert.ok(!/Current thresholds/.test(policyOf(live)), 'no thresholds are quoted while the switch is off')

  // Flipping the setting is enough - no reload, no re-apply. The pressure block is
  // what kicks the throttled re-read, and the policy wording follows it.
  settingsValue.value = { autoHandoff: true }
  settingsValue.revision = 8
  await new Promise((resolve) => setTimeout(resolve, 1700))
  live.pressure.text({ agent: { session } })
  await settle(() => liveView().autoHandoff === true, 'the flipped setting to be picked up without a reload')
  assert.match(policyOf(live), /Current thresholds/)
  assert.ok(!/never call `session_handoff` on your own/.test(policyOf(live)), 'the ban is lifted once the switch is on')

  // A pair the panel offered switches the fresh Session onto it.
  const picked = await live.tool.execute(
    { summary: 'live handoff', nextPrompt: 'live handoff', model: { provider: 'demo-cloud', model: 'cloud-long' } },
    liveExec('live-pick'),
  )
  assert.equal(picked.status, 'created')
  assert.deepEqual(live.selections, [{ sessionId: 'live-session-1', provider: 'demo-cloud', model: 'cloud-long' }], 'the picked model reached the new Session')
  assert.deepEqual(live.prompts.map((request) => request.sessionId), ['live-session-1'], 'the continuation went to the new Session')

  // A pair the panel never showed is refused before any Session is made.
  await assert.rejects(
    () => live.tool.execute(
      { summary: 'invented model', nextPrompt: 'invented model', model: { provider: 'openai', model: 'gpt-4o' } },
      liveExec('live-invent'),
    ),
    /model openai\/gpt-4o is not in the model list the panel offered/,
  )
  assert.equal(live.selections.length, 1, 'the refused call attempted no model switch')
  assert.equal(live.prompts.length, 1, 'the refused call created no continuation')
}

// Variant: no readable model list and no settings service. The panel still gets a
// list (the built-in pair) with the reason attached, the switch says it is only the
// configured value, and a model the plugin cannot confirm is applied with a warning
// instead of failing the handoff the user asked for.
{
  const blind = liveCtx('blind', {
    modelController: {
      async catalog() {
        throw new Error('catalog exploded')
      },
    },
  })
  await apply(blind, { handoffDir: join(temp, 'blind-handoffs') })
  const blindView = () => blind.projection.wire.view(state)
  await settle(() => blindView().modelSource === 'fallback', 'the fallback roster to reach the projection')
  assert.deepEqual(blindView().models, [{ provider: 'deepseek', model: 'deepseek-chat', label: 'deepseek/deepseek-chat' }], 'a fallback list is always offered')
  assert.match(JSON.stringify(blindView().modelFailures), /catalog exploded/, 'the reason the list is a fallback is shown')
  assert.equal(blindView().autoHandoffSource, 'config')
  assert.match(blindView().autoHandoffError, /this DSH build exposes no settings service/)
  const applied = await blind.tool.execute(
    { summary: 'blind handoff', nextPrompt: 'blind handoff', model: { provider: 'whoever', model: 'whatever' } },
    liveExec('blind-pick'),
  )
  assert.equal(applied.status, 'created', 'an unverifiable model does not abort the handoff')
  assert.deepEqual(blind.selections, [{ sessionId: 'blind-session-1', provider: 'whoever', model: 'whatever' }], 'the unconfirmed pair was still applied')
  assert.ok(blind.warnings.some((line) => /applying it anyway because the catalog could not be confirmed/.test(line)), 'the unconfirmed model is warned about')
}

// Variant: the volatile config ref. When the Host hands over the live config value
// (which is what a volatile field does), the plugin reads it per call - no settings
// service, no polling, and a flip is visible on the very next read.
{
  let refValue = false
  const volatileCtx = liveCtx('volatile', {})
  await apply(volatileCtx, { handoffDir: join(temp, 'volatile-handoffs'), autoHandoff: { get: () => refValue } })
  const volatileView = () => volatileCtx.projection.wire.view(state)
  assert.equal(volatileView().autoHandoff, false, 'the ref answers at once')
  assert.equal(volatileView().autoHandoffSource, 'volatile', 'the live config ref outranks the settings mirror')
  assert.match(policyOf(volatileCtx), /never call `session_handoff` on your own/)
  refValue = true
  assert.equal(volatileView().autoHandoff, true, 'the flip is visible on the next read')
  assert.match(policyOf(volatileCtx), /Current thresholds/)
}

for (const dispose of cleanup.reverse()) dispose?.()
await rm(temp, { recursive: true, force: true })
console.log('selftest: ok')

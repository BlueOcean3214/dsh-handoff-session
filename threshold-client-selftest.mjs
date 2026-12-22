// Two independent Client runtimes share only an in-memory settings controller.
// Logic/contract tests only: hook/DOM stand-ins do not establish browser pixels.
// Run with node threshold-client-selftest.mjs. No profile, server, or browser storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
const ns = 'custom-handoff-entry'
const additions = { contextTokensWatch: 48000, contextTokensSoft: 100000, contextTokensUrgent: 160000, coldCacheBoost: 0.5 }
const initial = {
  turnsWatch: 100, turnsSoft: 150, turnsUrgent: 300,
  stepsWatch: 80, stepsSoft: 180, stepsUrgent: 280,
  contextWatch: 0.6, contextSoft: 0.68, contextUrgent: 0.9,
  turnsEnabled: true,
  handoffPrompt: 'prompt not owned by the threshold editor', includeTranscript: true,
}
// The wire snapshot never changes: in particular, publishing settings generates
// no new projection event. The displayed whole percent would round down to 61%.
const projection = {
  settingsNs: ns, turn: 20, step: 71, ratio: 0.61249, tokenCount: 0, cacheHit: 1, level: 'low',
  metrics: [
    { id: 'turns', value: 20, watch: 1, soft: 2, urgent: 3, level: 'low', enabled: true },
    { id: 'steps', value: 71, watch: 1, soft: 2, urgent: 3, level: 'low' },
    { id: 'context', value: 0.61249, watch: 0.1, soft: 0.2, urgent: 0.3, level: 'low' },
  ],
}
const ok = value => ({ ok: true, value })
const fail = code => ({ ok: false, error: { code, message: 'isolated test refusal <em>test</em> ' + 'x'.repeat(320) } })
function makeHost() {
  let revision = 0
  const value = { ...initial }, listeners = new Set(), resets = new Set(), writes = []
  const row = () => ({ ns, value: { ...value }, user: { ...value, turnsSoft: 999 }, revision, applies: 'live' })
  const sessionValues = new Map(), sessionRevisions = new Map(), sessionWrites = []
  const sessionRow = id => ({ version: 1, available: true, ns, sessionId: id,
    source: sessionValues.has(id) ? 'session' : 'global', revision: sessionRevisions.get(id) ?? `global-${revision}`, globalRevision: revision,
    effective: { ...additions, ...(sessionValues.get(id) ?? value) }, override: sessionValues.has(id) ? { ...sessionValues.get(id) } : null })
  const invoke = async (id, input) => {
    const current = sessionRow(id)
    if (input.action === 'describe') return { ...current, ok: true, marker: 'dsh-handoff-session/thresholds', action: 'describe' }
    sessionWrites.push({ id, ...input })
    if (input.expectedRevision !== current.revision) return { ...current, ok: false, code: 'conflict', message: 'stale Session revision' }
    if (input.action === 'set') {
      assert.equal(Object.keys(input.values).length, 14, 'new Client session saves must send all fourteen fields')
      sessionValues.set(id, { ...input.values })
    }
    else if (input.action === 'clear') sessionValues.delete(id)
    sessionRevisions.set(id, `session-${id}-${sessionWrites.length}`)
    return { ...sessionRow(id), ok: true, marker: 'dsh-handoff-session/thresholds', action: input.action }
  }
  const host = {
    listeners, resets, writes, value, readCount: 0, writable: true, validRow: true,
    sessionValues, sessionRevisions, sessionWrites,
    wire(id, ratio = projection.ratio) { const sessionThresholds = sessionRow(id), limits = sessionThresholds.effective; return { ...projection, ratio, sessionId: id, sessionThresholds, metrics: projection.metrics.map(m => m.id === 'turns' ? { ...m, watch: limits.turnsWatch, soft: limits.turnsSoft, urgent: limits.turnsUrgent, enabled: limits.turnsEnabled !== false, level: m.value >= limits.turnsUrgent ? 'urgent' : m.value >= limits.turnsSoft ? 'recommended' : m.value >= limits.turnsWatch ? 'watch' : 'low' } : m.id === 'context' ? { ...m, value: ratio, watch: limits.contextWatch, soft: limits.contextSoft, urgent: limits.contextUrgent, level: ratio >= limits.contextUrgent ? 'urgent' : ratio >= limits.contextSoft ? 'recommended' : ratio >= limits.contextWatch ? 'watch' : 'low' } : m) } },
    commands: { async execute(id, line) { const m = line.match(/^\/session-handoff-thresholds (.+)$/); if (!m) return fail('invalid-input'); const result = await invoke(id, JSON.parse(m[1])); return { ok: true, value: { result: { kind: result.ok ? 'success' : 'error', text: JSON.stringify(result) } } } } },
    async describe() {
      this.readCount++
      if (this.rejectRead) throw Error('test read refused')
      const r = row()
      if (!this.validRow) delete r.revision
      if (this.deferRead) { const hold = this.deferRead; this.deferRead = null; await hold }
      return ok({ writable: this.writable, namespaces: [{ ns: 'session-handoff', value: {}, revision: 77 }, r] })
    },
    async update(target, patch, expectedRevision) {
      writes.push({ target, patch: { ...patch }, expectedRevision })
      assert.equal(target, ns)
      if (this.deferWrite) { const hold = this.deferWrite; this.deferWrite = null; await hold }
      if (this.rejectWrite) return fail('settings/rejected')
      if (revision !== expectedRevision) return fail('settings/conflict')
      assert.equal(this.writable, true)
      Object.assign(value, patch); revision++
      return ok(row())
    },
    emit(target = ns) { for (const fn of listeners) fn(target, revision) },
    emitSession(id) { this.wire(id); for (const fn of resets) fn() },
    restart(fields) {
      revision = 0; Object.assign(value, initial, fields)
      for (const fn of resets) fn()
    },
  }
  return host
}

// Small render harness with state, dependency-aware effects and unmount. The
// tests below use only the rendered controls, their DOM props, and Remote calls.
function page(host, lang = 'en', options = {}) {
  let component, tree, frame, cursor = 0, dirty = true, visited, effects
  const frames = new Map(), dictionaries = {}, disposers = [], events = new Map()
  let focusedRef = null
  const noop = () => {}
  const React = {
    createElement(type, props, ...children) {
      if (typeof type !== 'function') {
        const node = { type, props: props ?? {}, children }
        if (props?.ref) props.ref.current = {
          focus() { focusedRef = props.ref }, contains: target => [...walk(node)].includes(target),
        }
        return node
      }
      const key = `${type.name}:${props?.key ?? ''}`
      visited.add(key)
      const old = [frame, cursor]
      frame = frames.get(key) ?? []; frames.set(key, frame); cursor = 0
      try { return type(props) } finally { [frame, cursor] = old }
    },
    useState(initialValue) {
      const i = cursor++, cells = frame
      if (!(i in cells)) cells[i] = typeof initialValue === 'function' ? initialValue() : initialValue
      return [cells[i], value => {
        const next = typeof value === 'function' ? value(cells[i]) : value
        if (!Object.is(cells[i], next)) { cells[i] = next; dirty = true }
      }]
    },
    useRef(initialValue) { return frame[cursor++] ??= { current: initialValue } },
    useId() { return frame[cursor++] ??= `field-${frames.size}-${cursor}` },
    useCallback(fn) { cursor++; return fn },
    useEffect(fn, deps) {
      const i = cursor++, prior = frame[i]
      if (prior && deps.every((value, j) => Object.is(value, prior.deps[j]))) return
      const cell = frame[i] = { deps }
      effects.push(() => { prior?.dispose?.(); cell.dispose = fn() })
    },
  }
  let definition
  const document = {
    addEventListener(type, fn) { if (!events.has(type)) events.set(type, new Set()); events.get(type).add(fn) },
    removeEventListener(type, fn) { events.get(type)?.delete(fn) },
  }
  new Function('window', 'document', 'globalThis', source)(
    { __ModuleLoader__: { load: result => { definition = result } } }, document, {},
  )
  const ctx = {
    effect(fn) { disposers.push(fn()) },
    on(event, fn) { assert.equal(event, 'connection/reset'); host.resets.add(fn); return () => host.resets.delete(fn) },
    locale: { register: (_, l, d) => { dictionaries[l] = d }, bind: () => key => dictionaries[lang][key] },
    slots: { inject: (_, fn) => fn(), register: (_, fn) => { component = fn } },
    get(name) { return name === 'remote.settings' ? this.remote?.settings : name === 'remote.commands' ? this.remote?.commands : this[name] },
  }
  if (!options.noSettings) ctx.remote = {
    settings: { describe: () => host.describe(), update: (...args) => host.update(...args) },
    commands: options.noCommands ? undefined : host.commands,
    $on(event, fn) {
      assert.equal(event, 'settings/document-updated')
      host.listeners.add(fn); return () => host.listeners.delete(fn)
    },
  }
  definition.factory(name => { assert.equal(name, 'react'); return React }).apply(ctx)
  const props = { sessionId: options.props?.sessionId ?? 'isolated', useAccess: () => false, useProjection: () => options.props?.useProjection?.() ?? projection, inputActions: { setDraft: noop, submit: noop }, ...options.props }
  if (options.describeDenied) props.useRemoteAccess = action => action === 'settings/update'
  const cleanup = cells => cells.forEach(cell => cell?.dispose?.())
  function render() {
    dirty = false; visited = new Set(); effects = []
    tree = component(props)
    for (const [key, cells] of frames) if (!visited.has(key)) { cleanup(cells); frames.delete(key) }
    options.onRender?.({ props, nodes: nodes(), text })
    for (const effect of effects) effect()
  }
  function* walk(node) {
    if (!node || typeof node !== 'object') return
    yield node
    for (const child of node.children) yield* walk(child)
  }
  const nodes = () => [...walk(tree)]
  const text = n => !n || typeof n !== 'object' ? (typeof n === 'string' ? n : '') : n.children.map(text).join('')
  const cls = name => nodes().find(n => n.props.className === name)
  const button = label => nodes().find(n => n.type === 'button' && text(n) === label)
  const input = key => nodes().find(n => n.type === 'input' && n.props.name === key)
  async function settle() {
    for (let i = 0; i < 20; i++) {
      if (dirty) render()
      await new Promise(resolve => setImmediate(resolve))
      if (!dirty) return
    }
    assert.fail('render loop did not settle')
  }
  async function click(n) {
    assert.ok(n && !n.props.disabled, 'control must be present and enabled')
    await n.props.onClick(); await settle()
  }
  return {
    settle, input, button, cls, text, nodes, click,
    setProps: async next => { Object.assign(props, next); dirty = true; await settle() },
    redraw: async () => { dirty = true; await settle() },
    scope: () => nodes().find(n => n.type === 'select' && n.props.name === 'thresholdScope'),
    selectScope: async value => {
      const n = nodes().find(n => n.type === 'select' && n.props.name === 'thresholdScope')
      assert.ok(n && !n.props.disabled, 'scope selector must be present and enabled')
      n.props.onChange({ target: { value } }); await settle()
    },
    focused: () => focusedRef && nodes().find(n => n.props.ref === focusedRef),
    escape: async () => { for (const fn of events.get('keydown') ?? []) fn({ key: 'Escape' }); await settle() },
    outside: async () => { focusedRef = null; for (const fn of events.get('mousedown') ?? []) fn({ target: {} }); await settle() },
    open: async (settings = true) => {
      await settle(); await click(cls('dsh-handoff-bar'))
      if (settings) await click(cls('dsh-handoff-threshold-toggle'))
    },
    change: async (key, value) => {
      const n = input(key); assert.ok(n && !n.props.disabled, `field ${key} should be editable`)
      n.props.onChange({ target: { value } }); await settle()
    },
    toggle: async (key, checked) => {
      const n = input(key); assert.ok(n && !n.props.disabled, `field ${key} should be editable`)
      n.props.onChange({ target: { checked } }); await settle()
    },
    status: () => text(nodes().find(n => n.props.role === 'status')),
    level: () => cls('dsh-handoff-ring').props['data-level'],
    metric: id => nodes().filter(n => n.props.className === 'dsh-handoff-metric')[['turns', 'steps', 'context'].indexOf(id)],
    close: () => { for (const cells of frames.values()) cleanup(cells); for (const dispose of disposers.reverse()) dispose?.() },
  }
}

// Check focus and document order without claiming to simulate browser Tab defaults.
const keys = page(makeHost()); await keys.open(false)
const dialog = keys.cls('dsh-handoff-pop')
assert.equal(keys.focused(), dialog); assert.equal(dialog.props.tabIndex, -1)
const afterOpen = keys.nodes().slice(keys.nodes().indexOf(dialog) + 1).filter(n => n.type === 'button' && !n.props.disabled)
assert.deepEqual(afterOpen.slice(0, 2), [keys.cls('dsh-handoff-icon-button'), keys.button('Threshold settings')])
await keys.click(keys.button('Edit')); await keys.escape()
assert.equal(keys.cls('dsh-handoff-prompt-input'), undefined); assert.equal(keys.focused(), keys.button('Edit'))
await keys.escape(); assert.equal(keys.cls('dsh-handoff-pop'), undefined); assert.equal(keys.focused(), keys.cls('dsh-handoff-bar'))
for (const action of [() => keys.cls('dsh-handoff-icon-button'), () => keys.button('Later')]) {
  await keys.open(false); await keys.click(action()); assert.equal(keys.focused(), keys.cls('dsh-handoff-bar'))
}
await keys.open(false); await keys.outside(); assert.equal(keys.cls('dsh-handoff-pop'), undefined); assert.equal(keys.focused(), null)
keys.close()

const edgeHost = makeHost(); edgeHost.value.contextSoft = 0.6125
const edgeView = { ...projection, ratio: 0.612499, metrics: projection.metrics.map(m => m.id === 'context' ? { ...m, value: 0.612499 } : m) }
const edgePage = page(edgeHost, 'en', { props: { useProjection: () => edgeView } }); await edgePage.open()
assert.equal(edgePage.level(), 'watch')
assert.ok(edgePage.text(edgePage.metric('context')).startsWith('Context61.2499% / 61.25%'), 'rounding up to a threshold must not contradict the color')
edgePage.close()

const host = makeHost(), a = page(host), b = page(host), zh = page(host, 'zh'), racing = page(host)
await a.open(false)
assert.equal(a.button('Threshold settings').props['aria-expanded'], false)
assert.equal(a.input('turnsSoft'), undefined)
assert.equal(host.readCount, 0, 'threshold settings are lazy')
await Promise.all([a.click(a.button('Threshold settings')), b.open(), zh.open(), racing.open()])
assert.deepEqual(a.nodes().filter(n => n.type === 'input' && n.props.type === 'text').map(n => n.props.name), ['turnsSoft', 'stepsSoft', 'contextSoft', 'contextTokensSoft', 'coldCacheBoost'])
assert.equal(a.input('turnsEnabled').props.checked, true)
assert.equal(a.input('turnsSoft').props.value, '150') // resolved value, not user layer or stale wire
assert.equal(a.level(), 'watch')
assert.ok(zh.button('高级设置'))
assert.equal(host.writes.length, 0)
await a.click(a.button('Advanced'))
assert.equal(a.nodes().filter(n => n.type === 'input' && n.props.type === 'text').length, 13)
for (const [key, input] of [['turnsSoft', '3.5'], ['turnsSoft', '9007199254740992'], ['turnsSoft', '-1'], ['stepsSoft', ''], ['contextSoft', 'NaN'], ['contextSoft', 'Infinity'], ['contextSoft', '100.1'], ['contextSoft', '-0.1'], ['contextSoft', '1e-999'], ['contextSoft', '1e-323'], ['contextSoft', '100.000000000000001']]) {
  await a.change(key, input)
  assert.equal(a.input(key).props['aria-invalid'], true, key + ' ' + input)
  const associated = a.input(key).props['aria-describedby']
  assert.ok(associated && a.nodes().some(n => n.props.id === associated && a.text(n)))
  if (['1e-999', '1e-323', '100.000000000000001'].includes(input)) assert.match(a.text(a.cls('dsh-handoff-thresholds')), /cannot be stored exactly/)
  assert.ok(a.button('Save thresholds').props.disabled)
  await a.change(key, { turnsSoft: '150', stepsSoft: '180', contextSoft: '68' }[key])
}
await a.change('turnsWatch', '151')
assert.equal(a.input('turnsWatch').props['aria-invalid'], true)
assert.equal(a.input('turnsSoft').props['aria-invalid'], true)
assert.match(a.text(a.cls('dsh-handoff-thresholds')), /Watch ≤ recommended ≤ urgent/)
await a.change('turnsWatch', '100')
await a.change('contextUrgent', '67.5')
assert.equal(a.input('contextUrgent').props['aria-invalid'], true)
await a.click(a.button('Advanced'))
assert.match(a.text(a.cls('dsh-handoff-thresholds')), /invalid values in Advanced/)
await a.click(a.button('Advanced'))
await a.change('contextUrgent', '90')
await a.click(a.button('Advanced'))
assert.equal(host.writes.length, 0)

await b.change('turnsSoft', '240') // freeze B's revision-zero draft
await racing.change('turnsSoft', '250')
await a.change('turnsSoft', '200')
await a.change('contextSoft', '61.2')
assert.equal(a.level(), 'watch', 'a draft cannot change active pressure')
const save = a.button('Save thresholds').props.onClick
await Promise.all([save(), save()]); await a.settle() // double click: one update
assert.deepEqual(host.writes, [{ target: ns, patch: { turnsSoft: 200, contextSoft: 0.612 }, expectedRevision: 0 }])
assert.equal(host.value.handoffPrompt, initial.handoffPrompt)
assert.equal(host.value.includeTranscript, true)
assert.equal(a.level(), 'recommended', 'write answer refreshes before any invalidation or projection event')
assert.ok(a.text(a.metric('context')).startsWith('Context61.249% / 61.2%'))
assert.match(a.cls('dsh-handoff-bar').props.title, /Context 61\.249%/)
assert.ok(a.nodes().filter(n => n.props.className === 'dsh-handoff-fill')[2].props.style.background.includes('warn'))
assert.match(a.text(a.cls('dsh-handoff-status-copy')), /Handoff recommended/)
assert.equal(a.status(), 'Thresholds saved.')

host.emit('another-namespace'); await b.settle()
assert.equal(b.level(), 'watch')
// A racing save has not seen the invalidation; the Host must reject its original revision.
host.rejectRead = true
await racing.click(racing.button('Save thresholds'))
assert.deepEqual(host.writes[1], { target: ns, patch: { turnsSoft: 250 }, expectedRevision: 0 })
assert.equal(racing.input('turnsSoft').props.value, '250')
assert.match(racing.status(), /Not saved: settings changed/)
await racing.click(racing.button('Discard draft and reload'))
assert.match(racing.status(), /Reload failed/)
assert.ok(racing.button('Save thresholds').props.disabled, 'a failed reload cannot erase the conflict')
await racing.button('Save thresholds').props.onClick(); assert.equal(host.writes.length, 2)
host.rejectRead = false
await racing.click(racing.button('Threshold settings')); await racing.click(racing.button('Threshold settings'))
assert.ok(racing.button('Save thresholds').props.disabled)
assert.equal(racing.input('turnsSoft').props.value, '250')
await racing.change('turnsSoft', '150')
assert.equal(racing.input('turnsSoft').props.value, '200', 'undoing the last edit follows latest confirmed settings')
host.emit(); await Promise.all([b.settle(), zh.settle()])
assert.equal(zh.input('contextSoft').props.value, '61.2', 'clean form follows another window')
assert.equal(b.level(), 'recommended', 'dirty form still shows current pressure')
assert.equal(b.input('turnsSoft').props.value, '240')
assert.ok(b.button('Save thresholds').props.disabled, 'a known-stale draft cannot be saved')
await b.button('Save thresholds').props.onClick()
assert.equal(host.writes.length, 2, 'known-stale save sends no RPC')
assert.equal(host.value.turnsSoft, 200)
assert.equal(b.input('turnsSoft').props.value, '240')
assert.ok(b.status().includes('draft is kept'))
assert.ok(b.button('Save thresholds').props.disabled)
host.rejectRead = true
await b.click(b.button('Discard draft and reload'))
assert.equal(b.input('turnsSoft').props.value, '240', 'failed reload cannot discard a draft')
host.rejectRead = false
await b.click(b.button('Discard draft and reload'))
assert.equal(b.input('turnsSoft').props.value, '200')
assert.equal(b.input('contextSoft').props.value, '61.2')
await b.change('stepsSoft', '96')
host.rejectWrite = true
let finishWrite
host.deferWrite = new Promise(r => { finishWrite = r })
const pending = b.button('Save thresholds').props.onClick(); await b.settle()
await b.click(b.button('Later'))
finishWrite(); await pending; await b.open()
assert.equal(b.input('stepsSoft').props.value, '96')
assert.equal(host.value.stepsSoft, 180)
assert.match(b.status(), /Save failed.*isolated test refusal <em>test<\/em>/)
assert.ok(b.status().length < 300, 'long Host error is bounded plain text')
host.rejectWrite = false
await b.click(b.button('Save thresholds'))
assert.deepEqual(host.writes[3], { target: ns, patch: { stepsSoft: 96 }, expectedRevision: 1 })

// Deliver B's confirmed save first, then hold a separate invalidation read.
host.emit(); await a.settle()
assert.equal(a.input('stepsSoft').props.value, '96')
// A late describe from before a save must not revert the confirmed row.
let release
host.deferRead = new Promise(r => { release = r })
host.emit()
await a.change('contextSoft', '66.125')
await a.click(a.button('Save thresholds'))
assert.equal(a.level(), 'watch')
release(); await a.settle()
assert.equal(a.input('contextSoft').props.value, '66.125')
assert.match(a.text(a.metric('context')), /66.125%/)

await a.click(a.button('Advanced'))
for (const tier of ['Watch', 'Soft', 'Urgent']) await a.change('context' + tier, '0')
await a.click(a.button('Save thresholds'))
assert.equal(a.level(), 'urgent', 'zero/equal thresholds are valid and urgent wins ties')
assert.match(a.text(a.metric('context')), /\/ 0%/)
assert.equal(a.nodes().filter(n => n.props.className === 'dsh-handoff-fill')[2].props.style.width, '100%')

const savedCount = host.writes.length
await a.change('turnsSoft', '275')
await a.click(a.button('Later')); await a.open()
assert.equal(a.input('turnsSoft').props.value, '275', 'reopening preserves the uncommitted draft')
assert.equal(host.writes.length, savedCount)

// Lower, then equal revisions on a restarted Host: never accept an old reply or rebase dirty edits.
let oldHostReply
host.deferRead = new Promise(r => { oldHostReply = r }); host.emit()
host.restart({ turnsSoft: 222 }); await a.settle()
assert.equal(a.level(), 'watch')
assert.equal(a.input('turnsSoft').props.value, '275')
assert.ok(a.button('Save thresholds').props.disabled)
oldHostReply(); await a.settle()
assert.equal(a.level(), 'watch', 'a previous-connection row cannot overwrite the restarted Host')
await a.click(a.button('Discard draft and reload'))
assert.equal(a.input('turnsSoft').props.value, '222')
await a.change('turnsSoft', '251'); host.restart({ turnsSoft: 230 }); await a.settle()
assert.equal(a.input('turnsSoft').props.value, '251')
assert.ok(a.button('Save thresholds').props.disabled, 'even an equal revision belongs to a different Host epoch')
await a.click(a.button('Discard draft and reload'))
assert.equal(a.input('turnsSoft').props.value, '230')
assert.equal(host.writes.length, savedCount)
const readOnlyHost = makeHost(); readOnlyHost.writable = false
const ro = page(readOnlyHost); await ro.open()
assert.equal(ro.input('turnsSoft').props.disabled, true)
assert.equal(ro.button('Save thresholds'), undefined)
assert.match(ro.status(), /read-only/)
for (const options of [{ noSettings: true }, {}]) {
  const bad = makeHost(); bad.validRow = false
  const p = page(bad, 'en', options); await p.open()
  assert.match(p.status(), /unavailable/)
  assert.equal(p.input('turnsSoft'), undefined)
  assert.ok(!p.cls('dsh-handoff-button dsh-handoff-button-primary').props.disabled)
  assert.equal(bad.writes.length, 0)
  p.close()
}
const unavailableHost = makeHost()
unavailableHost.commands.execute = async () => ({ ok: true, value: { commandId: 'storage-error', result: {
  kind: 'error', text: JSON.stringify({ ok: false, code: 'unavailable', message: 'Session threshold storage unavailable: C:/private/state.json' }),
} } })
const unavailableProjection = { ...projection, sessionId: 'isolated', settingsNs: ns, sessionThresholds: {
  version: 1, available: false, ns, sessionId: 'isolated', source: 'unavailable', effective: { ...initial },
  reason: String.raw`storage unavailable at C:\secret\profile\state.json`,
} }
const unavailableSession = page(unavailableHost, 'en', { props: { useProjection: () => unavailableProjection, useAccess: () => true } })
await unavailableSession.open()
assert.equal(unavailableSession.scope().props.value, 'session', 'an unavailable descriptor remains selected so its storage error can be explained')
assert.match(unavailableSession.text(unavailableSession.cls('dsh-handoff-thresholds')), /Session threshold storage is unavailable: storage unavailable at \[path\]/)
assert.match(unavailableSession.text(unavailableSession.cls('dsh-handoff-thresholds')), /Session threshold storage unavailable: \[path\]/)
assert.doesNotMatch(unavailableSession.text(unavailableSession.cls('dsh-handoff-thresholds')), /private|state\.json/, 'generic Session errors must not expose Host filesystem paths')
await unavailableSession.selectScope('global')
assert.equal(unavailableSession.input('contextSoft').props.value, '68', 'global values remain available when Session storage is unavailable')
assert.equal(unavailableSession.level(), 'watch', 'pressure falls back to the same global values as the Host')
const acl = makeHost()
const viewOnly = page(acl, 'en', { props: { useProjection: () => projection, useAccess: () => true, useRemoteAccess: action => action === 'settings/describe' } })
await viewOnly.open(); assert.ok(viewOnly.input('turnsSoft').props.disabled); assert.match(viewOnly.status(), /read-only/)
const denied = page(acl, 'en', { props: { useAccess: () => false, useRemoteAccess: () => false } })
await denied.open(false); assert.equal(denied.button('Threshold settings'), undefined)
assert.equal(acl.readCount, 1); assert.equal(acl.writes.length, 0)
const noSessionAccess = page(acl, 'en', { props: { useAccess: () => false } })
await noSessionAccess.open()
assert.ok(noSessionAccess.cls('dsh-handoff-thresholds'), 'global threshold access still permits opening the settings panel')
assert.equal(noSessionAccess.scope(), undefined, 'session-scope controls remain hidden without Session ACL')
assert.notEqual(noSessionAccess.input('turnsSoft').props.disabled, true, 'global settings remain editable without session command ACL')
assert.equal(acl.writes.length, 0)
const restrictedHost = makeHost()
restrictedHost.sessionValues.set('covered', { ...additions, ...initial, turnsSoft: 175 })
const restricted = page(restrictedHost, 'en', { props: { sessionId: 'covered', useAccess: () => false,
  useRemoteAccess: action => action === 'settings/describe', useProjection: () => restrictedHost.wire('covered') } })
await restricted.open()
assert.equal(restricted.scope(), undefined)
assert.equal(restricted.input('turnsSoft').props.disabled, true)
assert.equal(restricted.input('turnsSoft').props.value, '150')
const restrictedText = restricted.text(restricted.cls('dsh-handoff-thresholds'))
assert.match(restrictedText, /currently uses: session override/)
assert.match(restrictedText, /A global save will not change its pressure status/)
assert.match(restrictedText, /read-only/)
assert.doesNotMatch(restrictedText, /remain editable/)
restricted.close()
const sessionOnly = page(acl, 'en', { describeDenied: true, props: { sessionId: 'session-only', useAccess: () => true,
  useProjection: () => acl.wire('session-only') } })
await sessionOnly.open()
assert.ok(sessionOnly.scope(), 'Session scope stays available without global describe permission')
assert.equal(sessionOnly.scope().props.value, 'session')
assert.equal(sessionOnly.scope().children.some(child => child?.props?.value === 'global'), false, 'global option requires global describe permission')
assert.notEqual(sessionOnly.input('turnsSoft').props.disabled, true, 'Session fields are editable without global describe permission')
await sessionOnly.change('turnsSoft', '160')
await sessionOnly.click(sessionOnly.button('Save thresholds'))
assert.equal(acl.sessionValues.get('session-only').turnsSoft, 160, 'session-only writes remain usable without global settings access')
assert.equal(acl.writes.length, 0, 'session-only save must not call global settings update')
const scopeHost = makeHost()
scopeHost.value.turnsWatch = 10
const scoped = page(scopeHost, 'en', { props: { sessionId: 'session-A', useAccess: () => true, useProjection: () => scopeHost.wire('session-A') } })
await scoped.open()
assert.equal(scoped.scope().props.value, 'session', 'session-specific scope is the default')
assert.match(scoped.text(scoped.cls('dsh-handoff-thresholds')), /Handoff and forked Sessions do not inherit/)
assert.equal(scoped.input('turnsEnabled').props.checked, true, 'legacy-shaped inherited settings default to turn signals enabled')
await scoped.toggle('turnsEnabled', false)
assert.equal(scopeHost.sessionWrites.length, 0, 'turn toggle is a draft until save')
await scoped.change('turnsSoft', '175')
await scoped.selectScope('global')
assert.equal(scoped.input('turnsSoft').props.value, '150', 'global form starts from its own values')
await scoped.change('contextSoft', '70')
await scoped.selectScope('session')
assert.equal(scoped.input('turnsSoft').props.value, '175', 'session draft survives switching scopes')
assert.equal(scoped.input('contextSoft').props.value, '68')
await scoped.change('contextSoft', '60')
await scoped.toggle('turnsEnabled', false)
assert.equal(scopeHost.sessionWrites.length, 0, 'editing either scope does not write before Save')
await scoped.click(scoped.button('Save thresholds'))
assert.deepEqual(scopeHost.sessionWrites.at(-1), { id: 'session-A', action: 'set', expectedRevision: 'global-0', values: { ...additions, ...Object.fromEntries(Object.entries(initial).filter(([key]) => !['handoffPrompt', 'includeTranscript'].includes(key))), turnsWatch: 10, turnsSoft: 175, contextSoft: 0.6, turnsEnabled: false } })
assert.equal(scopeHost.sessionValues.get('session-A').contextSoft, 0.6)
assert.equal(scopeHost.value.contextSoft, 0.68, 'session save never writes the global configuration')
assert.equal(scoped.level(), 'recommended', 'the edited session follows the saved override immediately through context pressure')
assert.equal(scoped.input('turnsEnabled').props.checked, false, 'saved Session toggle is reflected in the active panel')
assert.match(scoped.text(scoped.metric('turns')), /Display only; excluded from pressure level/)
assert.match(scoped.text(scoped.cls('dsh-handoff-thresholds')), /This session currently uses: session override/)
await scoped.click(scoped.button('Follow global settings…'))
assert.match(scoped.text(scoped.cls('dsh-handoff-thresholds')), /Pending save: remove this session’s override/)
assert.equal(scopeHost.sessionValues.has('session-A'), true, 'restore is staged, not an early write')
await scoped.click(scoped.button('Cancel restore'))
assert.equal(scopeHost.sessionValues.has('session-A'), true, 'restore can be cancelled')
await scoped.click(scoped.button('Follow global settings…'))
await scoped.click(scoped.button('Save: follow global'))
assert.equal(scopeHost.sessionWrites.at(-1).action, 'clear')
assert.equal(scopeHost.sessionValues.has('session-A'), false)
assert.equal(scoped.level(), 'watch', 'clearing the override returns pressure to global thresholds')

// The Host can publish command/done before returning the command response.
// Seeing our own durable revision via the projection is not a competing edit.
const echoHost = makeHost()
const echoPage = page(echoHost, 'en', { props: { sessionId: 'echo', useAccess: () => true, useProjection: () => echoHost.wire('echo') } })
const execute = echoHost.commands.execute
echoHost.commands.execute = async (id, line) => {
  const response = await execute(id, line)
  if (JSON.parse(response.value.result.text).action !== 'describe') await echoPage.redraw()
  return response
}
await echoPage.open()
await echoPage.change('turnsSoft', '175')
await echoPage.click(echoPage.button('Save thresholds'))
assert.equal(echoPage.status(), 'Thresholds saved.', 'a matching projection must not turn Save into a conflict')
await echoPage.click(echoPage.button('Follow global settings…'))
await echoPage.click(echoPage.button('Save: follow global'))
assert.equal(echoPage.status(), 'This session now follows global settings.')
assert.equal(echoPage.input('turnsSoft').props.value, '150')
assert.equal(echoHost.sessionWrites.length, 2, 'no retries or duplicate writes')
echoPage.close()

await scoped.selectScope('global')
await scoped.change('contextSoft', '75')
await scoped.setProps({ sessionId: 'session-B', useProjection: () => scopeHost.wire('session-B') })
assert.equal(scoped.scope().props.value, 'session', 'switching sessions resets scope to Session before further interaction')
assert.equal(scoped.input('contextSoft').props.value, '68', 'new Session does not inherit the prior target’s draft')
assert.equal(scopeHost.value.contextSoft, 0.68, 'unsaved global draft was not committed by switching Sessions')
await scoped.change('turnsSoft', '160')
await scoped.click(scoped.button('Save thresholds'))
assert.equal(scopeHost.sessionWrites.at(-1).id, 'session-B', 'the new session save targets its own Session ID')
assert.equal(scopeHost.sessionValues.has('session-A'), false)
assert.equal(scopeHost.sessionValues.has('session-B'), true)
const sessionC = page(scopeHost, 'en', { props: { sessionId: 'session-C', useAccess: () => true, useProjection: () => scopeHost.wire('session-C') } })
await sessionC.open()
assert.equal(sessionC.scope().props.value, 'session')
assert.equal(sessionC.input('turnsSoft').props.value, '150', 'another Session is isolated from B’s override')
assert.equal(sessionC.level(), 'watch')
const turnOnlyHost = makeHost(); turnOnlyHost.value.turnsWatch = 10
const turnOnly = page(turnOnlyHost, 'en', { props: { sessionId: 'turn-only', useAccess: () => true, useProjection: () => turnOnlyHost.wire('turn-only', 0.1) } })
await turnOnly.open()
assert.equal(turnOnly.level(), 'watch', 'turn-only pressure is active by default')
await turnOnly.toggle('turnsEnabled', false)
await turnOnly.redraw()
assert.equal(turnOnly.level(), 'watch', 'a draft toggle does not change active pressure before Save')
assert.equal(turnOnlyHost.sessionWrites.length, 0, 'a turn-only toggle is still a draft before saving')
await turnOnly.click(turnOnly.button('Save thresholds'))
assert.equal(turnOnlyHost.sessionValues.get('turn-only').turnsEnabled, false)
assert.equal(turnOnly.level(), 'low', 'saved per-session toggle takes effect immediately')
assert.match(turnOnly.text(turnOnly.metric('turns')), /Display only; excluded from pressure level/)
const globalToggleHost = makeHost(); globalToggleHost.value.turnsWatch = 10
const globalToggle = page(globalToggleHost, 'en', { props: { sessionId: 'global-turn-only', useAccess: () => true, useProjection: () => globalToggleHost.wire('global-turn-only', 0.1) } })
await globalToggle.open()
assert.equal(globalToggle.level(), 'watch')
await globalToggle.selectScope('global')
await globalToggle.toggle('turnsEnabled', false)
assert.equal(globalToggleHost.writes.length, 0)
await globalToggle.click(globalToggle.button('Save thresholds'))
assert.deepEqual(globalToggleHost.writes.at(-1).patch, { turnsEnabled: false })
assert.equal(globalToggle.level(), 'low', 'global toggle updates the effective inherited pressure immediately')
assert.equal(globalToggleHost.value.turnsEnabled, false)

// A newer descriptor must beat old cached global/session reads immediately,
// even with command ACL denied or a refresh held. Conversely a write answer
// must beat an unchanged (old) descriptor before the next projection event.
const freshnessHost = makeHost()
let freshnessWire = freshnessHost.wire('freshness', 0.5), releaseFreshness
const freshness = page(freshnessHost, 'en', { props: { sessionId: 'freshness', useAccess: () => true, useProjection: () => freshnessWire } })
await freshness.open()
await freshness.selectScope('global')
assert.equal(freshness.level(), 'low')
freshnessHost.commands.execute = async () => { await new Promise(resolve => { releaseFreshness = resolve }); return ok({ result: { kind: 'success', text: JSON.stringify({ ...freshnessWire.sessionThresholds, ok: true }) } }) }
freshnessWire = { ...freshnessWire, sessionThresholds: { ...freshnessWire.sessionThresholds, revision: 'new-global-descriptor',
  effective: { ...freshnessWire.sessionThresholds.effective, contextWatch: 0.1, contextSoft: 0.2, contextUrgent: 0.3 } } }
await freshness.redraw()
assert.equal(freshness.level(), 'urgent', 'new global descriptor wins while prior global/session caches are stale')
releaseFreshness(); await freshness.settle()
assert.equal(freshness.level(), 'urgent')
const noCommandFreshnessHost = makeHost()
let noCommandWire = noCommandFreshnessHost.wire('no-command-freshness', 0.5)
const noCommandFreshness = page(noCommandFreshnessHost, 'en', { props: { sessionId: 'no-command-freshness', useAccess: () => false, useProjection: () => noCommandWire } })
await noCommandFreshness.open()
assert.equal(noCommandFreshness.level(), 'low')
noCommandWire = { ...noCommandWire, sessionThresholds: { ...noCommandWire.sessionThresholds, revision: 'new-global-no-command',
  globalRevision: 1, effective: { ...noCommandWire.sessionThresholds.effective, contextWatch: 0.1, contextSoft: 0.2, contextUrgent: 0.3 } } }
await noCommandFreshness.redraw()
assert.equal(noCommandFreshness.level(), 'urgent', 'projection freshness does not require command ACL')
const olderNoCommandWire = noCommandFreshnessHost.wire('no-command-freshness', 0.5)
noCommandWire = olderNoCommandWire
await noCommandFreshness.redraw()
assert.equal(noCommandFreshness.level(), 'urgent', 'a previously observed older descriptor cannot replace the newest descriptor')
noCommandWire = { ...olderNoCommandWire, sessionThresholds: { ...olderNoCommandWire.sessionThresholds, revision: 'unseen-older-global', globalRevision: 0 } }
await noCommandFreshness.redraw()
assert.equal(noCommandFreshness.level(), 'urgent', 'numeric global revision rejects an unseen older global descriptor')

const sourceChangeHost = makeHost(); sourceChangeHost.sessionValues.set('source-change', { ...additions, ...initial, contextWatch: 0.1, contextSoft: 0.2, contextUrgent: 0.3 })
sourceChangeHost.sessionRevisions.set('source-change', 'old-session-override')
let sourceChangeWire = sourceChangeHost.wire('source-change', 0.5)
const sourceChange = page(sourceChangeHost, 'en', { props: { sessionId: 'source-change', useAccess: () => true, useProjection: () => sourceChangeWire } })
await sourceChange.open()
assert.equal(sourceChange.level(), 'urgent')
sourceChangeWire = { ...sourceChangeWire, sessionThresholds: { ...sourceChangeWire.sessionThresholds, source: 'global', revision: 'fresh-cleared', override: null,
  effective: { ...additions, ...initial }, globalRevision: 0 } }
await sourceChange.redraw()
assert.equal(sourceChange.level(), 'low', 'a new clear projection wins over a repeatedly returned old cached session revision')
sourceChangeWire = { ...sourceChangeWire, sessionThresholds: { ...sourceChangeWire.sessionThresholds, source: 'session', revision: 'fresh-set',
  effective: { ...additions, ...initial, contextWatch: 0.1, contextSoft: 0.2, contextUrgent: 0.3 } } }
await sourceChange.redraw()
assert.equal(sourceChange.level(), 'urgent', 'a new set projection wins over the old cached clear/session revision')

const epochHost = makeHost(); epochHost.sessionValues.set('epoch', { ...additions, ...initial, contextWatch: 0.1, contextSoft: 0.2, contextUrgent: 0.3 })
epochHost.sessionRevisions.set('epoch', 'same-token-across-reset')
let epochWire = epochHost.wire('epoch', 0.5)
const epochPage = page(epochHost, 'en', { props: { sessionId: 'epoch', useAccess: () => true, useProjection: () => epochWire } })
await epochPage.open()
assert.equal(epochPage.level(), 'urgent')
epochHost.sessionValues.delete('epoch')
epochWire = { ...epochHost.wire('epoch', 0.5), sessionThresholds: { ...epochHost.wire('epoch', 0.5).sessionThresholds, source: 'global', revision: 'same-token-across-reset' } }
for (const reset of epochHost.resets) reset()
await epochPage.settle()
assert.equal(epochPage.level(), 'low', 'connection epoch resets projection histories even when the opaque revision is reused')

// Token pressure wins over a low raw ratio, including before opening settings.
// Even a Host projection with stale pre-save values must be recomputed from the
// saved fourteen-field row, never from a form draft or the old metric.value.
const tokenHost = makeHost()
const tokenProjection = () => ({ ...tokenHost.wire('tokens', 0.1), tokenCount: 160000, cacheHit: 1, effectiveRatio: 0.9 })
const tokenPage = page(tokenHost, 'en', { props: { sessionId: 'tokens', useAccess: () => true, useProjection: tokenProjection } })
await tokenPage.settle()
assert.equal(tokenPage.level(), 'urgent', '160k tokens are urgent even when raw context is 10%')
assert.match(tokenPage.text(tokenPage.cls('dsh-handoff-pct')), /10%.*160000 tokens/)
await tokenPage.open()
assert.match(tokenPage.text(tokenPage.metric('context')), /Raw ratio: 10%/)
assert.match(tokenPage.text(tokenPage.metric('context')), /Effective ratio \(cold-cache boost\): 10%/)
assert.match(tokenPage.text(tokenPage.metric('context')), /Context tokens: 160000 \/ 100000.*Token pressure: Handoff soon/)
assert.match(tokenPage.text(tokenPage.metric('context')), /Last request cache hit: 100%/)
assert.equal(tokenPage.input('contextTokensSoft').props.value, '100000', 'global legacy additions resolve to fixed defaults')
await tokenPage.change('contextTokensSoft', '160001')
assert.equal(tokenPage.input('contextTokensSoft').props['aria-invalid'], true, 'token order is validated against token urgent, not ratio urgent')
await tokenPage.change('contextTokensSoft', '100000')
await tokenPage.click(tokenPage.button('Advanced'))
for (const bad of ['-1', '1.5', '1e5', '9007199254740992', 'NaN', '']) {
  await tokenPage.change('contextTokensUrgent', bad)
  assert.equal(tokenPage.input('contextTokensUrgent').props['aria-invalid'], true, 'invalid token threshold: ' + bad)
}
await tokenPage.change('contextTokensUrgent', '200000')
assert.equal(tokenPage.level(), 'urgent', 'token edits are drafts until saved')
await tokenPage.click(tokenPage.button('Save thresholds'))
assert.equal(tokenPage.level(), 'recommended', 'saved token threshold takes effect without a new projection')
assert.equal(tokenPage.nodes().filter(n => n.props.className === 'dsh-handoff-marker')[2].props.title, 'Suggested at 100000 tokens', 'context marker uses the dominating token signal')
assert.equal(tokenHost.sessionWrites.at(-1).values.contextTokensUrgent, 200000)
assert.equal(tokenHost.sessionWrites.at(-1).values.coldCacheBoost, 0.5)
assert.equal(tokenHost.sessionWrites.at(-1).values.contextTokensSoft, 100000)
assert.equal(tokenHost.value.contextTokensUrgent, undefined, 'session token writes do not mutate global settings')
const markerHost = makeHost()
const markerPage = page(markerHost, 'en', { props: { sessionId: 'marker', useAccess: () => true,
  useProjection: () => ({ ...markerHost.wire('marker', 0.1), tokenCount: 100000, cacheHit: 1 }) } })
await markerPage.open()
assert.equal(markerPage.level(), 'recommended')
assert.equal(markerPage.nodes().filter(n => n.props.className === 'dsh-handoff-fill')[2].props.style.width, '63%')
assert.equal(markerPage.nodes().filter(n => n.props.className === 'dsh-handoff-marker')[2].props.style.left, '63%', 'token Soft ties its corresponding marker')

// Cold-cache coefficient edits do not change active pressure until Save, then
// effectiveRatio = rawRatio * (1 + coefficient * (1 - cacheHit)).
const coldHost = makeHost()
const cold = page(coldHost, 'en', { props: { sessionId: 'cold', useAccess: () => true,
  useProjection: () => ({ ...coldHost.wire('cold', 0.5), tokenCount: 1000, cacheHit: 0, effectiveRatio: 0.5 }) } })
await cold.open()
assert.equal(cold.level(), 'recommended', 'cold cache turns 50% raw into 75% effective')
assert.match(cold.text(cold.metric('context')), /Raw ratio: 50%.*Effective ratio \(cold-cache boost\): 75%/)
for (const bad of ['', '-0.1', '4.1', 'NaN', 'Infinity', '1e-999', '0.500000000000000001']) {
  await cold.change('coldCacheBoost', bad)
  assert.equal(cold.input('coldCacheBoost').props['aria-invalid'], true, 'invalid coefficient: ' + bad)
  if (bad === '0.500000000000000001') assert.match(cold.text(cold.cls('dsh-handoff-thresholds')), /This value cannot be stored exactly/)
  assert.ok(cold.button('Save thresholds').props.disabled)
  assert.doesNotMatch(cold.text(cold.cls('dsh-handoff-thresholds')), /Check the invalid values in Advanced/, 'visible coefficient error is not misreported as a hidden Advanced tier')
}
await cold.change('coldCacheBoost', '0')
assert.equal(cold.level(), 'recommended', 'coefficient draft cannot suppress active cold-cache pressure')
await cold.click(cold.button('Save thresholds'))
assert.equal(cold.level(), 'low')
assert.match(cold.text(cold.metric('context')), /Effective ratio \(cold-cache boost\): 50%/)
await cold.change('coldCacheBoost', '4')
await cold.click(cold.button('Save thresholds'))
assert.equal(cold.level(), 'urgent')
assert.match(cold.text(cold.metric('context')), /Effective ratio \(cold-cache boost\): 250%/)
assert.equal(cold.nodes().filter(n => n.props.className === 'dsh-handoff-fill')[2].props.style.width, '100%')
await cold.selectScope('global')
await cold.change('coldCacheBoost', '0')
await cold.click(cold.button('Save thresholds'))
assert.deepEqual(coldHost.writes.at(-1).patch, { coldCacheBoost: 0 })
assert.equal(cold.level(), 'urgent', 'a global coefficient save does not replace the active session override')
await cold.selectScope('session')
await cold.click(cold.button('Follow global settings…'))
await cold.click(cold.button('Save: follow global'))
assert.equal(cold.level(), 'low', 'clear adopts the latest global coefficient')

// Defaults are allowed only for missing new global fields. Invalid present
// values and incomplete version-1 Session descriptors cannot be silently fixed.
const malformedPages = []
for (const key of Object.keys(additions)) {
  const malformedHost = makeHost(); malformedHost.value[key] = null
  const malformed = page(malformedHost); await malformed.open()
  assert.match(malformed.status(), /unavailable/)
  assert.equal(malformed.input('turnsSoft'), undefined)
  malformedPages.push(malformed)
}
const incompleteHost = makeHost()
incompleteHost.commands.execute = async () => ok({ result: { kind: 'success', text: JSON.stringify({ ...incompleteHost.wire('missing').sessionThresholds,
  ok: true, effective: { ...initial } }) } })
const incomplete = page(incompleteHost, 'en', { props: { sessionId: 'missing', useAccess: () => true,
  useProjection: () => incompleteHost.wire('missing') } })
await incomplete.open()
assert.match(incomplete.status(), /unavailable/)
assert.equal(incomplete.input('contextTokensSoft'), undefined, 'version-1 descriptor missing new fields is rejected')
assert.equal(incompleteHost.sessionWrites.length, 0)

// A manual action remains available when automatic handoff is disabled. The
// request is an InputActions operation, not a threshold command or settings RPC.
const manualHost = makeHost(); let manualDraft = '', manualSubmits = 0
const manual = page(manualHost, 'en', { props: { useProjection: () => ({ ...projection, autoHandoff: false }),
  inputActions: { setDraft: text => { manualDraft = text }, submit: () => { manualSubmits++ } } } })
await manual.open(false)
await manual.click(manual.nodes().find(n => n.props.className === 'dsh-handoff-button dsh-handoff-button-primary'))
assert.match(manualDraft, /Please perform the session handoff now/)
assert.equal(manualSubmits, 1)
assert.equal(manualHost.writes.length + manualHost.sessionWrites.length, 0)

// Exercise the REAL shared-target access function (not an alternate IO mock)
// with a committed r1 response held until r2 has already been confirmed. Test
// exposure exists only in this evaluated test source, never the shipped module.
let accessDefinition
const accessSource = source.replace('return {\n      // Only the slot registry', 'return { __testSessionAccess: createSessionThresholdAccess,\n      // Only the slot registry')
assert.notEqual(accessSource, source)
new Function('window', accessSource)({ __ModuleLoader__: { load: value => { accessDefinition = value } } })
const accessFace = accessDefinition.factory(() => ({}))
const raceDisposers = [], raceResets = new Set()
let raceRevision = 0, raceValues = { ...additions, ...Object.fromEntries(Object.entries(initial).filter(([key]) => !['handoffPrompt', 'includeTranscript'].includes(key))) }, releaseOldWrite
const raceRow = () => ({ version: 1, available: true, ok: true, ns, sessionId: 'shared-target', source: 'session',
  revision: `opaque-r${raceRevision}`, globalRevision: 0, effective: { ...raceValues }, override: { ...raceValues } })
const raceCtx = {
  effect: fn => raceDisposers.push(fn()),
  on: (_, fn) => { raceResets.add(fn); return () => raceResets.delete(fn) },
  get: key => key === 'remote.commands' ? { async execute(_, line) {
    const input = JSON.parse(line.slice('/session-handoff-thresholds '.length))
    if (input.action === 'set') {
      assert.equal(input.expectedRevision, `opaque-r${raceRevision}`)
      raceValues = { ...input.values }; raceRevision++
    }
    const answer = ok({ result: { kind: 'success', text: JSON.stringify(raceRow()) } })
    if (input.action === 'set' && raceRevision === 1) await new Promise(resolve => { releaseOldWrite = resolve })
    return answer
  } } : undefined,
}
const sharedAccess = accessFace.__testSessionAccess(raceCtx), sharedTarget = JSON.stringify([ns, 'shared-target'])
const raceBase = await sharedAccess.read(sharedTarget)
const oldWrite = sharedAccess.update(sharedTarget, { turnsSoft: 175 }, raceBase.revision, raceBase).then(value => ({ value }), error => ({ error }))
await new Promise(resolve => setImmediate(resolve))
const committedR1 = await sharedAccess.read(sharedTarget)
assert.equal(committedR1.values.turnsSoft, 175)
const newerWrite = await sharedAccess.update(sharedTarget, { turnsSoft: 180 }, committedR1.revision, committedR1)
assert.equal(newerWrite.values.turnsSoft, 180)
releaseOldWrite()
const oldWriteOutcome = await oldWrite
assert.equal(oldWriteOutcome.error?.code, 'session-thresholds/conflict', 'superseded successful Host write does not report UI success or clear original draft')
assert.equal(sharedAccess.cached(sharedTarget).revision, 'opaque-r2')
assert.equal(sharedAccess.cached(sharedTarget).values.turnsSoft, 180, 'late r1 write cannot roll shared cache back from r2')
for (const dispose of raceDisposers.reverse()) dispose?.()
assert.equal(raceResets.size, 0)

for (const p of [a, b, zh, racing, ro, viewOnly, denied, noSessionAccess, sessionOnly, unavailableSession, scoped, sessionC, turnOnly, globalToggle,
  tokenPage, markerPage, cold, incomplete, manual, freshness, noCommandFreshness, sourceChange, epochPage, ...malformedPages]) p.close()
scopeHost.listeners.clear(); scopeHost.resets.clear()
assert.equal(host.listeners.size, 0); assert.equal(host.resets.size, 0)
console.log('threshold client selftest: ok (14-field global/session drafts, save/restore, isolation, precision, CAS/conflict, stale projection/late-write guards, tokens/cold-cache live pressure, legacy validation, ACL/manual fallback; logic only)')

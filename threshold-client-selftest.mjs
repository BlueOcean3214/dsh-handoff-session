// Two independent Client runtimes share only an in-memory settings controller.
// Run with node threshold-client-selftest.mjs. No profile, server, or browser storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
const ns = 'custom-handoff-entry'
const initial = {
  turnsWatch: 100, turnsSoft: 150, turnsUrgent: 300,
  stepsWatch: 80, stepsSoft: 180, stepsUrgent: 280,
  contextWatch: 0.6, contextSoft: 0.68, contextUrgent: 0.9,
  handoffPrompt: 'prompt not owned by the threshold editor', includeTranscript: true,
}
// The wire snapshot never changes: in particular, publishing settings generates
// no new projection event. The displayed whole percent would round down to 61%.
const projection = {
  settingsNs: ns, turn: 20, step: 71, ratio: 0.61, level: 'low',
  metrics: [
    { id: 'turns', value: 20, watch: 1, soft: 2, urgent: 3, level: 'low' },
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
  return {
    listeners, resets, writes, value, readCount: 0, writable: true, validRow: true,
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
    restart(fields) {
      revision = 0; Object.assign(value, initial, fields)
      for (const fn of resets) fn()
    },
  }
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
    get(name) { return name === 'remote.settings' ? this.remote?.settings : this[name] },
  }
  if (!options.noSettings) ctx.remote = {
    settings: { describe: () => host.describe(), update: (...args) => host.update(...args) },
    $on(event, fn) {
      assert.equal(event, 'settings/document-updated')
      host.listeners.add(fn); return () => host.listeners.delete(fn)
    },
  }
  definition.factory(name => { assert.equal(name, 'react'); return React }).apply(ctx)
  const props = { sessionId: 'isolated', useProjection: () => projection, inputActions: { setDraft: noop, submit: noop }, ...options.props }
  const cleanup = cells => cells.forEach(cell => cell?.dispose?.())
  function render() {
    dirty = false; visited = new Set(); effects = []
    tree = component(props)
    for (const [key, cells] of frames) if (!visited.has(key)) { cleanup(cells); frames.delete(key) }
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
    status: () => text(nodes().find(n => n.props.role === 'status')),
    level: () => cls('dsh-handoff-pip').props['data-level'],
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
const edgeView = { ...projection, metrics: projection.metrics.map(m => m.id === 'context' ? { ...m, value: 0.612499 } : m) }
const edgePage = page(edgeHost, 'en', { props: { useProjection: () => edgeView } }); await edgePage.open()
assert.equal(edgePage.level(), 'watch')
assert.equal(edgePage.text(edgePage.metric('context')), 'Context61.2499% / 61.25%', 'rounding up to a threshold must not contradict the color')
edgePage.close()

const host = makeHost(), a = page(host), b = page(host), zh = page(host, 'zh'), racing = page(host)
await a.open(false)
assert.equal(a.button('Threshold settings').props['aria-expanded'], false)
assert.equal(a.input('turnsSoft'), undefined)
assert.equal(host.readCount, 0, 'threshold settings are lazy')
await Promise.all([a.click(a.button('Threshold settings')), b.open(), zh.open(), racing.open()])
assert.deepEqual(a.nodes().filter(n => n.type === 'input').map(n => n.props.name), ['turnsSoft', 'stepsSoft', 'contextSoft'])
assert.equal(a.input('turnsSoft').props.value, '150') // resolved value, not user layer or stale wire
assert.equal(a.level(), 'watch')
assert.ok(zh.button('高级设置'))
assert.equal(host.writes.length, 0)
await a.click(a.button('Advanced'))
assert.equal(a.nodes().filter(n => n.type === 'input').length, 9)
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
assert.equal(a.text(a.metric('context')), 'Context61.249% / 61.2%')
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
const acl = makeHost()
const viewOnly = page(acl, 'en', { props: { useRemoteAccess: action => action === 'settings/describe' } })
await viewOnly.open(); assert.ok(viewOnly.input('turnsSoft').props.disabled); assert.match(viewOnly.status(), /read-only/)
const denied = page(acl, 'en', { props: { useRemoteAccess: () => false } })
await denied.open(false); assert.equal(denied.button('Threshold settings'), undefined)
assert.equal(acl.readCount, 1); assert.equal(acl.writes.length, 0)
for (const p of [a, b, zh, racing, ro, viewOnly, denied]) p.close()
assert.equal(host.listeners.size, 0); assert.equal(host.resets.size, 0)
console.log('threshold client selftest: ok (isolated windows, validation, partial CAS, conflict/reload, live pressure, read-only)')

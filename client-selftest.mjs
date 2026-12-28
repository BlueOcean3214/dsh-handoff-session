/**
 * Client-half smoke test without a browser.
 *
 * It exercises the module contract (window.__ModuleLoader__.load), the slot
 * registration, and a full render of both the compact strip and the expanded
 * popover. React is replaced by an eager, hook-compatible stub, so this is a
 * logic test rather than a pixel test.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, 'client.js'), 'utf8')

let loaded
const stateQueue = []
const store = new Map()
globalThis.localStorage = {
  getItem(key) {
    return store.has(key) ? store.get(key) : null
  },
  setItem(key, value) {
    store.set(key, String(value))
  },
  removeItem(key) {
    store.delete(key)
  },
}
const documentStub = {
  addEventListener() {},
  removeEventListener() {},
}

const React = {
  createElement(type, props, ...children) {
    const merged = { ...(props ?? {}) }
    if (children.length === 1) merged.children = children[0]
    else if (children.length > 1) merged.children = children
    if (typeof type === 'function') return type(merged)
    return { type, props: merged }
  },
  useState(initial) {
    const forced = stateQueue.shift()
    return [forced === undefined ? initial : forced, () => {}]
  },
  useEffect() {},
  useRef(value) {
    return { current: value }
  },
  useCallback(fn) {
    return fn
  },
}

globalThis.document = documentStub
globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      loaded = definition
    },
  },
}

// Evaluate the module wrapper exactly as the page loader would.
new Function('window', source)(globalThis.window)

if (loaded === undefined) throw new Error('client module did not call __ModuleLoader__.load')
if (loaded.id !== 'dsh-handoff-session') throw new Error(`unexpected module id: ${loaded.id}`)

const moduleFace = loaded.factory((specifier) => {
  if (specifier === 'react') return React
  throw new Error(`unexpected require: ${specifier}`)
})

if (!Array.isArray(moduleFace.inject) || !moduleFace.inject.includes('slots')) {
  throw new Error('client module must inject slots')
}

let registration
const disposed = []
const ctx = {
  logger: { warn() {}, error() {} },
  effect(fn) {
    disposed.push(fn())
    return () => {}
  },
  locale: {
    bind: () => undefined,
    register: () => () => {},
  },
  slots: {
    inject(name, factory) {
      if (name !== 'conversation.composer.dock') throw new Error(`unexpected slot: ${name}`)
      factory()
    },
    register(options, component) {
      registration = { options, component }
      return () => {}
    },
  },
}

moduleFace.apply(ctx)

if (registration === undefined) throw new Error('no slot registration')
if (registration.options.id !== 'session-handoff') throw new Error('unexpected slot id')
if (registration.options.name !== 'conversation.composer.dock') throw new Error('unexpected slot name')
if (registration.options.order !== 2) throw new Error('unexpected slot order')
if (typeof registration.component !== 'function') throw new Error('slot component is not a function')

const view = {
  turn: 21,
  step: 520,
  contextWindow: 262144,
  lastInputTokens: 162000,
  totalTokens: 3000000,
  ratio: 0.62,
  level: 'recommended',
  metrics: [
    { id: 'turns', value: 21, watch: 10, soft: 20, urgent: 30, level: 'recommended' },
    { id: 'steps', value: 520, watch: 250, soft: 500, urgent: 900, level: 'recommended' },
    { id: 'context', value: 0.62, watch: 0.4, soft: 0.6, urgent: 0.85, level: 'recommended' },
  ],
  handoffPending: false,
  handoffSucceeded: false,
  presets: [
    { id: 'standard', name: 'Standard', isDefault: true, broken: false },
    { id: 'ptc', name: 'PTC', isDefault: false, broken: false },
  ],
  models: [
    { id: 'deepseek/deepseek-chat', provider: 'deepseek', providerName: 'DeepSeek', model: 'deepseek-chat', name: 'DeepSeek Chat' },
  ],
}

function render(props) {
  return registration.component({
    sessionId: 'session-test',
    useProjection: () => view,
    inputActions: { setDraft() {}, submit() {} },
    ...props,
  })
}

// Collapsed strip: four-character label only, no icon, badge, or meta row.
const collapsed = render({})
if (collapsed === undefined) throw new Error('collapsed render returned nothing')
const collapsedText = JSON.stringify(collapsed)
if (!collapsedText.includes('dsh-handoff-root')) {
  console.error(collapsedText.slice(0, 1200))
  throw new Error('collapsed render missing root class')
}
if (!collapsedText.includes('dsh-handoff-title')) throw new Error('collapsed render missing title')
if (collapsedText.includes('"dsh-handoff-mark"')) throw new Error('collapsed render must not contain an icon')
if (collapsedText.includes('dsh-handoff-badge')) throw new Error('collapsed render must not contain a badge')
if (collapsedText.includes('"dsh-handoff-meta"')) throw new Error('collapsed render must not contain a meta row')

// The collapsed strip carries a small status pip left of the title, coloured by
// the current pressure level (green healthy / blue watch / amber recommended /
// red urgent, plus pending and done).
function findRing(node) {
  if (node === null || typeof node !== 'object') return undefined
  const className = node.props?.className
  if (typeof className === 'string' && className.split(' ').includes('dsh-handoff-ring')) return node
  const children = node.props?.children ?? node.children
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findRing(child)
    if (found !== undefined) return found
  }
  return undefined
}

const collapsedRing = findRing(collapsed)
if (collapsedRing === undefined) throw new Error('collapsed render missing usage ring')
if (collapsedRing.props['data-level'] !== 'recommended') {
  throw new Error(`unexpected ring level: ${String(collapsedRing.props['data-level'])}`)
}
if (collapsedRing.props['aria-hidden'] !== 'true') throw new Error('usage ring must be aria-hidden')
const ringCircles = Array.isArray(collapsedRing.props.children) ? collapsedRing.props.children : [collapsedRing.props.children]
if (ringCircles.length !== 2) throw new Error('usage ring must carry track and progress circles')
if (typeof ringCircles[1]?.props?.stroke !== 'string') throw new Error('usage ring missing progress colour')
if (typeof ringCircles[1]?.props?.strokeDasharray !== 'string') throw new Error('usage ring missing progress arc')
if (!collapsedText.includes('dsh-handoff-pct') || !collapsedText.includes('62%')) throw new Error('collapsed render missing context percentage')

const lowRing = findRing(render({ useProjection: () => ({ ...view, level: 'low' }) }))
if (lowRing?.props['data-level'] !== 'low') throw new Error('healthy level must use the low ring')
const urgentRing = findRing(render({ useProjection: () => ({ ...view, level: 'urgent' }) }))
if (urgentRing?.props['data-level'] !== 'urgent') throw new Error('urgent level must use the urgent ring')
const pendingRing = findRing(render({ useProjection: () => ({ ...view, handoffPending: true }) }))
if (pendingRing?.props['data-level'] !== 'pending') throw new Error('pending handoff must use the pending ring')
const doneRing = findRing(render({ useProjection: () => ({ ...view, handoffSucceeded: true }) }))
if (doneRing?.props['data-level'] !== 'done') throw new Error('completed handoff must use the done ring')
// Regression guard: --dsw-alias-brand-primary resolves to neutral-bluish-1000
// (near black) in the DSH light palette, which painted the watch pip black.
const watchRing = findRing(render({ useProjection: () => ({ ...view, level: 'watch' }) }))
if (watchRing?.props['data-level'] !== 'watch') throw new Error('watch level must use the watch ring')
const watchCircles = Array.isArray(watchRing.props.children) ? watchRing.props.children : [watchRing.props.children]
const watchRingColor = String(watchCircles[1]?.props?.stroke ?? '')
if (watchRingColor.includes('brand-primary')) {
  throw new Error(`watch ring must not use the near-black brand token: ${watchRingColor}`)
}
if (!watchRingColor.includes('blue')) throw new Error(`watch ring must be blue: ${watchRingColor}`)

// The label itself is always tinted with the level colour, never a neutral
// fallback that can render near-black on the dock.
function findBar(node) {
  if (node === null || typeof node !== 'object') return undefined
  const className = node.props?.className
  if (typeof className === 'string' && className.split(' ').includes('dsh-handoff-bar')) return node
  const children = node.props?.children ?? node.children
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findBar(child)
    if (found !== undefined) return found
  }
  return undefined
}
const collapsedBar = findBar(collapsed)
if (collapsedBar === undefined) throw new Error('collapsed render missing label button')
if (typeof collapsedBar.props.style?.color !== 'string') throw new Error('label must carry a level colour')
if (collapsedBar.props.style.color.includes('label-secondary')) {
  throw new Error('label must not fall back to the neutral secondary colour')
}

// Expanded popover (force every useState call: open=true, sent=false, preset=ptc).
let draft
stateQueue.push(true, false, 'ptc', 'deepseek/deepseek-chat')
const expanded = render({ inputActions: { setDraft: (value) => { draft = value }, submit() {} } })
const expandedText = JSON.stringify(expanded)
assert.match(expandedText, /续接指令入队/)
if (!expandedText.includes('dsh-handoff-pop')) throw new Error('expanded render missing popover')
if (!expandedText.includes('dsh-handoff-metric')) throw new Error('expanded render missing metric rows')
if (!expandedText.includes('dsh-handoff-actions')) throw new Error('expanded render missing actions')
if (!expandedText.includes('dsh-handoff-mode-select')) throw new Error('expanded render missing mode picker')
if (!expandedText.includes('下个会话模型')) throw new Error('expanded render missing model picker')

// The chosen mode must reach the draft prompt as an explicit agentPreset id.
function findPrimary(node) {
  if (node === null || typeof node !== 'object') return undefined
  if (typeof node.props?.className === 'string' && node.props.className.includes('dsh-handoff-button-primary')) return node
  const children = node.props?.children ?? node.children
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findPrimary(child)
    if (found !== undefined) return found
  }
  return undefined
}
const primary = findPrimary(expanded)
if (primary === undefined) throw new Error('missing primary action')
primary.props.onClick()
if (typeof draft !== 'string' || !draft.includes('agentPreset: "ptc"')) {
  throw new Error(`handoff draft did not carry the chosen preset: ${String(draft)}`)
}
if (!draft.includes('把 model 设为 "deepseek/deepseek-chat"')) {
  throw new Error(`handoff draft did not carry the chosen model: ${String(draft)}`)
}

// Disabled rows keep their counts, without a threshold comparison or a progress bar.
const off = (...ids) => view.metrics.map(row => ids.includes(row.id) ? { ...row, enabled: false } : row)
stateQueue.push(true)
const mixed = render({ useProjection: () => ({ ...view, metrics: off('steps', 'context') }) })
assert.equal(findRing(mixed), undefined)
const mixedText = JSON.stringify(mixed)
assert.equal(mixedText.match(/"className":"dsh-handoff-track"/g)?.length, 1)
assert.equal(mixedText.match(/阈值已关闭/g)?.length, 2)
assert.ok(findByText(mixed, ' / 20'))
assert.ok(findByText(mixed, '520'))
assert.ok(findByText(mixed, '62%'))
assert.equal(findByText(mixed, ' / 500'), undefined)
assert.equal(findByText(mixed, ' / 60%'), undefined)
// Turn-only pressure says nothing about how much context is in use.
for (const [turn, level, message] of [
  [1, 'low', /均未达到留意阈值/],
  [10, 'watch', /有指标达到留意阈值/],
  [30, 'urgent', /完成当前动作后尽快交接/],
]) {
  stateQueue.push(true)
  const metrics = off('steps', 'context').map(row => row.id === 'turns' ? { ...row, value: turn, level } : row)
  const panel = render({ useProjection: () => ({ ...view, turn, level, ratio: 0.01, metrics }) })
  assert.match(JSON.stringify(panel), message)
}
stateQueue.push(true)
let submitted = false
const manual = render({
  useProjection: () => ({ ...view, level: 'low', metrics: off('turns', 'steps', 'context') }),
  inputActions: { setDraft(value) { assert.match(value, /仅手动交接/) }, submit() { submitted = true } },
})
assert.ok(findByText(manual, '仅手动交接'))
assert.match(JSON.stringify(manual), /所有压力阈值均已关闭/)
assert.doesNotMatch(JSON.stringify(manual), /"className":"dsh-handoff-track"/)
assert.equal(findPrimary(manual).props.disabled, false)
findPrimary(manual).props.onClick()
assert.equal(submitted, true)

// The handoff instruction itself is customisable. A saved edit on this device
// wins over the built-in wording and over the Host config.
const PROMPT_KEY = 'dsh-handoff-session.handoffPrompt'
store.set(PROMPT_KEY, '自定义：等级 {level}，上下文 {pct}，第 {turn} 轮第 {step} 步')
let customDraft
stateQueue.push(true, false, '', '')
const customExpanded = render({ inputActions: { setDraft: (value) => { customDraft = value }, submit() {} } })
findPrimary(customExpanded).props.onClick()
if (typeof customDraft !== 'string' || !customDraft.startsWith('自定义：等级 建议交接，上下文 62%，第 21 轮第 520 步')) {
  throw new Error(`custom prompt was not used: ${String(customDraft)}`)
}
store.delete(PROMPT_KEY)

// Without a saved edit the Host config wording is used, still with placeholders.
let configDraft
stateQueue.push(true, false, '', '')
const configExpanded = render({
  useProjection: () => ({ ...view, handoffPrompt: 'CFG {pct} / {turn}' }),
  inputActions: { setDraft: (value) => { configDraft = value }, submit() {} },
})
findPrimary(configExpanded).props.onClick()
if (typeof configDraft !== 'string' || !configDraft.startsWith('CFG 62% / 21')) {
  throw new Error(`configured prompt was not used: ${String(configDraft)}`)
}

// The editor renders a textarea, and Save writes the wording to this device.
stateQueue.push(true, false, '', '', true, '保存我 {level}')
const editingRender = render({})
const editingText = JSON.stringify(editingRender)
if (!editingText.includes('dsh-handoff-prompt-input')) throw new Error('prompt editor missing textarea')
function findByText(node, text) {
  if (node === null || typeof node !== 'object') return undefined
  if (node.props?.children === text) return node
  const children = node.props?.children ?? node.children
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findByText(child, text)
    if (found !== undefined) return found
  }
  return undefined
}
const saveButton = findByText(editingRender, '保存')
if (saveButton === undefined) throw new Error('prompt editor missing save button')
saveButton.props.onClick()
if (store.get(PROMPT_KEY) !== '保存我 {level}') {
  throw new Error(`saved prompt was not stored: ${String(store.get(PROMPT_KEY))}`)
}
store.delete(PROMPT_KEY)

// Handoff already completed.
const succeeded = render({ useProjection: () => ({ ...view, handoffSucceeded: true }) })
if (!JSON.stringify(succeeded).includes('dsh-handoff-root')) throw new Error('succeeded render failed')

// No projection yet.
const waiting = render({ useProjection: () => undefined })
if (!JSON.stringify(waiting).includes('dsh-handoff-bar-muted')) throw new Error('waiting render failed')

// The bundle form edits only changed fields and keeps the original revision.
{
  const patch = readFileSync(join(here, 'cordis.patch.yml'), 'utf8')
  const fields = [...patch.matchAll(/^        (\w+):/gm)].map(m => m[1])
  assert.match(patch, /^        autoArchiveOldSession: true$/m)
  let snapshot = { status: 'ready', revision: 7, writable: true,
    value: { handoffDir: '.dsh/handoffs', autoHandoff: true, autoOpenNewSession: true, autoArchiveOldSession: true,
      turnsWatch: 10, turnsSoft: 20, turnsUrgent: 30, stepsWatch: 250, stepsSoft: 500, stepsUrgent: 900,
      contextWatch: 0.4, contextSoft: 0.6, contextUrgent: 0.85, coldCacheBoost: 0.5,
      contextTokensWatch: 48000, contextTokensSoft: 100000, contextTokensUrgent: 160000 } }
  let page
  const writes = []
  const form = { getSnapshot: () => snapshot, mutate: async (...args) => { writes.push(args); return true } }
  moduleFace.apply({ ...ctx, inject(names, use) {
    assert.deepEqual(names, ['configForms'])
    use({
      configForms: { get(id) { assert.equal(id, 'session-handoff'); return form } },
      slots: {
        inject(name, register) { assert.equal(name, 'plugins.bundle.config'); register() },
        register(options, component) { assert.equal(options.key, loaded.id); page = component },
      },
    })
  } })
  React.useSyncExternalStore = (_, read) => read()
  const state = []
  let cursor
  React.useState = initial => {
    const i = cursor++
    return [state[i] ?? initial, value => { state[i] = value }]
  }
  function editSettings() {
    cursor = 0
    const tree = page({ view: 'page' })
    const controls = {}
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit)
      if (!node?.props) return
      if (node.props.name) controls[node.props.name] = node.props
      visit(node.props.children)
    }
    visit(tree)
    return { controls, tree, submit: () => tree.props.onSubmit({ preventDefault() {} }) }
  }
  assert.deepEqual(Object.keys(editSettings().controls).sort(), fields.sort())
  assert.match(JSON.stringify(editSettings().tree), /各层未确认完成的任务也会列入索引/)
  editSettings().controls.autoHandoff.onChange({ target: { checked: false } })
  const ratio = value => editSettings().controls.contextSoft.onChange({ target: { value: String(value), valueAsNumber: value } })
  ratio('')
  assert.equal(editSettings().controls.contextSoft.required, true)
  assert.doesNotMatch(JSON.stringify(editSettings().tree), /应满足/)
  ratio(0.3)
  assert.match(JSON.stringify(editSettings().tree), /上下文占比应满足/)
  await editSettings().submit()
  assert.equal(writes.length, 0)
  ratio(0.7)
  await editSettings().submit()
  assert.deepEqual(writes, [[[{ op: 'set', path: ['autoHandoff'], value: false }, { op: 'set', path: ['contextSoft'], value: 0.7 }], 7]])
  const archive = editSettings().controls.autoArchiveOldSession
  assert.equal(archive.role, 'switch')
  assert.equal(archive.checked, true)
  archive.onChange({ target: { checked: false } })
  assert.equal(editSettings().controls.autoArchiveOldSession.checked, false)
  assert.equal(editSettings().controls.autoOpenNewSession.checked, true)
  await editSettings().submit()
  assert.deepEqual(writes[1], [[{ op: 'set', path: ['autoArchiveOldSession'], value: false }], 7])
  ratio(0.8)
  snapshot = { ...snapshot, revision: 8 }
  await editSettings().submit()
  assert.equal(writes.length, 2)

  state.length = 0
  const toggle = (key, checked) => editSettings().controls[key].onChange({ target: { checked } })
  for (const key of ['turnsEnabled', 'stepsEnabled', 'contextEnabled']) {
    const control = editSettings().controls[key]
    assert.equal(control.role, 'switch')
    assert.equal(control.checked, true) // Legacy config without flags.
    toggle(key, false)
    const { controls } = editSettings()
    for (const [name, input] of Object.entries(controls)) {
      if (input.type !== 'number') continue
      const group = name === 'coldCacheBoost' || name.startsWith('context') ? 'context' : name.replace(/(Watch|Soft|Urgent)$/, '')
      assert.equal(input.disabled, key === group + 'Enabled', name)
      assert.equal(input.value, snapshot.value[name])
    }
    toggle(key, true)
    await editSettings().submit()
    assert.equal(writes.length, 2)
  }
  ratio(0.3)
  editSettings().controls.coldCacheBoost.onChange({ target: { value: '' } })
  toggle('contextEnabled', false)
  assert.doesNotMatch(JSON.stringify(editSettings().tree), /应满足/)
  assert.match(JSON.stringify(editSettings().tree), /要保存修改，请先重新启用/)
  assert.equal(editSettings().controls.contextSoft.value, 0.6)
  assert.equal(editSettings().controls.coldCacheBoost.value, 0.5)
  toggle('contextEnabled', true)
  assert.match(JSON.stringify(editSettings().tree), /上下文占比应满足/)
  toggle('contextEnabled', false)
  await editSettings().submit()
  assert.deepEqual(writes[2], [[{ op: 'set', path: ['contextEnabled'], value: false }], 8])
  snapshot = { ...snapshot, revision: 9, value: { ...snapshot.value, contextEnabled: false } }
  assert.equal(editSettings().controls.contextTokensSoft.disabled, true)
  toggle('contextEnabled', true)
  assert.equal(editSettings().controls.contextTokensSoft.disabled, false)
  assert.equal(editSettings().controls.contextSoft.value, 0.6)
  await editSettings().submit()
  assert.deepEqual(writes[3], [[{ op: 'set', path: ['contextEnabled'], value: true }], 9])
}

console.log('client selftest: ok')

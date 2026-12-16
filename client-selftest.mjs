/**
 * Client-half smoke test without a browser.
 *
 * It exercises the module contract (window.__ModuleLoader__.load), the slot
 * registration, and a full render of both the compact strip and the expanded
 * popover. React is replaced by an eager, hook-compatible stub, so this is a
 * logic test rather than a pixel test.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, 'client.js'), 'utf8')

let loaded
const stateQueue = []
// Which useState slot the render currently asks about, plus whatever a setter has
// committed for a slot since the last seed. SLOT_EMPTY in a seed means "this slot is
// not scripted for this render, use the committed value or the component's own
// initial".
const SLOT_EMPTY = Symbol('state-slot-empty')
let hookCursor = 0
const stateOverrides = []
// Every useState write the component attempts, in order: the only way to see what
// an asynchronous read decided in a stub that never re-renders.
const stateWrites = []
// Disposers returned by the eagerly-run effects, drained at the end of the file.
const effectDisposers = []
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
    // A slot may be seeded for one render (stateQueue) or carry the value a setter
    // committed during an earlier render (stateOverrides). Seeds win over commits so
    // a scenario always starts from the state it asked for; once the scenario drives
    // a click, the committed value is what the next render must show - that is the
    // only way to prove the panel repaints itself instead of waiting for a reload.
    const slot = hookCursor++
    const forced = stateQueue.shift()
    const committed = slot < stateOverrides.length ? stateOverrides[slot] : undefined
    const value = forced === undefined || forced === SLOT_EMPTY
      ? (committed === undefined ? initial : committed)
      : forced
    return [value, (next) => {
      const resolved = typeof next === 'function' ? next(value) : next
      stateOverrides[slot] = resolved
      stateWrites.push({ base: value, next: resolved })
    }]
  },
  useEffect(fn) {
    // Effects run once, eagerly, the way a mount does: the panel kicks its reads
    // from an effect, and a stub that ignored effects could never prove those
    // calls happen. Disposers are drained at the end of the file.
    try {
      const dispose = fn()
      if (typeof dispose === 'function') effectDisposers.push(dispose)
    } catch {}
  },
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

// Regression guard for the defect that made the panel useless: Cordis only builds
// `ctx.remote` for namespaces the client entry declares in its OWN inject list, and
// a missing 'remote.models' / 'remote.settings' entry does not throw anywhere - it
// just leaves the model list empty forever. Assert the declaration twice: on the
// module face and on the source text, so trimming or renaming the list fails here.
const REQUIRED_INJECT = ['slots', 'remote', 'remote.models', 'remote.settings']
for (const name of REQUIRED_INJECT) {
  if (!moduleFace.inject.includes(name)) {
    throw new Error(`client module must inject '${name}', got ${JSON.stringify(moduleFace.inject)}`)
  }
}
const injectLiteral = /inject:\s*\[([^\]]*)\]/.exec(source)
if (injectLiteral === null) throw new Error('no inject list literal found in client.js')
for (const name of REQUIRED_INJECT) {
  if (!injectLiteral[1].includes(`'${name}'`)) {
    throw new Error(`client.js must declare '${name}' in its inject list: ${injectLiteral[1]}`)
  }
}

// Regression guard for the envelope defect that cost a live test round: the
// RemoteResult success branch is `{ ok: true, value }` - unwrapping `.data`
// silently yields undefined. Assert the fix on the source text, not just on
// behaviour: no code path may read `.data` off a remote result, and the
// unwrap must return `.value`.
if (/value\.data\b/.test(source)) {
  throw new Error('unwrapRemote must read the envelope field `value`, never `.data`')
}
if (!/return\s+value\.value\b/.test(source)) {
  throw new Error('unwrapRemote must return the envelope field `value`')
}

// The settings revision is internal bookkeeping (expected-revision on writes);
// it must never return to the visible panel text.
if (/autoRevision/.test(source)) {
  throw new Error('client.js must not keep an autoRevision display string; the revision number is internal')
}
// A missing settings row (autoNoRow) must stay worded apart from an unconfirmed
// write: the row-missing strings may not talk about writes at all.
const noRowLiteral = /autoNoRow:\s*'([^']*)'/.exec(source)
if (noRowLiteral === null) throw new Error('client.js lost its autoNoRow wording')
if (/写入|write/.test(noRowLiteral[1])) {
  throw new Error('the no-settings-row wording must not mention writes (the case (a) / case (b) split)')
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

// Emulate the Cordis rule instead of handing the component a god-mode context: a
// bundle may only read what it declared. An undeclared namespace throws inside the
// component's guarded lookup - which is how the live app behaves - so with the
// catalog and settings assertions further down, a forgotten declaration fails here.
const remoteServices = {}
function requireDeclared(name) {
  if (!moduleFace.inject.includes(name)) {
    throw new Error(`the client bundle reads '${name}' without declaring it in inject`)
  }
}
Object.defineProperty(ctx, 'remote', {
  get() {
    requireDeclared('remote')
    return new Proxy({}, {
      get(_target, key) {
        if (typeof key !== 'string') return undefined
        requireDeclared(`remote.${key}`)
        return remoteServices[key]
      },
    })
  },
})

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
}

function render(props) {
  // A render walks the hook slots in order, so the cursor restarts here; anything a
  // setter committed since the scenario's seed then flows back into the render - the
  // only way to see the panel repaint itself.
  hookCursor = 0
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
function findPip(node) {
  if (node === null || typeof node !== 'object') return undefined
  const className = node.props?.className
  if (typeof className === 'string' && className.split(' ').includes('dsh-handoff-pip')) return node
  const children = node.props?.children ?? node.children
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findPip(child)
    if (found !== undefined) return found
  }
  return undefined
}

const collapsedPip = findPip(collapsed)
if (collapsedPip === undefined) throw new Error('collapsed render missing status pip')
if (collapsedPip.props['data-level'] !== 'recommended') {
  throw new Error(`unexpected pip level: ${String(collapsedPip.props['data-level'])}`)
}
if (collapsedPip.props['aria-hidden'] !== 'true') throw new Error('status pip must be aria-hidden')
if (typeof collapsedPip.props.style?.background !== 'string') throw new Error('status pip missing colour')

const lowPip = findPip(render({ useProjection: () => ({ ...view, level: 'low' }) }))
if (lowPip?.props['data-level'] !== 'low') throw new Error('healthy level must use the low pip')
const urgentPip = findPip(render({ useProjection: () => ({ ...view, level: 'urgent' }) }))
if (urgentPip?.props['data-level'] !== 'urgent') throw new Error('urgent level must use the urgent pip')
const pendingPip = findPip(render({ useProjection: () => ({ ...view, handoffPending: true }) }))
if (pendingPip?.props['data-level'] !== 'pending') throw new Error('pending handoff must use the pending pip')
const donePip = findPip(render({ useProjection: () => ({ ...view, handoffSucceeded: true }) }))
if (donePip?.props['data-level'] !== 'done') throw new Error('completed handoff must use the done pip')
// Regression guard: --dsw-alias-brand-primary resolves to neutral-bluish-1000
// (near black) in the DSH light palette, which painted the watch pip black.
const watchPip = findPip(render({ useProjection: () => ({ ...view, level: 'watch' }) }))
if (watchPip?.props['data-level'] !== 'watch') throw new Error('watch level must use the watch pip')
const watchPipColor = String(watchPip?.props.style?.background ?? '')
if (watchPipColor.includes('brand-primary')) {
  throw new Error(`watch pip must not use the near-black brand token: ${watchPipColor}`)
}
if (!watchPipColor.includes('blue')) throw new Error(`watch pip must be blue: ${watchPipColor}`)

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
stateQueue.push(true, false, 'ptc', '')
const expanded = render({ inputActions: { setDraft: (value) => { draft = value }, submit() {} } })
const expandedText = JSON.stringify(expanded)
if (!expandedText.includes('dsh-handoff-pop')) throw new Error('expanded render missing popover')
if (!expandedText.includes('dsh-handoff-metric')) throw new Error('expanded render missing metric rows')
if (!expandedText.includes('dsh-handoff-actions')) throw new Error('expanded render missing actions')
if (!expandedText.includes('dsh-handoff-mode-select')) throw new Error('expanded render missing mode picker')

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

function walk(node, visit) {
  if (node === null || typeof node !== 'object') return
  visit(node)
  const children = node.props?.children ?? node.children
  for (const child of Array.isArray(children) ? children : [children]) walk(child, visit)
}

function findByRole(node, role) {
  let found
  walk(node, (item) => {
    if (found === undefined && item.props?.role === role) found = item
  })
  return found
}

function findByClass(node, className) {
  const found = []
  walk(node, (item) => {
    if (typeof item.props?.className === 'string' && item.props.className.split(' ').includes(className)) found.push(item)
  })
  return found
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

// The switch reaches the Host through the optional `remote.settings` service,
// looked up through the same side-channel the component factory uses. Its state
// comes from the settings row it reads (here false, while the projection default
// would be true), and a click writes the same row the settings page edits.
const settingsCalls = []
const settingsStub = {
  describe: async () => ({ ok: true, value: { namespaces: [{ ns: 'session-handoff', value: { autoHandoff: false }, revision: 7 }] } }),
  mutate: async (ns, patch, revision) => {
    settingsCalls.push({ ns, patch, revision })
    // A fresh view without a usable boolean: the panel must fall back to describe().
    return { ok: true, value: {} }
  },
}
requireDeclared('remote.settings')
remoteServices.settings = settingsStub
stateQueue.push(true, false, '', '', false, '', '', { value: false, revision: 7 }, null)
const switchRender = render({})
const switchButton = findByRole(switchRender, 'switch')
if (switchButton === undefined) throw new Error('panel missing the auto-handoff switch')
if (switchButton.props['aria-checked'] !== 'false') {
  throw new Error('the switch must show the value read from the settings row, not the projection default')
}
if (!JSON.stringify(switchRender).includes('当前值读自 DSH 设置')) {
  throw new Error('the panel must say where the displayed value came from')
}
switchButton.props.onClick()
await settle()
if (settingsCalls.length !== 1) throw new Error(`the switch must write exactly once, got ${settingsCalls.length}`)
const write = settingsCalls[0]
if (write.ns !== 'session-handoff') throw new Error(`settings namespace must be the profile entry id: ${String(write.ns)}`)
if (write.revision !== 7) throw new Error('the write must carry the revision it read')
const writeOp = Array.isArray(write.patch) ? write.patch[0] : undefined
if (writeOp?.op !== 'set' || (writeOp.path ?? []).join('/') !== 'autoHandoff' || writeOp.value !== true) {
  throw new Error(`unexpected settings patch: ${JSON.stringify(write.patch)}`)
}

// A stale revision is retried once against a freshly read revision.
let conflictAttempts = 0
const conflictStub = {
  describe: async () => ({ ok: true, value: { namespaces: [{ ns: 'session-handoff', value: { autoHandoff: true }, revision: 11 }] } }),
  mutate: async (ns, patch, revision) => {
    conflictAttempts += 1
    settingsCalls.push({ ns, patch, revision })
    if (conflictAttempts === 1) throw new Error('settings/conflict: stale revision')
    return { ok: true, value: {} }
  },
}
stateQueue.push(true, false, '', '', false, '', '', { value: true, revision: 7 }, null)
remoteServices.settings = conflictStub
const conflictSwitch = findByRole(render({}), 'switch')
conflictSwitch.props.onClick()
await settle()
await settle()
if (settingsCalls.length !== 3) throw new Error(`a conflict must be retried once, got ${settingsCalls.length} writes`)
if (settingsCalls[1].revision !== 7 || settingsCalls[2].revision !== 11) {
  throw new Error('the retry must re-read the revision instead of replaying the stale one')
}

// A failed read is shown to the user instead of being swallowed.
stateQueue.push(true, false, '', '', false, '', '', { value: null, error: 'settings service exploded' }, null)
const brokenRead = JSON.stringify(render({}))
if (!brokenRead.includes('settings service exploded')) throw new Error('a settings read failure must be surfaced')

// The model picker is always there. With no roster and no catalog answer it
// says so and offers only the inherit option, instead of vanishing.
stateQueue.push(true, false, '', '', false, '', '', null, null)
const emptyPickerRender = render({})
const pickerSelects = findByClass(emptyPickerRender, 'dsh-handoff-mode-select')
if (pickerSelects.length !== 2) throw new Error(`expected a preset picker and a model picker, got ${pickerSelects.length}`)
if (pickerSelects[1].props.disabled !== true) throw new Error('an empty model picker must be disabled, not silently usable')
if (!JSON.stringify(emptyPickerRender).includes('读不到任何模型')) throw new Error('an empty model picker must say why it is empty')

// A catalog answer wins over the projected roster and names the provider
// groups that could not be read.
const catalogState = {
  rows: [{ provider: 'demo-local', model: 'demo-small', label: 'Demo Local · demo-small' }],
  problems: ['demo-unavailable'],
  error: undefined,
}
let catalogDraft
stateQueue.push(true, false, '', 'demo-local/demo-small', false, '', '', null, catalogState)
const catalogRender = render({ inputActions: { setDraft: (value) => { catalogDraft = value }, submit() {} } })
const catalogText = JSON.stringify(catalogRender)
if (!catalogText.includes('Demo Local · demo-small')) throw new Error('the catalog label must reach the option')
if (!catalogText.includes('清单来自 DSH 当前可用的模型')) throw new Error('the panel must say the list came from the catalog')
if (!catalogText.includes('这些供应商没读到：demo-unavailable')) throw new Error('unreadable providers must be named')
findPrimary(catalogRender).props.onClick()
if (typeof catalogDraft !== 'string' || !catalogDraft.includes('"provider": "demo-local"')) {
  throw new Error(`the chosen model must reach the handoff draft: ${String(catalogDraft)}`)
}

// The catalog has to arrive through the declared `remote.models` namespace and in
// the RemoteResult envelope the Host answers with ({ ok, value } / { ok, error }).
// Both the payload mapping and the refusal reason must reach the panel state.
let catalogCalls = 0
remoteServices.models = {
  catalog: async () => {
    catalogCalls += 1
    return {
      ok: true,
      value: {
        default: { provider: 'demo-local', model: 'demo-small' },
        routableProviders: ['demo-local'],
        groups: [{
          id: 'demo-local',
          name: 'Demo Local',
          models: [{ id: 'demo-small', name: 'demo-small', reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' } }],
        }],
        failures: [{ id: 'demo-unavailable', name: 'Demo Unreachable', message: 'registry offline' }],
      },
    }
  },
}
stateWrites.length = 0
stateQueue.push(true, false, '', '', false, '', '', null, null)
render({})
await settle()
if (catalogCalls === 0) throw new Error('the panel must read the model list through remote.models.catalog()')
const catalogResult = stateWrites.map((entry) => entry.next).reverse().find((value) => Array.isArray(value?.rows))
if (catalogResult === undefined) throw new Error('the catalog answer must land in the panel state')
const catalogRow = catalogResult.rows[0]
if (catalogRow?.provider !== 'demo-local' || catalogRow?.model !== 'demo-small' || catalogRow?.label !== 'Demo Local · demo-small') {
  throw new Error(`group/model ids and names must map onto roster rows: ${JSON.stringify(catalogResult.rows)}`)
}
if ((catalogResult.problems ?? []).join(',') !== 'demo-unavailable') {
  throw new Error(`unreadable providers in the payload must be kept: ${JSON.stringify(catalogResult.problems)}`)
}

// Envelope regression (the live failure): a payload carrying BOTH the real `value`
// and a decoy `data` field - the panel must build its rows from `value` only.
remoteServices.models = {
  catalog: async () => ({
    ok: true,
    value: {
      default: { provider: 'demo-local', model: 'demo-small' },
      routableProviders: ['demo-local'],
      groups: [{ id: 'demo-local', name: 'Demo Local', models: [{ id: 'demo-small', name: 'demo-small' }] }],
      failures: [],
    },
    data: {
      default: { provider: 'decoy-0', model: 'fake' },
      routableProviders: ['decoy-0'],
      groups: [{ id: 'decoy-0', name: 'Decoy', models: [{ id: 'fake', name: 'fake' }] }],
      failures: [],
    },
  }),
}
stateWrites.length = 0
stateQueue.push(true, false, '', '', false, '', '', null, null)
render({})
await settle()
const decoyResult = stateWrites.map((entry) => entry.next).reverse().find((value) => Array.isArray(value?.rows))
if (decoyResult === undefined) throw new Error('the decoy-scenario catalog must land in the panel state')
if (decoyResult.rows.length !== 1 || decoyResult.rows[0].provider !== 'demo-local' || decoyResult.rows[0].model !== 'demo-small') {
  throw new Error(`rows must come from the envelope's \`value\`, not the decoy \`data\`: ${JSON.stringify(decoyResult.rows)}`)
}

// A refused catalog quotes the Host's own reason instead of pretending the list is
// simply empty - that difference is what tells the user to fix a provider key.
remoteServices.models = {
  catalog: async () => ({ ok: false, error: { code: 'models/unavailable', message: 'no route to the model registry' } }),
}
stateWrites.length = 0
stateQueue.push(true, false, '', '', false, '', '', null, null)
render({})
await settle()
const refused = stateWrites.map((entry) => entry.next).reverse().find((value) => typeof value?.error === 'string')
if (refused === undefined) throw new Error('a refused catalog must be recorded')
if (!refused.error.includes('models/unavailable') || !refused.error.includes('no route to the model registry')) {
  throw new Error(`the refusal code and reason must reach the panel: ${refused.error}`)
}

// A conflict whose RETRY returns a fresh namespace view carrying the requested
// value is confirmed from that view - the strongest signal - without any further
// describe() round. Count describes around the click to prove the short-circuit.
const conflictViewStub = {
  describeCalls: 0,
  writes: 0,
}
conflictViewStub.describe = async () => {
  conflictViewStub.describeCalls += 1
  return { ok: true, value: { namespaces: [{ ns: 'session-handoff', value: { autoHandoff: false }, revision: 30 }] } }
}
conflictViewStub.mutate = async (ns, patch, revision) => {
  conflictViewStub.writes += 1
  if (conflictViewStub.writes === 1) {
    return { ok: false, error: { code: 'settings/conflict', message: 'settings namespace changed since it was read', details: { ns, expected: revision, actual: 30 } } }
  }
  return { ok: true, value: { ns: 'session-handoff', value: { autoHandoff: true }, revision: 31 } }
}
remoteServices.settings = conflictViewStub
stateWrites.length = 0
stateQueue.push(true, false, '', '', false, '', '', { value: false, revision: 30 }, null)
const conflictViewSwitch = findByRole(render({}), 'switch')
await settle()
const describesBefore = conflictViewStub.describeCalls
conflictViewSwitch.props.onClick()
await settle()
await settle()
const describesAfter = conflictViewStub.describeCalls
// Exactly one describe may follow the click: the conflict retry's own revision
// re-read inside saveAutoHandoff. The CONFIRMATION must come from the write's
// returned view (it carries revision 31, which no describe ever answered).
if (describesAfter - describesBefore !== 1) {
  throw new Error(`only the conflict retry may re-read; confirmation must come from the write's own view (describes: ${describesAfter - describesBefore})`)
}
const confirmedFromView = stateWrites
  .map((entry) => entry.next)
  .reverse()
  .find((value) => value?.value === true && value?.revision === 31)
if (confirmedFromView === undefined) throw new Error('the fresh namespace view from the write must confirm the switch')
if (confirmedFromView.unconfirmed !== undefined || confirmedFromView.error !== undefined) {
  throw new Error('a write confirmed by its own returned view must not be marked unconfirmed')
}

// A rejected settings write is surfaced with its code and reason; the switch must
// not look like it worked.
remoteServices.settings = {
  describe: async () => ({ ok: true, value: { namespaces: [{ ns: 'session-handoff', value: { autoHandoff: true }, revision: 21 }] } }),
  mutate: async () => ({ ok: false, error: { code: 'settings/rejected', message: 'this bundle may not write settings' } }),
}
stateQueue.push(true, false, '', '', false, '', '', { value: true, revision: 21 }, null)
const rejectedSwitch = findByRole(render({}), 'switch')
stateWrites.length = 0
rejectedSwitch.props.onClick()
await settle()
await settle()
const rejected = stateWrites.map((entry) => entry.next).reverse().find((value) => typeof value?.error === 'string')
if (rejected === undefined) throw new Error('a rejected settings write must be surfaced')
if (!rejected.error.includes('settings/rejected') || !rejected.error.includes('this bundle may not write settings')) {
  throw new Error(`the rejection code and reason must reach the panel: ${rejected.error}`)
}

// The reported defect: after a click the switch kept showing the pre-click label.
// The display has to flip at once and then show whatever the Host confirms - and when
// the Host did not pick the change up, the panel has to say so instead of leaving a
// false 「开」 up.
// A re-render needs its seed again (the queue is drained after one render): keep the
// scripted slots, hand the rest back to whatever the component committed itself.
const repaintSeed = () => stateQueue.push(true, SLOT_EMPTY, SLOT_EMPTY, SLOT_EMPTY, SLOT_EMPTY, SLOT_EMPTY, SLOT_EMPTY, SLOT_EMPTY, SLOT_EMPTY)
remoteServices.settings = {
  describe: async () => ({ ok: true, value: { namespaces: [{ ns: 'session-handoff', value: { autoHandoff: true }, revision: 9 }] } }),
  mutate: async (ns, patch, revision) => {
    settingsCalls.push({ ns, patch, revision })
    return { ok: true, value: {} }
  },
}
stateQueue.push(true, false, '', '', false, '', '', { value: false, revision: 7 }, null)
const beforeClick = findByRole(render({}), 'switch')
if (beforeClick.props['aria-checked'] !== 'false') {
  throw new Error('the repaint scenario must start on the host-confirmed closed state')
}
beforeClick.props.onClick()
// No answer has come back yet: the panel must already show the state it asked for,
// otherwise the click looks dead exactly the way the user reported.
repaintSeed()
const optimisticNode = render({})
if (findByRole(optimisticNode, 'switch').props['aria-checked'] !== 'true') {
  throw new Error('the click must be visible immediately, before the host answers')
}
if (!JSON.stringify(optimisticNode).includes('保存中')) throw new Error('an in-flight write must say it is saving')
await settle()
repaintSeed()
const confirmedNode = render({})
if (findByRole(confirmedNode, 'switch').props['aria-checked'] !== 'true') {
  throw new Error('a confirmed write must flip the switch display without a page reload')
}
const confirmedText = JSON.stringify(confirmedNode)
if (!confirmedText.includes('开')) throw new Error('the closed label must become the open label')
if (!confirmedText.includes('当前值读自 DSH 设置')) throw new Error('the confirmed note must say the value was read from the DSH settings')
if (/修订|revision/i.test(confirmedText)) throw new Error('the visible note must not show the settings revision number')
if (confirmedText.includes('宿主没有取到')) throw new Error('a write the host confirmed must not warn about the host')

// A write can be accepted while the settings document still holds the old value. The
// switch then shows the OLD state and says plainly that the host did not apply it.
remoteServices.settings = {
  describe: async () => ({ ok: true, value: { namespaces: [{ ns: 'session-handoff', value: { autoHandoff: false }, revision: 12 }] } }),
  mutate: async () => ({ ok: true, value: {} }),
}
stateQueue.push(true, false, '', '', false, '', '', { value: false, revision: 12 }, null)
const stuckBefore = findByRole(render({}), 'switch')
if (stuckBefore.props['aria-checked'] !== 'false') {
  throw new Error('the unconfirmed-write scenario must start closed as well')
}
stuckBefore.props.onClick()
await settle()
repaintSeed()
const notAppliedNode = render({})
if (findByRole(notAppliedNode, 'switch').props['aria-checked'] !== 'false') {
  throw new Error('when the host still reports the old value the switch must not claim the new one')
}
const notAppliedText = JSON.stringify(notAppliedNode)
if (!notAppliedText.includes('宿主没有取到这次修改')) {
  throw new Error('the panel must say the host did not pick the change up')
}

// The honest split: when the settings document has NO row for our namespace at
// all (a host half loaded without a volatile declaration), the panel says the
// plugin has no settings entry - on load AND after an accepted-but-rowless
// write. It must never claim 「写入被接受」 here.
remoteServices.settings = {
  describe: async () => ({ ok: true, value: { namespaces: [] } }),
  mutate: async (ns, patch, revision) => {
    settingsCalls.push({ ns, patch, revision })
    return { ok: true, value: {} }
  },
}
// (i) no row, NO write: the mount-time read alone must land on the honest case.
const writesBeforeNoRow = settingsCalls.length
stateQueue.push(true, false, '', '', false, '', '', null, null)
render({})
await settle()
repaintSeed()
const noRowNode = render({})
const noRowText = JSON.stringify(noRowNode)
if (!noRowText.includes('DSH 里还没有这个插件的设置项')) {
  throw new Error('a missing settings row must be reported as the plugin having no settings entry')
}
if (noRowText.includes('写入被接受')) {
  throw new Error('a missing settings row must never be described as an accepted write')
}
if (settingsCalls.length !== writesBeforeNoRow) {
  throw new Error('opening the panel must not write anything')
}
// (ii) the write is accepted but the row never appears: still the missing-entry
// case, never the 「写入被接受了」 wording; the write path itself stays intact.
findByRole(noRowNode, 'switch').props.onClick()
await settle()
await settle()
repaintSeed()
const noRowAfterWriteText = JSON.stringify(render({}))
if (!noRowAfterWriteText.includes('DSH 里还没有这个插件的设置项')) {
  throw new Error('an accepted write into a namespace without a row must report the missing settings entry')
}
if (noRowAfterWriteText.includes('写入被接受')) {
  throw new Error('the panel must not claim an accepted write when no settings row exists')
}
if (settingsCalls[settingsCalls.length - 1].ns !== 'session-handoff') {
  throw new Error('the write path must still target the plugin namespace')
}

// A rejected write leaves the display at the last value the host confirmed and puts
// the Host's reason on screen, not only in the component state.
remoteServices.settings = {
  describe: async () => ({ ok: true, value: { namespaces: [{ ns: 'session-handoff', value: { autoHandoff: true }, revision: 21 }] } }),
  mutate: async () => ({ ok: false, error: { code: 'settings/rejected', message: 'this bundle may not write settings' } }),
}
stateQueue.push(true, false, '', '', false, '', '', { value: true, revision: 21 }, null)
const rejectedBefore = findByRole(render({}), 'switch')
rejectedBefore.props.onClick()
await settle()
await settle()
repaintSeed()
const rejectedNode = render({})
if (findByRole(rejectedNode, 'switch').props['aria-checked'] !== 'true') {
  throw new Error('a rejected write must leave the display at the last host-confirmed state')
}
const rejectedText = JSON.stringify(rejectedNode)
if (!rejectedText.includes('settings/rejected') || !rejectedText.includes('this bundle may not write settings')) {
  throw new Error('the host reason for a rejected write must be visible in the panel')
}

for (const dispose of effectDisposers.reverse()) {
  try {
    dispose()
  } catch {}
}

console.log('client selftest: ok')

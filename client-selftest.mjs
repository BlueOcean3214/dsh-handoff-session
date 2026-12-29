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
let statefulBucket = null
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
    if (statefulBucket !== null) {
      const bucket = statefulBucket
      const index = bucket.index++
      if (!(index in bucket.values)) {
        bucket.values[index] = typeof initial === 'function' ? initial() : initial
      }
      return [
        bucket.values[index],
        (next) => {
          bucket.values[index] = typeof next === 'function' ? next(bucket.values[index]) : next
        },
      ]
    }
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
  useMemo(fn) {
    return fn()
  },
  useSyncExternalStore(subscribe, getSnapshot) {
    if (typeof subscribe === 'function') {
      const unsubscribe = subscribe(() => {})
      if (typeof unsubscribe === 'function') unsubscribe()
    }
    return getSnapshot()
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
if (!moduleFace.inject.includes('configForms')) {
  throw new Error('client module must inject configForms so the panel shares plugin settings')
}

let registration
let settingsRegistration
let zhDict
let enDict
const injectedSlots = []
const disposed = []
const ctx = {
  logger: { warn() {}, error() {} },
  effect(fn) {
    disposed.push(fn())
    return () => {}
  },
  locale: {
    bind: () => undefined,
    register(namespace, language, dictionary) {
      if (namespace === 'session-handoff' && language === 'zh') zhDict = dictionary
      if (namespace === 'session-handoff' && language === 'en') enDict = dictionary
      return () => {}
    },
  },
  slots: {
    inject(name, factory) {
      if (name !== 'conversation.composer.dock' && name !== 'plugins.row.config') {
        throw new Error(`unexpected slot: ${name}`)
      }
      injectedSlots.push(name)
      factory()
    },
    register(options, component) {
      if (options.name === 'plugins.row.config') settingsRegistration = { options, component }
      else registration = { options, component }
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
if (settingsRegistration === undefined) throw new Error('no plugins.row.config registration')
if (settingsRegistration.options.name !== 'plugins.row.config') throw new Error('unexpected settings slot name')
if (settingsRegistration.options.key !== 'dsh-handoff-session#session-handoff') {
  throw new Error(`unexpected settings slot key: ${String(settingsRegistration.options.key)}`)
}
if (typeof settingsRegistration.component !== 'function') throw new Error('settings slot component is not a function')
if (!injectedSlots.includes('plugins.row.config')) throw new Error('plugin config slot was not injected')
if (!injectedSlots.includes('conversation.composer.dock')) throw new Error('composer dock slot was not injected')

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

// The dock percentage defaults to auto: hidden at low pressure, but still in
// the tooltip, and configurable to always/never or hidden with showContext.
const lowCollapsed = render({ useProjection: () => ({ ...view, level: 'low', ratio: 0.09 }) })
const lowCollapsedText = JSON.stringify(lowCollapsed)
if (countClass(lowCollapsed, 'dsh-handoff-pct') !== 0) throw new Error('auto percentage must be hidden at low pressure')
if (!lowCollapsedText.includes('上下文 9%')) throw new Error('low-pressure tooltip must keep the percentage')
const alwaysPct = render({ useProjection: () => ({ ...view, level: 'low', ratio: 0.09, percentDisplay: 'always' }) })
if (countClass(alwaysPct, 'dsh-handoff-pct') !== 1) throw new Error('always percentage must be visible at low pressure')
const neverPct = render({ useProjection: () => ({ ...view, percentDisplay: 'never' }) })
if (countClass(neverPct, 'dsh-handoff-pct') !== 0) throw new Error('never percentage must stay hidden')
const hiddenContext = render({ useProjection: () => ({ ...view, showContext: false }) })
if (countClass(hiddenContext, 'dsh-handoff-pct') !== 0) throw new Error('showContext false must hide the percentage')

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
if (!expandedText.includes('dsh-handoff-pop')) throw new Error('expanded render missing popover')
if (!expandedText.includes('dsh-handoff-metric')) throw new Error('expanded render missing metric rows')
if (!expandedText.includes('dsh-handoff-actions')) throw new Error('expanded render missing actions')
if (!expandedText.includes('dsh-handoff-mode-select')) throw new Error('expanded render missing mode picker')
if (!expandedText.includes('下个会话模型')) throw new Error('expanded render missing model picker')

function countClass(node, className) {
  if (node === null || typeof node !== 'object') return 0
  let count = typeof node.props?.className === 'string'
    && node.props.className.split(' ').includes(className) ? 1 : 0
  const children = node.props?.children ?? node.children
  for (const child of Array.isArray(children) ? children : [children]) count += countClass(child, className)
  return count
}

stateQueue.push(true, false, '', '')
const hiddenTurns = render({ useProjection: () => ({ ...view, showTurns: false }) })
if (countClass(hiddenTurns, 'dsh-handoff-metric') !== 2) throw new Error('showTurns false must keep two metric rows')
stateQueue.push(true, false, '', '')
const hiddenMetrics = render({ useProjection: () => ({ ...view, showTurns: false, showSteps: false, showContext: false }) })
if (countClass(hiddenMetrics, 'dsh-handoff-metric') !== 0) throw new Error('all metric display switches off must hide every row')
if (countClass(hiddenMetrics, 'dsh-handoff-metrics') !== 0) throw new Error('empty metrics container must not render')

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

// ---- Simplified health panel ----------------------------------------------
// Display switches live in the plugin settings (Host config), not on the
// health panel. The panel shows status, metrics and actions; the less-used
// mode, model and prompt options sit in a native, keyboard-accessible details.
function findAllByClass(node, className, out = []) {
  if (node === null || typeof node !== 'object') return out
  if (typeof node.props?.className === 'string' && node.props.className.split(' ').includes(className)) out.push(node)
  const children = node.props?.children ?? node.children
  for (const child of Array.isArray(children) ? children : [children]) findAllByClass(child, className, out)
  return out
}
function hasRole(node, role) {
  if (node === null || typeof node !== 'object') return false
  if (node.props?.role === role) return true
  const children = node.props?.children ?? node.children
  return (Array.isArray(children) ? children : [children]).some((child) => hasRole(child, role))
}

stateQueue.push(true, false, '', '')
const simplified = render({})
const morePanels = findAllByClass(simplified, 'dsh-handoff-more')
if (morePanels.length !== 1 || morePanels[0].type !== 'details') throw new Error('expanded panel must contain one native details for more options')
const morePanel = morePanels[0]
const summary = findAllByClass(morePanel, 'dsh-handoff-more-summary')[0]
if (summary?.type !== 'summary' || summary.props.children !== '更多选项') throw new Error('details must use a native summary labeled 更多选项')
if (countClass(morePanel, 'dsh-handoff-mode-select') !== 2) throw new Error('mode and model pickers must be inside More options')
if (countClass(morePanel, 'dsh-handoff-prompt') !== 1) throw new Error('prompt editor must be inside More options')
if (countClass(morePanel, 'dsh-handoff-actions') !== 0) throw new Error('handoff actions must stay outside More options')
if (countClass(morePanel, 'dsh-handoff-config') !== 0) {
  throw new Error('panel must not contain a separate thresholds disclosure')
}
if (countClass(simplified, 'dsh-handoff-settings') !== 0) {
  throw new Error('panel must not embed the full 13-field settings form')
}
const simplifiedTriggers = findAllByClass(simplified, 'dsh-handoff-threshold-trigger')
if (simplifiedTriggers.length !== 3) {
  throw new Error('panel must expose inline threshold triggers, got ' + simplifiedTriggers.length)
}
for (const control of simplifiedTriggers) {
  if (control.type !== 'button' || control.props.disabled !== true) {
    throw new Error('inline thresholds must be disabled buttons when configForms is unavailable')
  }
}
if (!settingsText(simplified).includes('当前无法读取插件配置。')) {
  throw new Error('panel must explain when configForms is unavailable')
}
if (findPrimary(simplified) === undefined) throw new Error('primary handoff action must stay directly visible')
if (countClass(simplified, 'dsh-handoff-metrics') !== 1) throw new Error('health metrics must stay directly visible')
for (const removed of ['dsh-handoff-display', 'dsh-handoff-switch', 'dsh-handoff-segment', 'dsh-handoff-display-reset', 'dsh-handoff-flow', 'dsh-handoff-note']) {
  if (countClass(simplified, removed) !== 0) throw new Error(`obsolete panel element must not render: ${removed}`)
}
if (hasRole(simplified, 'switch')) throw new Error('health panel must not expose display switches')
if (JSON.stringify(simplified).includes('长会话的健康检查')) throw new Error('decorative subtitle must be removed')
if ('dsh-handoff-session.display' in store) throw new Error('simplified panel must not write display preferences to localStorage')

// A preference left by the removed 0.12.1 UI is ignored: the Host projection
// is the only source for which metrics exist and how the dock percentage shows.
const LEGACY_DISPLAY_KEY = 'dsh-handoff-session.display'
store.set(LEGACY_DISPLAY_KEY, JSON.stringify({ showTurns: false, showSteps: false, showContext: false, percentDisplay: 'never' }))
stateQueue.push(true, false, '', '')
const legacyIgnored = render({})
if (countClass(legacyIgnored, 'dsh-handoff-metric') !== 3) throw new Error('legacy per-device display override must be ignored')
if (countClass(legacyIgnored, 'dsh-handoff-pct') !== 1) throw new Error('legacy display override must not hide the dock percentage')
store.delete(LEGACY_DISPLAY_KEY)

// Host display options remain available for profile setups; they never add UI
// back to the panel. Hidden context always hides the dock percentage.
const hiddenContextAlways = render({ useProjection: () => ({ ...view, showContext: false, percentDisplay: 'always' }) })
if (countClass(hiddenContextAlways, 'dsh-handoff-pct') !== 0) throw new Error('showContext false must hide the percentage even in always mode')
const hiddenBar = findBar(render({ useProjection: () => ({ ...view, showTurns: false }) }))
if (String(hiddenBar.props.title).includes('轮数') || String(hiddenBar.props['aria-label']).includes('轮数')) throw new Error('hidden turn metric must not remain in the dock tooltip')

// ---- Context ratio, absolute Token pressure and effective ratio -------------
// A tiny context ratio can drive an amber handoff status through the absolute
// Token threshold. Keep the ratio bar green and explain the driver in its own
// row; each value is coloured by its own level.
for (const key of ['token', 'effectiveContext', 'tokenThresholds', 'thresholdsTitle']) {
  if (typeof zhDict?.[key] !== 'string' || zhDict[key] === '') throw new Error('missing Chinese health copy: ' + key)
  if (typeof enDict?.[key] !== 'string' || enDict[key] === '') throw new Error('missing English health copy: ' + key)
}
const GREEN = 'var(--dsw-alias-state-success-primary, #16a34a)'
const AMBER = 'var(--dsw-alias-state-warn-primary, #d97706)'
const tokenDrivenView = {
  ...view,
  turn: 2,
  step: 50,
  ratio: 0.1,
  effectiveRatio: 0.1,
  tokenCount: 1120000,
  tokenLevel: 'recommended',
  ratioLevel: 'low',
  level: 'recommended',
  contextTokensWatch: 480000,
  contextTokensSoft: 1000000,
  contextTokensUrgent: 1600000,
  metrics: [
    { id: 'turns', value: 2, watch: 10, soft: 20, urgent: 30, level: 'low' },
    { id: 'steps', value: 50, watch: 250, soft: 500, urgent: 900, level: 'low' },
    { id: 'context', value: 0.1, watch: 0.4, soft: 0.6, urgent: 0.85, level: 'recommended' },
  ],
}
stateQueue.push(true, false, '', '')
const tokenDriven = render({ useProjection: () => tokenDrivenView })
const tokenDrivenFills = findAllByClass(tokenDriven, 'dsh-handoff-fill')
if (tokenDrivenFills.length !== 3) throw new Error('token-driven render must keep three metric bars')
if (tokenDrivenFills[2].props.style.background !== GREEN) throw new Error('10% context ratio must stay green when only Token pressure is high')
const tokenRows = findAllByClass(tokenDriven, 'dsh-handoff-metric-token')
if (tokenRows.length !== 1) throw new Error('Token pressure must render its own detail row')
const tokenRow = tokenRows[0]
const tokenRowValue = tokenRow.props.children[1]
if (tokenRowValue.props.children[0].props.children !== '1.1M') throw new Error('Token row must show the current count')
const tokenThresholdTrigger = tokenRowValue.props.children[2]
if (tokenThresholdTrigger?.type !== 'button' || tokenThresholdTrigger.props.className !== 'dsh-handoff-threshold-trigger' || tokenThresholdTrigger.props.children !== '1M') throw new Error('Token row must expose the recommended threshold as an inline trigger')
if (tokenRowValue.props.style.color !== AMBER) throw new Error('Token row must be amber when it alone recommends handoff')
if (tokenRow.props.title !== 'Token 阈值：留意 480k · 建议 1M · 尽快 1.6M') throw new Error('Token row tooltip must explain all three thresholds: ' + String(tokenRow.props.title))
const contextBar = findAllByClass(tokenDriven, 'dsh-handoff-metric')[2]
const contextHead = findAllByClass(contextBar, 'dsh-handoff-metric-head')[0]
if (contextHead.props.children[1].props.children[0].props.children !== '10%') throw new Error('context row must keep showing the raw ratio')
if (contextHead.props.children[1].props.children[2].props.children !== '60%' || contextHead.props.children[1].props.children[2].type !== 'button') throw new Error('context row must show the percentage threshold as an inline trigger')
const tokenDrivenBar = findBar(tokenDriven)
if (!String(tokenDrivenBar.props.title).includes('上下文 10%') || !String(tokenDrivenBar.props.title).includes('Token 1.1M')) throw new Error('dock tooltip must state both ratio and Token pressure: ' + String(tokenDrivenBar.props.title))
if (!String(tokenDrivenBar.props['aria-label']).includes('Token 1.1M')) throw new Error('dock aria-label must include Token pressure')
if (countClass(tokenDriven, 'dsh-handoff-pct') !== 1) throw new Error('recommended status must still show the dock percentage in auto mode')

// A cold cache raises the effective ratio. The raw ratio bar stays green while
// the effective row and dock tooltip name the boosted value that drove status.
stateQueue.push(true, false, '', '')
const coldBoosted = render({ useProjection: () => ({
  ...tokenDrivenView,
  ratio: 0.1,
  effectiveRatio: 0.62,
  ratioLevel: 'recommended',
  tokenCount: 200000,
  tokenLevel: 'low',
  metrics: tokenDrivenView.metrics.map((metric) => metric.id === 'context' ? { ...metric, level: 'recommended' } : metric),
}) })
if (findAllByClass(coldBoosted, 'dsh-handoff-fill')[2].props.style.background !== GREEN) throw new Error('cold-cache boost must not paint the raw 10% ratio bar amber')
const effectiveRows = findAllByClass(coldBoosted, 'dsh-handoff-metric-effective')
if (effectiveRows.length !== 1) throw new Error('cold-cache boost must render an effective-context row')
if (effectiveRows[0].props.children[1].props.children !== '62%' || effectiveRows[0].props.children[1].props.style.color !== AMBER) throw new Error('effective context row must show 62% in amber')
const lowTokenRow = findAllByClass(coldBoosted, 'dsh-handoff-metric-token')[0]
if (lowTokenRow.props.children[1].props.children[0].props.children !== '200k' || lowTokenRow.props.children[1].props.children[2].props.children !== '1M' || lowTokenRow.props.children[1].props.style.color !== GREEN) throw new Error('healthy Token row must stay green while below its watch threshold')
const coldBar = findBar(coldBoosted)
if (!String(coldBar.props.title).includes('上下文 10%') || !String(coldBar.props.title).includes('有效上下文 62%') || String(coldBar.props.title).includes('Token 200k')) throw new Error('dock tooltip must explain the cold-cache boost and omit non-pressuring Token counts: ' + String(coldBar.props.title))

// Hiding context removes the ratio bar, both context details, and their dock
// tooltip fragments together.
stateQueue.push(true, false, '', '')
const tokensHidden = render({ useProjection: () => ({ ...tokenDrivenView, showContext: false }) })
if (findAllByClass(tokensHidden, 'dsh-handoff-metric-token').length !== 0) throw new Error('hidden context must hide its Token detail row')
const tokensHiddenBar = findBar(tokensHidden)
if (String(tokensHiddenBar.props.title).includes('上下文') || String(tokensHiddenBar.props.title).includes('Token')) throw new Error('hidden context must remove Token details from dock tooltip')

// ---- Threshold settings form (plugins.row.config) --------------------------
// DSH 0.4.0-rc.1 does not auto-render a Config schema. The client registers
// its own row-config component; these tests drive the same props the Plugin
// Manager passes and verify the profile patch operations it sends.
const SETTINGS_DEFAULTS = {
  turnsWatch: 10, turnsSoft: 20, turnsUrgent: 30,
  stepsWatch: 250, stepsSoft: 500, stepsUrgent: 900,
  contextWatch: 0.4, contextSoft: 0.6, contextUrgent: 0.85,
  contextTokensWatch: 480000, contextTokensSoft: 1000000, contextTokensUrgent: 1600000,
  coldCacheBoost: 0.5,
}
const SETTINGS_KEYS = Object.keys(SETTINGS_DEFAULTS)
const tSettings = (key) => zhDict?.[key] ?? key
const tSettingsEn = (key) => enDict?.[key] ?? key
function settingsText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (typeof node !== 'object') return ''
  const children = node.props?.children ?? node.children
  return (Array.isArray(children) ? children : [children]).map(settingsText).join(' ')
}
function settingsById(node, id) {
  if (node === null || typeof node !== 'object') return undefined
  if (node.props?.id === id) return node
  const children = node.props?.children ?? node.children
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = settingsById(child, id)
    if (found !== undefined) return found
  }
  return undefined
}
function renderSettingsRaw(props) {
  const bucket = { index: 0, values: [] }
  statefulBucket = bucket
  try {
    return settingsRegistration.component({ view: 'page', t: tSettings, ...props })
  } finally {
    statefulBucket = null
  }
}
function createSettingsClient(initial = {}) {
  const state = {
    status: 'ready',
    value: { ...SETTINGS_DEFAULTS, ...initial },
    base: { ...SETTINGS_DEFAULTS },
    user: {},
    revision: 7,
    writable: true,
  }
  const calls = []
  let accept = true
  let fail = false
  const form = {
    state,
    async mutate(ops, revision) {
      calls.push({ ops, revision })
      if (fail) throw new Error('transport failure')
      if (!accept) return false
      for (const op of ops) {
        if (op.op === 'set') state.value[op.path[0]] = op.value
        else if (op.op === 'unset') state.value[op.path[0]] = SETTINGS_DEFAULTS[op.path[0]]
      }
      state.revision += 1
      return true
    },
  }
  const bucket = { index: 0, values: [] }
  return {
    state,
    calls,
    setAccept(value) { accept = value },
    setFail(value) { fail = value },
    render(extra = {}) {
      statefulBucket = bucket
      bucket.index = 0
      try {
        return settingsRegistration.component({ view: 'page', form, t: tSettings, ...extra })
      } finally {
        statefulBucket = null
      }
    },
  }
}
function editSettingsField(client, tree, fieldKey, value) {
  const input = settingsById(tree, 'dsh-handoff-config-' + fieldKey)
  if (input === undefined) throw new Error('missing settings input: ' + fieldKey)
  input.props.onChange({ target: { value } })
  return client.render()
}

if (zhDict === undefined || enDict === undefined) throw new Error('locale dictionaries were not registered')
for (const key of Object.keys(zhDict)) {
  if (!key.startsWith('settings')) continue
  if (typeof enDict[key] !== 'string' || enDict[key] === '') throw new Error('missing English settings copy: ' + key)
}
for (const key of Object.keys(enDict)) {
  if (key.startsWith('settings') && !(key in zhDict)) throw new Error('English settings copy has no Chinese peer: ' + key)
}

// The plugin row summary is text only; the page gets its own style tag because
// the health dock may not be mounted on the settings page.
const settingsSummaryZh = renderSettingsRaw({ view: 'summary' })
if (settingsSummaryZh !== zhDict.settingsSummary) throw new Error('settings summary must return its localized description')

const settingsClient = createSettingsClient()
let settingsTree = settingsClient.render()
const settingsInputs = findAllByClass(settingsTree, 'dsh-handoff-settings-input')
if (settingsInputs.length !== 13) throw new Error(`settings form must cover all 13 threshold fields, got ${settingsInputs.length}`)
if (countClass(settingsTree, 'dsh-handoff-settings-group') !== 5) throw new Error('settings form must group thresholds by indicator')
for (const [key, expected] of Object.entries({ turnsSoft: '20', stepsSoft: '500', contextSoft: '60', contextTokensSoft: '1000000', coldCacheBoost: '0.5' })) {
  const input = settingsById(settingsTree, 'dsh-handoff-config-' + key)
  if (input?.props.value !== expected) throw new Error(`settings default for ${key} was ${String(input?.props.value)}, expected ${expected}`)
}
for (const input of settingsInputs) {
  if (input.type !== 'input' || input.props.type !== 'number') throw new Error('settings control must be a number input')
  if (typeof input.props['aria-label'] !== 'string' || input.props['aria-label'] === '') throw new Error('settings input needs an accessible label')
  if (typeof input.props.min !== 'number' || typeof input.props.max !== 'number' || typeof input.props.step !== 'number') throw new Error('settings input needs min/max/step bounds')
}
if (settingsById(settingsTree, 'dsh-handoff-config-contextSoft').props['aria-label'] !== '上下文占比 · 建议交接') {
  throw new Error('settings input label must combine indicator and threshold level')
}
if (settingsById(settingsTree, 'dsh-handoff-config-contextSoft').props.step !== 1) throw new Error('context ratio must be edited as integer percent')
if (settingsById(settingsTree, 'dsh-handoff-config-coldCacheBoost').props.step !== 0.05) throw new Error('cold-cache boost must keep 0.05 precision')
let settingsSaveButton = findAllByClass(settingsTree, 'dsh-handoff-settings-save')[0]
let settingsResetButton = findAllByClass(settingsTree, 'dsh-handoff-settings-reset')[0]
if (settingsSaveButton?.type !== 'button' || settingsResetButton?.type !== 'button') throw new Error('settings actions must be native buttons')
if (settingsSaveButton.props.disabled !== true) throw new Error('save must stay disabled until a valid field changes')
if (settingsResetButton.props.disabled !== false) throw new Error('reset must stay available on a writable ready form')
const settingsStyleNode = settingsTree.props.children[0]
const settingsCss = String(settingsStyleNode?.props?.children ?? '')
for (const needle of ['auto-fit', 'flex-wrap: wrap', 'overflow-wrap: anywhere', 'dsh-handoff-settings-input:focus-visible']) {
  if (!settingsCss.includes(needle)) throw new Error('settings CSS missing responsive/accessibility rule: ' + needle)
}
if (countClass(simplified, 'dsh-handoff-settings') !== 0) throw new Error('health panel must not expose the full settings form')

// Save converts percent back to ratio and only sends changed fields with the
// snapshot's revision as the stale-write fence.
settingsTree = editSettingsField(settingsClient, settingsTree, 'turnsSoft', '50')
settingsTree = editSettingsField(settingsClient, settingsTree, 'turnsUrgent', '60')
settingsTree = editSettingsField(settingsClient, settingsTree, 'stepsSoft', '1000')
settingsTree = editSettingsField(settingsClient, settingsTree, 'stepsUrgent', '1200')
settingsTree = editSettingsField(settingsClient, settingsTree, 'contextSoft', '50')
settingsSaveButton = findAllByClass(settingsTree, 'dsh-handoff-settings-save')[0]
if (settingsSaveButton.props.disabled !== false) throw new Error('save must enable after valid edits')
await settingsSaveButton.props.onClick()
settingsTree = settingsClient.render()
const expectedSaveOps = [
  { op: 'set', path: ['turnsSoft'], value: 50 },
  { op: 'set', path: ['turnsUrgent'], value: 60 },
  { op: 'set', path: ['stepsSoft'], value: 1000 },
  { op: 'set', path: ['stepsUrgent'], value: 1200 },
  { op: 'set', path: ['contextSoft'], value: 0.5 },
]
if (settingsClient.calls.length !== 1) throw new Error('save must call mutate exactly once')
if (JSON.stringify(settingsClient.calls[0].ops) !== JSON.stringify(expectedSaveOps)) {
  throw new Error('unexpected save ops: ' + JSON.stringify(settingsClient.calls[0].ops))
}
if (settingsClient.calls[0].revision !== 7) throw new Error('save must pass the snapshot revision')
if (!settingsText(settingsTree).includes(zhDict.settingsSaved)) throw new Error('successful save must show confirmation')
if (settingsById(settingsTree, 'dsh-handoff-config-turnsSoft').props.value !== '50') throw new Error('saved turns value must remain visible')
if (settingsById(settingsTree, 'dsh-handoff-config-stepsSoft').props.value !== '1000') throw new Error('saved steps value must remain visible')
if (settingsById(settingsTree, 'dsh-handoff-config-contextSoft').props.value !== '50') throw new Error('saved context percent must remain visible')
if (findAllByClass(settingsTree, 'dsh-handoff-settings-save')[0].props.disabled !== true) throw new Error('save must disable after the host accepted the draft')

// Host refusal keeps the draft and reports the failure.
const rejectedClient = createSettingsClient()
let rejectedTree = rejectedClient.render()
rejectedTree = editSettingsField(rejectedClient, rejectedTree, 'turnsSoft', '50')
rejectedTree = editSettingsField(rejectedClient, rejectedTree, 'turnsUrgent', '60')
rejectedClient.setAccept(false)
await findAllByClass(rejectedTree, 'dsh-handoff-settings-save')[0].props.onClick()
rejectedTree = rejectedClient.render()
if (rejectedClient.calls.length !== 1) throw new Error('refused save must still call mutate once')
if (!settingsText(rejectedTree).includes(zhDict.settingsSaveRejected)) throw new Error('refused save must explain the refusal')
if (settingsById(rejectedTree, 'dsh-handoff-config-turnsSoft').props.value !== '50') throw new Error('refused save must keep the draft')
if (findAllByClass(rejectedTree, 'dsh-handoff-settings-save')[0].props.disabled !== false) throw new Error('refused save must leave save available')

// Transport failure is caught, reported and keeps the draft too.
const failedClient = createSettingsClient()
let failedTree = failedClient.render()
failedTree = editSettingsField(failedClient, failedTree, 'turnsSoft', '50')
failedTree = editSettingsField(failedClient, failedTree, 'turnsUrgent', '60')
failedClient.setFail(true)
await findAllByClass(failedTree, 'dsh-handoff-settings-save')[0].props.onClick()
failedTree = failedClient.render()
if (!settingsText(failedTree).includes(zhDict.settingsSaveFailed)) throw new Error('transport failure must be reported')
if (settingsById(failedTree, 'dsh-handoff-config-turnsSoft').props.value !== '50') throw new Error('transport failure must keep the draft')
if (findAllByClass(failedTree, 'dsh-handoff-settings-save')[0].props.disabled !== false) throw new Error('failed save must leave save available')

// Client-side validation blocks invalid values before mutate is called.
function assertSettingsInvalid(fieldKey, value, expectedText, badgesInvalid = true) {
  const client = createSettingsClient()
  let tree = client.render()
  tree = editSettingsField(client, tree, fieldKey, value)
  const error = findAllByClass(tree, 'dsh-handoff-settings-error').map(settingsText).join(' ')
  if (!error.includes(expectedText)) throw new Error(`validation for ${fieldKey}=${value} lacked ${expectedText}: ${error}`)
  if (!hasRole(tree, 'alert')) throw new Error('validation error must use role=alert')
  if (findAllByClass(tree, 'dsh-handoff-settings-save')[0].props.disabled !== true) throw new Error('invalid draft must disable save')
  if (client.calls.length !== 0) throw new Error('invalid draft must not call mutate')
  if (badgesInvalid) {
    const input = settingsById(tree, 'dsh-handoff-config-' + fieldKey)
    if (input.props['aria-invalid'] !== 'true') throw new Error('invalid input must set aria-invalid')
  }
}
assertSettingsInvalid('turnsSoft', 'abc', '请填写')
assertSettingsInvalid('turnsSoft', '20.5', '必须是整数')
assertSettingsInvalid('contextUrgent', '101', '0–100')
assertSettingsInvalid('turnsWatch', '25', '留意 ≤ 建议交接 ≤ 尽快交接', false)

// Writable=false, loading and missing-form states are explicit and safe.
const readOnlyClient = createSettingsClient()
readOnlyClient.state.writable = false
const readOnlyTree = readOnlyClient.render()
for (const input of findAllByClass(readOnlyTree, 'dsh-handoff-settings-input')) {
  if (input.props.disabled !== true) throw new Error('read-only settings input must be disabled')
}
if (findAllByClass(readOnlyTree, 'dsh-handoff-settings-save')[0].props.disabled !== true) throw new Error('read-only save must be disabled')
if (findAllByClass(readOnlyTree, 'dsh-handoff-settings-reset')[0].props.disabled !== true) throw new Error('read-only reset must be disabled')
if (!settingsText(readOnlyTree).includes(zhDict.settingsReadOnly)) throw new Error('read-only form must explain why editing is disabled')
const loadingTree = renderSettingsRaw({ form: { state: { status: 'loading', value: undefined, revision: undefined, writable: false } } })
if (loadingTree.props['data-status'] !== 'loading' || !settingsText(loadingTree).includes(zhDict.settingsLoading)) throw new Error('loading form state must render a message')
const unavailableTree = renderSettingsRaw({ form: undefined })
if (unavailableTree.props['data-status'] !== 'unavailable' || !settingsText(unavailableTree).includes(zhDict.settingsUnavailable)) throw new Error('missing config form must render an unavailable message')

// Reset clears every profile override with explicit unset operations.
const resetClient = createSettingsClient({ turnsSoft: 50, turnsUrgent: 60, stepsSoft: 1000, stepsUrgent: 1200, contextSoft: 0.5 })
let resetTree = resetClient.render()
if (settingsById(resetTree, 'dsh-handoff-config-turnsSoft').props.value !== '50') throw new Error('host threshold must seed the form')
if (settingsById(resetTree, 'dsh-handoff-config-contextSoft').props.value !== '50') throw new Error('host ratio must be shown as percent')
await findAllByClass(resetTree, 'dsh-handoff-settings-reset')[0].props.onClick()
resetTree = resetClient.render()
const resetOps = resetClient.calls[0]?.ops ?? []
if (resetOps.length !== SETTINGS_KEYS.length) throw new Error(`reset must unset all ${SETTINGS_KEYS.length} fields, got ${resetOps.length}`)
if (resetOps.some((op, index) => op.op !== 'unset' || op.path.length !== 1 || op.path[0] !== SETTINGS_KEYS[index])) {
  throw new Error('reset must emit unset operations in threshold order: ' + JSON.stringify(resetOps))
}
if (resetClient.calls[0].revision !== 7) throw new Error('reset must pass the snapshot revision')
if (settingsById(resetTree, 'dsh-handoff-config-turnsSoft').props.value !== '20') throw new Error('reset must show default turns again')
if (settingsById(resetTree, 'dsh-handoff-config-contextSoft').props.value !== '60') throw new Error('reset must show default context again')
if (!settingsText(resetTree).includes(zhDict.settingsResetDone)) throw new Error('reset must confirm success')
if (findAllByClass(resetTree, 'dsh-handoff-settings-save')[0].props.disabled !== true) throw new Error('save must be disabled after reset')

const resetRejectedClient = createSettingsClient({ turnsSoft: 50, turnsUrgent: 60 })
let resetRejectedTree = resetRejectedClient.render()
resetRejectedTree = editSettingsField(resetRejectedClient, resetRejectedTree, 'turnsSoft', '55')
resetRejectedClient.setAccept(false)
await findAllByClass(resetRejectedTree, 'dsh-handoff-settings-reset')[0].props.onClick()
resetRejectedTree = resetRejectedClient.render()
if (!settingsText(resetRejectedTree).includes(zhDict.settingsResetRejected)) throw new Error('refused reset must be reported')
if (settingsById(resetRejectedTree, 'dsh-handoff-config-turnsSoft').props.value !== '55') throw new Error('refused reset must keep the draft')
if (findAllByClass(resetRejectedTree, 'dsh-handoff-settings-reset')[0].props.disabled !== false) throw new Error('refused reset must leave reset available')

// ---- Inline threshold editing inside the composer panel ----------------------
// The panel no longer embeds the 13-field settings form. It subscribes to the
// shared ConfigFormController and turns the four displayed denominators into
// in-place inputs. The plugin settings page keeps the full grouped form; both
// read and write the same controller/snapshot.
{
  let panelSnapshot = {
    status: 'ready',
    value: { ...SETTINGS_DEFAULTS },
    base: { ...SETTINGS_DEFAULTS },
    user: {},
    revision: 11,
    writable: true,
  }
  const panelCalls = []
  const panelListeners = new Set()
  let panelSubscribes = 0
  let panelGets = 0
  let acceptPanel = true
  let failPanel = false
  const controller = {
    getSnapshot() { return panelSnapshot },
    subscribe(listener) {
      panelSubscribes += 1
      panelListeners.add(listener)
      return () => panelListeners.delete(listener)
    },
    async mutate(ops, revision) {
      panelCalls.push({ ops, revision })
      if (failPanel) throw new Error('transport failure')
      if (!acceptPanel) return false
      const value = { ...panelSnapshot.value }
      for (const op of ops) {
        if (op.op === 'set') value[op.path[0]] = op.value
        else if (op.op === 'unset') value[op.path[0]] = SETTINGS_DEFAULTS[op.path[0]]
      }
      panelSnapshot = { ...panelSnapshot, value, revision: panelSnapshot.revision + 1 }
      for (const listener of panelListeners) listener()
      return true
    },
  }
  const configForms = {
    get(key) {
      panelGets += 1
      if (key !== 'session-handoff') throw new Error('unexpected config form namespace: ' + String(key))
      return controller
    },
  }
  const previousGet = ctx.get
  ctx.get = (name) => (name === 'configForms' ? configForms : (typeof previousGet === 'function' ? previousGet(name) : undefined))
  try {
    const bucket = { index: 0, values: { 0: true } }
    const renderPanel = (extra = {}) => {
      statefulBucket = bucket
      bucket.index = 0
      try {
        return render({ useProjection: () => tokenDrivenView, ...extra })
      } finally {
        statefulBucket = null
      }
    }
    const trigger = (tree, fieldKey) =>
      findAllByClass(tree, 'dsh-handoff-threshold-trigger').find((node) => node.props['data-threshold'] === fieldKey)
    const input = (tree, fieldKey) => settingsById(tree, 'dsh-handoff-panel-threshold-' + fieldKey)
    const edit = (tree, fieldKey, value) => {
      const inline = input(tree, fieldKey)
      if (inline === undefined) throw new Error('missing inline input: ' + fieldKey)
      inline.props.onChange({ target: { value } })
      return renderPanel()
    }

    let tree = renderPanel()
    if (countClass(tree, 'dsh-handoff-pop') !== 1) throw new Error('panel threshold test must render the open popover')
    if (panelGets < 1) throw new Error('panel must request the shared config form controller')
    if (panelSubscribes < 1) throw new Error('panel must subscribe to config form updates')
    if (countClass(tree, 'dsh-handoff-settings') !== 0) throw new Error('panel must not embed the full settings form')
    if (countClass(tree, 'dsh-handoff-config') !== 0) throw new Error('panel must not contain a separate thresholds disclosure')
    const triggers = findAllByClass(tree, 'dsh-handoff-threshold-trigger')
    if (triggers.length !== 4) throw new Error('panel must expose four inline threshold triggers, got ' + triggers.length)
    for (const [fieldKey, expected] of Object.entries({ turnsSoft: '20', stepsSoft: '500', contextSoft: '60%', contextTokensSoft: '1M' })) {
      const control = trigger(tree, fieldKey)
      if (control?.type !== 'button' || control.props.disabled !== false) throw new Error('threshold trigger missing or disabled: ' + fieldKey)
      if (control.props.children !== expected) throw new Error('threshold trigger for ' + fieldKey + ' showed ' + String(control.props.children))
    }
    if (countClass(tree, 'dsh-handoff-metric-soft') !== 0) throw new Error('static denominators must be replaced by inline triggers')
    if (!settingsText(tree).includes(zhDict.thresholdEditHint)) throw new Error('panel must explain inline editing')

    // 1. Turns: click the denominator → input seeded from shared config → blur saves one field.
    trigger(tree, 'turnsSoft').props.onClick()
    tree = renderPanel()
    let inline = input(tree, 'turnsSoft')
    if (inline?.type !== 'input' || inline.props.type !== 'number' || inline.props.value !== '20') {
      throw new Error('turns denominator must become a number input seeded from config, got ' + String(inline?.props?.value))
    }
    if (inline.props.autoFocus !== true) throw new Error('inline threshold input must focus itself')
    if (countClass(tree, 'dsh-handoff-settings') !== 0) throw new Error('editing must not open the old settings form')
    tree = edit(tree, 'turnsSoft', '25')
    await input(tree, 'turnsSoft').props.onBlur()
    tree = renderPanel()
    if (panelCalls.length !== 1) throw new Error('turns blur must call mutate exactly once')
    if (JSON.stringify(panelCalls[0].ops) !== JSON.stringify([{ op: 'set', path: ['turnsSoft'], value: 25 }])) {
      throw new Error('unexpected turns inline save ops: ' + JSON.stringify(panelCalls[0].ops))
    }
    if (panelCalls[0].revision !== 11) throw new Error('inline save must pass the shared snapshot revision')
    if (input(tree, 'turnsSoft') !== undefined) throw new Error('accepted inline edit must close its input')
    if (!settingsText(tree).includes(zhDict.thresholdSaved)) throw new Error('inline save must confirm success')

    // 2. Context ratio: percent in the UI, ratio on the wire, Enter commits.
    trigger(tree, 'contextSoft').props.onClick()
    tree = renderPanel()
    inline = input(tree, 'contextSoft')
    if (inline?.props.value !== '60') throw new Error('context inline input must seed as integer percent, got ' + String(inline?.props?.value))
    tree = edit(tree, 'contextSoft', '55')
    let prevented = false
    await input(tree, 'contextSoft').props.onKeyDown({
      key: 'Enter',
      preventDefault() { prevented = true },
      stopPropagation() {},
    })
    tree = renderPanel()
    if (!prevented) throw new Error('Enter in threshold input must prevent form submission')
    if (panelCalls.length !== 2) throw new Error('turns + context must produce two mutate calls')
    if (JSON.stringify(panelCalls[1].ops) !== JSON.stringify([{ op: 'set', path: ['contextSoft'], value: 0.55 }])) {
      throw new Error('unexpected context inline save ops: ' + JSON.stringify(panelCalls[1].ops))
    }
    if (panelCalls[1].revision !== 12) throw new Error('context save must use the revision refreshed by the first save')
    if (panelSnapshot.value.contextSoft !== 0.55 || input(tree, 'contextSoft') !== undefined) throw new Error('context save must update config and close the input')

    // 3. Token count: raw integer input, formatted denominator, blur commits.
    trigger(tree, 'contextTokensSoft').props.onClick()
    tree = renderPanel()
    inline = input(tree, 'contextTokensSoft')
    if (inline?.props.value !== '1000000') throw new Error('token inline input must seed with the raw token count, got ' + String(inline?.props?.value))
    tree = edit(tree, 'contextTokensSoft', '900000')
    await input(tree, 'contextTokensSoft').props.onBlur()
    tree = renderPanel()
    if (panelCalls.length !== 3) throw new Error('token blur must call mutate exactly once')
    if (JSON.stringify(panelCalls[2].ops) !== JSON.stringify([{ op: 'set', path: ['contextTokensSoft'], value: 900000 }])) {
      throw new Error('unexpected token inline save ops: ' + JSON.stringify(panelCalls[2].ops))
    }
    if (panelCalls[2].revision !== 13 || panelSnapshot.value.contextTokensSoft !== 900000) throw new Error('token save must use the latest revision and update shared config')

    // 4. Invalid ordering: stays inline, explains the rule, sends nothing; Esc discards.
    trigger(tree, 'stepsSoft').props.onClick()
    tree = renderPanel()
    if (input(tree, 'stepsSoft')?.props.value !== '500') throw new Error('steps inline input must seed from config')
    tree = edit(tree, 'stepsSoft', '200')
    await input(tree, 'stepsSoft').props.onBlur()
    tree = renderPanel()
    if (panelCalls.length !== 3) throw new Error('invalid inline threshold must not call mutate')
    if (!settingsText(tree).includes('留意 ≤ 建议交接 ≤ 尽快交接')) throw new Error('inline ordering error must explain the rule')
    if (!hasRole(tree, 'alert')) throw new Error('inline validation must use role=alert')
    inline = input(tree, 'stepsSoft')
    if (inline?.props.value !== '200' || inline.props['aria-invalid'] !== 'true') throw new Error('invalid inline draft must stay visible and marked invalid')
    inline.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
    tree = renderPanel()
    if (input(tree, 'stepsSoft') !== undefined) throw new Error('Escape must close the inline editor')
    if (trigger(tree, 'stepsSoft')?.props.children !== '500') throw new Error('Escape must discard the invalid draft')
    if (!settingsText(tree).includes(zhDict.thresholdEditHint)) throw new Error('Escape must clear the validation message')

    // 5. Host refusal keeps the draft in place; retrying Enter saves against the same revision.
    acceptPanel = false
    trigger(tree, 'contextSoft').props.onClick()
    tree = renderPanel()
    tree = edit(tree, 'contextSoft', '50')
    await input(tree, 'contextSoft').props.onBlur()
    tree = renderPanel()
    if (panelCalls.length !== 4) throw new Error('refused inline save must call mutate once')
    inline = input(tree, 'contextSoft')
    if (inline?.props.value !== '50') throw new Error('refused inline save must keep the draft')
    if (!settingsText(tree).includes(zhDict.settingsSaveRejected)) throw new Error('refused inline save must explain the refusal')
    if (inline.props['aria-invalid'] !== 'true') throw new Error('refused inline save must mark the input invalid')
    acceptPanel = true
    await inline.props.onKeyDown({ key: 'Enter', preventDefault() {}, stopPropagation() {} })
    tree = renderPanel()
    if (panelCalls.length !== 5) throw new Error('retrying a refused inline save must call mutate again')
    if (panelCalls[4].revision !== panelCalls[3].revision) throw new Error('refused write must not advance the revision fence')
    if (JSON.stringify(panelCalls[4].ops) !== JSON.stringify([{ op: 'set', path: ['contextSoft'], value: 0.5 }])) throw new Error('retry must send the same single-field op')
    if (input(tree, 'contextSoft') !== undefined) throw new Error('retried inline save must close after acceptance')

    // 6. Transport failure is caught and keeps the input open too.
    failPanel = true
    trigger(tree, 'turnsSoft').props.onClick()
    tree = renderPanel()
    tree = edit(tree, 'turnsSoft', '22')
    await input(tree, 'turnsSoft').props.onBlur()
    tree = renderPanel()
    if (panelCalls.length !== 6) throw new Error('failed inline save must call mutate once')
    inline = input(tree, 'turnsSoft')
    if (inline?.props.value !== '22') throw new Error('failed inline save must keep the draft')
    if (!settingsText(tree).includes(zhDict.settingsSaveFailed)) throw new Error('failed inline save must report the failure')
    failPanel = false
    inline.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
    tree = renderPanel()

    // 7. The plugin settings page reads the same shared snapshot the panel wrote.
    const sharedPage = renderSettingsRaw({
      form: {
        state: panelSnapshot,
        mutate: (ops, revision) => controller.mutate(ops, revision),
      },
    })
    for (const [fieldKey, expected] of Object.entries({ turnsSoft: '25', stepsSoft: '500', contextSoft: '50', contextTokensSoft: '900000' })) {
      const pageInput = settingsById(sharedPage, 'dsh-handoff-config-' + fieldKey)
      if (pageInput?.props.value !== expected) {
        throw new Error('plugin settings page must reflect inline panel edit for ' + fieldKey + ', got ' + String(pageInput?.props?.value))
      }
    }

    // 8. Read-only and loading snapshots disable the denominators with a clear hint.
    panelSnapshot = { ...panelSnapshot, writable: false }
    tree = renderPanel()
    for (const control of findAllByClass(tree, 'dsh-handoff-threshold-trigger')) {
      if (control.props.disabled !== true) throw new Error('read-only config must disable inline thresholds')
    }
    if (!settingsText(tree).includes(zhDict.settingsReadOnly)) throw new Error('read-only config must explain why inline editing is disabled')
    panelSnapshot = { ...panelSnapshot, status: 'loading' }
    tree = renderPanel()
    if (!settingsText(tree).includes(zhDict.settingsLoading)) throw new Error('loading config must show the loading hint')
    for (const control of findAllByClass(tree, 'dsh-handoff-threshold-trigger')) {
      if (control.props.disabled !== true) throw new Error('loading config must disable inline thresholds')
    }
  } finally {
    if (previousGet === undefined) delete ctx.get
    else ctx.get = previousGet
  }
}


// A shell without the row-config slot still loads the composer dock.
let fallbackDock
const noSettingsCtx = {
  ...ctx,
  slots: {
    inject(name, factory) {
      if (name === 'plugins.row.config') throw new Error('slot missing in old shell')
      if (name !== 'conversation.composer.dock') throw new Error(`unexpected slot: ${name}`)
      factory()
    },
    register(options, component) {
      fallbackDock = { options, component }
      return () => {}
    },
  },
}
moduleFace.apply(noSettingsCtx)
if (fallbackDock?.options?.id !== 'session-handoff') throw new Error('missing settings slot must not prevent dock registration')
if (typeof fallbackDock.component !== 'function') throw new Error('dock component missing after settings slot failure')

console.log('client selftest: ok')

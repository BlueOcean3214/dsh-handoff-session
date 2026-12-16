/**
 * Session Handoff — a Host-only DeepSeek Harness plugin.
 *
 * It does three things:
 *  1. folds each Session log into a small pressure projection (turn, step,
 *     context usage, token totals);
 *  2. publishes the pressure to the model as a dynamic <session-pressure>
 *     runtime-context block plus a policy section;
 *  3. exposes `session_handoff`, which writes a durable Markdown handoff,
 *     opens a fresh Session in the same working directory, sends it a
 *     self-contained continuation prompt, and ends the old turn.
 *
 * The Host half also wires the projection to the Client half (`client.js`), a
 * status strip in the composer dock that explains the current pressure and
 * sends a handoff request without the user copying any prompt.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { createRequire } from 'node:module'

const PROJECTION_KEY = 'sessionHandoffPressure'
const TOOL_NAME = 'session_handoff'

const DEFAULTS = Object.freeze({
  turnsWatch: 10,
  turnsSoft: 20,
  turnsUrgent: 30,
  stepsWatch: 250,
  stepsSoft: 500,
  stepsUrgent: 900,
  contextWatch: 0.4,
  contextSoft: 0.6,
  contextUrgent: 0.85,
  // Automatic handoff is on by default. Set autoHandoff: false to keep the
  // pressure hint visible while only the manual button starts a handoff. The
  // handoff panel can flip this key at runtime through the DSH settings service,
  // so what the model is told comes from the value read back at prompt-assembly
  // time (see `createAutoState`), not from this activation snapshot.
  autoHandoff: true,
  // Optional allow-list of { provider, model } rows. It no longer decides whether
  // the panel shows a model picker — the picker follows the DSH model catalog. A
  // non-empty list narrows the catalog to the rows the operator trusts, and it is
  // also what the plugin falls back to when the catalog cannot be read.
  handoffModels: Object.freeze([]),
  handoffDir: '.dsh/handoffs',
  language: 'zh',
  // Empty = use the localized built-in wording in the Client half. A non-empty
  // template is what the "hand off now" button puts into the composer; the
  // Client may override it per browser from its own editor.
  handoffPrompt: '',
  concludeTurn: true,
  autoOpenNewSession: true,
  transcript: true,
  transcriptMaxChars: 120000,
  transcriptReasoning: false,
  transcriptToolOutput: true,
  subagents: 'interrupt',
  subagentTakeover: true,
  subagentMaxItems: 8,
  subagentChars: 900,
})

/**
 * Config schema of the Loader row this plugin installs.
 *
 * Two facts drive it. The DSH settings service only publishes a plugin whose
 * Loader row has a config schema, and its editable form keeps only the fields
 * flagged `volatile`. And a volatile-only change is committed into the RUNNING
 * plugin's config ref without remounting it, while any non-volatile change goes
 * through the normal reload lifecycle. So `autoHandoff` — the one key the user is
 * meant to flip while DSH runs — is the volatile field: the panel writes it, the
 * Loader updates the live ref, and every prompt assembly reads it back with
 * `.get()`. Every other key keeps the snapshot semantics it always had, so the
 * values normalized once at activation stay authoritative for those.
 *
 * The schema library is loaded defensively on purpose: a bare checkout of this
 * repository has no node_modules, and a hard top-level import would break
 * `node selftest.mjs`. When the library cannot be loaded the plugin keeps the
 * hand-rolled DEFAULTS path it used before this schema existed.
 */
export const Config = buildConfigSchema()

/** A schema this build cannot express must not take the whole plugin down with it. */

/** Resolve `@deepseek-ai/schemastery` without making it a hard dependency. */
function loadSchemastery() {
  try {
    const loaded = createRequire(import.meta.url)('@deepseek-ai/schemastery')
    for (const candidate of [loaded, loaded?.default, loaded?.z]) {
      // schemastery exports a callable namespace (`z()` plus `z.object` and friends),
      // so the export is a function, not a plain object.
      if (candidate != null && (typeof candidate === 'object' || typeof candidate === 'function') && typeof candidate.object === 'function') {
        return candidate
      }
    }
    return null
  } catch {
    return null
  }
}

function buildConfigSchema() {
  const z = loadSchemastery()
  if (z === null) return undefined
  try {
    return defineConfig(z)
  } catch (error) {
    process.emitWarning(`session-handoff: the config schema could not be built (${String(error)}); the settings row stays unavailable.`)
    return undefined
  }
}

function defineConfig(z) {
  // `.volatile()` is missing in some schemastery releases; `.extra('volatile')`
  // is the flag the settings form actually reads, and it exists on both.
  const live = (field) =>
    typeof field.extra === 'function' ? field.extra('volatile', true) : typeof field.volatile === 'function' ? field.volatile() : field
  const number = (key, help) => z.number().default(DEFAULTS[key]).description(help)
  const flag = (key, help) => z.boolean().default(DEFAULTS[key]).description(help)
  return z.object({
    turnsWatch: number('turnsWatch', '轮数到这个值开始提示压力（watch）。'),
    turnsSoft: number('turnsSoft', '轮数软阈值（recommended）。'),
    turnsUrgent: number('turnsUrgent', '轮数硬阈值（urgent）。'),
    stepsWatch: number('stepsWatch', '工具步数到这个值开始提示压力。'),
    stepsSoft: number('stepsSoft', '工具步数软阈值。'),
    stepsUrgent: number('stepsUrgent', '工具步数硬阈值。'),
    contextWatch: number('contextWatch', '上下文占用比例到这个值开始提示压力（0–1）。'),
    contextSoft: number('contextSoft', '上下文占用比例软阈值（0–1）。'),
    contextUrgent: number('contextUrgent', '上下文占用比例硬阈值（0–1）。'),
    autoHandoff: live(
      flag(
        'autoHandoff',
        '是否允许模型自己发起交接。关掉后压力提示照常显示，但只有用户点「会话交接」按钮才会交接。这一项改完立即生效，不需要重载插件。',
      ),
    ),
    handoffModels: z
      // schemastery has no `.optional()`, so the optional label stays out of the
      // schema; normalizeHandoffModels keeps only provider/model anyway.
      .array(z.object({ provider: z.string(), model: z.string() }))
      .default([...DEFAULTS.handoffModels])
      .description('允许为下一个会话挑选的模型清单，每行 { provider, model }。留空 = 面板列出 DSH 模型目录里的全部模型；填写后只列这些。'),
    handoffDir: z.string().default(DEFAULTS.handoffDir).description('交接文档的存放目录；相对路径按会话工作目录展开。'),
    language: z.string().default(DEFAULTS.language).description('交接文档与续接提示的语言：zh 或 en。'),
    handoffPrompt: z.string().default(DEFAULTS.handoffPrompt).description('「立即交接」按钮写进输入框的指令；留空用内置文案。'),
    concludeTurn: flag('concludeTurn', '交接后是否自动结束旧会话的这一轮。'),
    autoOpenNewSession: flag('autoOpenNewSession', '是否自动创建并接手新会话；关掉后只写交接文档。'),
    transcript: flag('transcript', '是否在交接文档里附上最近对话的转录旁路。'),
    transcriptMaxChars: number('transcriptMaxChars', '转录旁路的字数上限。'),
    transcriptReasoning: flag('transcriptReasoning', '转录是否包含模型的思考内容。'),
    transcriptToolOutput: flag('transcriptToolOutput', '转录是否包含工具输出。'),
    subagents: z.string().default(DEFAULTS.subagents).description('子智能体处理方式：off / keep / interrupt。'),
    subagentTakeover: flag('subagentTakeover', '是否把未完成的任务交给新会话的子智能体。'),
    subagentMaxItems: number('subagentMaxItems', '交接文档里最多列几条子智能体记录。'),
    subagentChars: number('subagentChars', '每条子智能体记录的字数上限。'),
  })
}

const SUBAGENT_MODES = new Set(['off', 'keep', 'interrupt'])

/** Upper bound for a custom handoff instruction, in characters. */
const HANDOFF_PROMPT_MAX = 4000

const LEVEL_RANK = { low: 0, watch: 1, recommended: 2, urgent: 3 }

const LABELS = {
  zh: {
    title: '会话交接文档',
    createdAt: '创建时间',
    fromSession: '来源会话',
    turnStep: '轮次 / 步数',
    cwd: '工作目录',
    preset: 'Agent 预设',
    goal: '目标',
    state: '当前状态',
    completed: '已完成',
    remaining: '待办',
    decisions: '决策与约束',
    files: '关键文件',
    verification: '验证',
    reason: '交接原因',
    transcript: '完整转录',
    newSession: '新会话',
    transcriptHint: '需要核对细节时按需检索该文件（read/grep），不要整份读入上下文',
    next: '继续指令',
    empty: '（未提供）',
    subagents: '子智能体',
    subagentId: '会话',
    subagentMode: '类型',
    subagentStatus: '状态',
    subagentProgress: '最近进度',
    subagentTask: '任务',
    subagentTools: '最后的工具',
    subagentTurns: '轮次 / 步数',
    subagentRunning: '交接时仍在运行',
    subagentInterruptRequested: '交接时仍在运行，已请求打断',
    subagentInterruptFailed: '交接时仍在运行，打断请求失败',
    subagentInactive: '交接时已停止',
    subagentOmitted: '另有 {n} 个子智能体未列出（超过 subagentMaxItems）。',
    subagentUnavailable: '未能读取子智能体列表',
    subagentTakeoverTitle: '子智能体接手',
    subagentTakeoverIntro: '旧会话在交接时还有 {n} 个子智能体没有完成。新会话不能直接给它们发消息，请用 `subagent` 工具按下面的自包含提示重新派出，让新子智能体接着做；若这些任务已经不需要，或当前工具集里没有 `subagent`，先说明再跳过。',
    subagentTakeoverDone: '旧会话的子智能体都已完成，无需重新派出（明细见交接文档）。',
    subagentResumeHeading: 'resume prompt',
  },
  en: {
    title: 'Session Handoff',
    createdAt: 'Created',
    fromSession: 'From session',
    turnStep: 'Turn / step',
    cwd: 'Working directory',
    preset: 'Agent preset',
    goal: 'Goal',
    state: 'Current state',
    completed: 'Completed',
    remaining: 'Remaining',
    decisions: 'Decisions and constraints',
    files: 'Key files',
    verification: 'Verification',
    reason: 'Reason for handoff',
    transcript: 'Full transcript',
    newSession: 'New session',
    transcriptHint: 'Read or grep this file on demand; do not load it whole into context',
    next: 'Continuation prompt',
    empty: '(not provided)',
    subagents: 'Subagents',
    subagentId: 'Session',
    subagentMode: 'Mode',
    subagentStatus: 'Status',
    subagentProgress: 'Latest progress',
    subagentTask: 'Task',
    subagentTools: 'Last tools',
    subagentTurns: 'Turns / steps',
    subagentRunning: 'still running at handoff',
    subagentInterruptRequested: 'still running at handoff; interrupt requested',
    subagentInterruptFailed: 'still running at handoff; interrupt request failed',
    subagentInactive: 'stopped at handoff',
    subagentOmitted: '{n} more subagents are not listed (subagentMaxItems).',
    subagentUnavailable: 'Could not read the subagent list',
    subagentTakeoverTitle: 'Subagent takeover',
    subagentTakeoverIntro: 'At handoff the old Session had {n} unfinished subagent(s). The fresh Session cannot message them directly; re-dispatch each one with the `subagent` tool using the self-contained resume prompt below so a new subagent continues the work. If those tasks are no longer needed, or this toolset has no `subagent` tool, say so before skipping them.',
    subagentTakeoverDone: 'All subagents from the old Session had finished; nothing needs re-dispatching (details are in the handoff document).',
    subagentResumeHeading: 'resume prompt',
  },
}

/** Coerce a config value to a finite number, falling back when unusable. */
function finite(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

/** Clamp a value into an inclusive range. */
function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value))
}

/**
 * Normalize the `handoffModels` roster: keep only rows with a non-empty string
 * provider and model, trim them, and drop repeated provider/model pairs. Anything
 * else in the configured array (strings, nulls, partial rows) is discarded rather
 * than half-accepted, because a half-row cannot be selected and would show up in
 * the panel as a dead option.
 */
function normalizeHandoffModels(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const models = []
  for (const row of raw) {
    if (row === null || typeof row !== 'object') continue
    const provider = typeof row.provider === 'string' ? row.provider.trim() : ''
    const model = typeof row.model === 'string' ? row.model.trim() : ''
    if (provider === '' || model === '') continue
    const key = `${provider}/${model}`
    if (seen.has(key)) continue
    seen.add(key)
    models.push({ provider, model })
  }
  return models
}

/**
 * The `model` tool parameter, built from the configured roster so the model face
 * of the tool only ever names pairs this profile can actually select.
 */
function handoffModelParameter(models) {
  const pairs = models.map((row) => `${row.provider}/${row.model}`)
  return {
    type: 'object',
    description: `Model for the fresh Session, chosen by the user in the handoff panel. Must be one of: ${pairs.join(', ')}. Omit to inherit the current default model.`,
    properties: {
      provider: { type: 'string', description: `Provider id; one of: ${[...new Set(models.map((row) => row.provider))].join(', ')}.` },
      model: { type: 'string', description: `Model id; one of: ${pairs.join(', ')} (pair it with its own provider).` },
    },
    required: ['provider', 'model'],
    additionalProperties: false,
  }
}

/**
 * The profile entry id this plugin's config lives under in the DSH settings
 * service. The settings service keys on the profile ENTRY id (`- id:
 * session-handoff` inside cordis.patch.yml), not on the npm package name and not
 * on the loader-decorated `include:…` id.
 */
const SETTINGS_NS = 'session-handoff'

/** Minimum gap between two live reads of the `autoHandoff` setting. */
const AUTO_REFRESH_MS = 1500

/** Minimum gap between two model-catalog reads. */
const ROSTER_REFRESH_MS = 15000

/**
 * Last-resort roster for a build whose model catalog could not be read at all.
 * `deepseek/deepseek-chat` is the pair DSH's own examples use, so it is the one
 * with a fair chance of existing on an unknown profile; declared `handoffModels`
 * rows always win over it. The panel labels where the rows came from so a
 * fallback list is never presented as a live catalog.
 */
const FALLBACK_MODELS = Object.freeze([{ provider: 'deepseek', model: 'deepseek-chat' }])

/** Deduplicate { provider, model } rows and give every row a display label. */
function dedupeRoster(rows) {
  const seen = new Set()
  const roster = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row === null || typeof row !== 'object') continue
    const provider = typeof row.provider === 'string' ? row.provider.trim() : ''
    const model = typeof row.model === 'string' ? row.model.trim() : ''
    if (provider === '' || model === '') continue
    const key = `${provider}/${model}`
    if (seen.has(key)) continue
    seen.add(key)
    const label = typeof row.label === 'string' && row.label.trim() !== '' ? row.label.trim() : `${provider}/${model}`
    roster.push({ provider, model, label })
  }
  return roster
}

/**
 * Turn a DSH `ModelCatalog` (`{ groups: [{ id, name, models: [{ id, name }] }],
 * failures }`) into roster rows. `group.id` is the provider id and `model.id` is
 * the model id — the same pair shape `sessionController.selectModel` takes.
 */
function rosterFromCatalog(catalog) {
  const rows = []
  for (const group of Array.isArray(catalog?.groups) ? catalog.groups : []) {
    const provider = typeof group?.id === 'string' ? group.id.trim() : ''
    if (provider === '') continue
    const groupName = typeof group?.name === 'string' && group.name.trim() !== '' ? group.name.trim() : provider
    for (const entry of Array.isArray(group?.models) ? group.models : []) {
      const model = typeof entry?.id === 'string' ? entry.id.trim() : ''
      if (model === '') continue
      const modelName = typeof entry?.name === 'string' && entry.name.trim() !== '' ? entry.name.trim() : model
      rows.push({ provider, model, label: `${groupName} · ${modelName}` })
    }
  }
  return dedupeRoster(rows)
}

/** Keep the provider/message pairs worth showing in the panel. */
function catalogFailures(catalog) {
  return (Array.isArray(catalog?.failures) ? catalog.failures : [])
    .map((row) => ({
      provider: String(row?.id ?? row?.provider ?? 'unknown'),
      message: String(row?.message ?? 'unavailable'),
    }))
    .slice(0, 6)
}

/**
 * The `model` tool parameter when the roster comes from the live catalog. It can
 * no longer enumerate the pairs (the catalog is unknown at activation), so it
 * names the contract instead: pass back exactly what the panel offered, and the
 * call site validates it against the roster read at that moment.
 */
function liveModelParameter() {
  return {
    type: 'object',
    description: 'Model for the fresh Session, chosen by the user in the handoff panel. Pass back the exact provider/model pair the panel offered (a handoff request from the panel names it as “provider/model”). Omit to inherit the current default model.',
    properties: {
      provider: { type: 'string', description: 'Provider id exactly as offered by the handoff panel.' },
      model: { type: 'string', description: 'Model id exactly as offered by the handoff panel.' },
    },
    required: ['provider', 'model'],
    additionalProperties: false,
  }
}

/**
 * The projection and the tool need a synchronous roster while the catalog is only
 * reachable through an async call, so the rows are cached here and refreshed
 * under a throttle. `source` ('pending' | 'catalog' | 'config' | 'fallback')
 * tells the panel how much to trust the list; `failures` carries providers the
 * Host could not read.
 */
function createRosterState(config) {
  return {
    models: dedupeRoster(config.handoffModels),
    source: config.handoffModels.length > 0 ? 'config' : 'pending',
    failures: [],
    refreshedAt: 0,
    inflight: null,
  }
}

/**
 * Refresh the cached roster from `modelController.catalog()`. A declared
 * `handoffModels` list narrows the catalog to rows the operator trusts; when the
 * catalog cannot be read (no service, throwing call, or an empty result) the
 * declared rows win, then FALLBACK_MODELS, and the reason is recorded so the
 * panel always has something to show and can say where it came from.
 */
async function refreshRoster(ctx, config, roster, now = () => Date.now()) {
  if (roster.inflight !== null) return await roster.inflight
  const task = (async () => {
    const declared = dedupeRoster(config.handoffModels)
    const fallback = () => {
      roster.models = declared.length > 0 ? declared : dedupeRoster(FALLBACK_MODELS)
      roster.source = declared.length > 0 ? 'config' : 'fallback'
    }
    const modelController = serviceOf(ctx, 'modelController')
    if (modelController === undefined || typeof modelController.catalog !== 'function') {
      fallback()
      roster.failures = [{ provider: 'modelController', message: 'this DSH build exposes no model catalog' }]
      roster.refreshedAt = now()
      return
    }
    try {
      const catalog = await modelController.catalog()
      const live = rosterFromCatalog(catalog)
      const chosen = declared.length > 0
        ? live.filter((row) => declared.some((want) => want.provider === row.provider && want.model === row.model))
        : live
      if (chosen.length > 0) {
        roster.models = chosen
        roster.source = 'catalog'
        roster.failures = catalogFailures(catalog)
      } else {
        fallback()
        roster.failures = catalogFailures(catalog).concat([{ provider: 'modelController', message: 'the model catalog returned no usable pair' }])
      }
    } catch (error) {
      fallback()
      roster.failures = [{ provider: 'modelController', message: String(error) }]
    }
    roster.refreshedAt = now()
  })()
  roster.inflight = task
  try {
    await task
  } finally {
    roster.inflight = null
  }
}

/** Kick a throttled catalog refresh when the cached roster may be stale. */
function ensureRoster(ctx, config, roster, now = () => Date.now()) {
  if (roster.inflight !== null) return
  if (now() - roster.refreshedAt < ROSTER_REFRESH_MS) return
  const task = refreshRoster(ctx, config, roster, now)
  void Promise.resolve(task).catch((error) => {
    // refreshRoster records its own failures; a rejection here is a bug guard only.
    ctx.logger?.warn?.(`session-handoff: the model roster refresh failed (${String(error)})`)
  })
}

/**
 * Live mirror of the `autoHandoff` setting. The settings service is what the
 * panel's switch reads and writes, so the plugin follows that value; the
 * activation snapshot is only the fallback while no live value is available.
 */
function createAutoState(config) {
  return {
    value: config.autoHandoff,
    source: 'config',
    // The live config ref when `autoHandoff` is declared volatile; reading it is
    // synchronous and always current, so it outranks the settings-service mirror.
    ref: config.autoHandoffRef ?? null,
    revision: undefined,
    error: undefined,
    refreshedAt: 0,
    inflight: null,
  }
}

/**
 * The `autoHandoff` value the plugin acts on right now: the live config ref when
 * the Host gave us one, else the settings-service mirror, else the activation
 * snapshot. Called at prompt-assembly time, never cached across a call.
 */
function effectiveAutoHandoff(runtime, config) {
  const ref = runtime?.auto?.ref
  if (ref !== null && ref !== undefined && typeof ref.get === 'function') {
    try {
      const value = ref.get()
      if (typeof value === 'boolean') {
        runtime.auto.value = value
        runtime.auto.source = 'volatile'
        return value
      }
    } catch {
      // A ref that throws is treated as absent; the mirror below still answers.
    }
  }
  return runtime?.auto?.value ?? config.autoHandoff
}

/**
 * Unwrap a describe() result. The Host `settings` service answers with a bare
 * array of descriptors; the generated client namespace wraps the same rows in
 * `{ namespaces: [...] }`. Accept both so one helper serves both halves.
 */
function settingsRow(listed, ns = SETTINGS_NS) {
  const rows = Array.isArray(listed) ? listed : Array.isArray(listed?.namespaces) ? listed.namespaces : []
  return rows.find((row) => row !== null && typeof row === 'object' && row.ns === ns)
}

/**
 * Read the live `autoHandoff` value (and its revision, which a later write must
 * echo) from the settings service. A profile row that does not carry the key
 * yet — an older config file, or a build that does not publish plugin rows —
 * leaves the activation value in place and records why, instead of silently
 * pretending the switch is live.
 */
async function refreshAutoHandoff(ctx, auto, now = () => Date.now()) {
  if (auto.inflight !== null) return await auto.inflight
  const task = (async () => {
    const settings = serviceOf(ctx, 'settings')
    if (settings === undefined || typeof settings.describe !== 'function') {
      auto.source = 'config'
      auto.error = 'this DSH build exposes no settings service'
      auto.refreshedAt = now()
      return
    }
    try {
      const row = settingsRow(await settings.describe())
      const value = row?.value?.autoHandoff
      if (typeof value === 'boolean') {
        auto.value = value
        auto.source = 'settings'
        auto.revision = typeof row.revision === 'number' ? row.revision : undefined
        auto.error = undefined
      } else {
        auto.source = 'config'
        auto.error = row === undefined
          ? `the settings service has no "${SETTINGS_NS}" row yet`
          : 'the settings row has no autoHandoff value yet'
      }
    } catch (error) {
      auto.source = 'config'
      auto.error = String(error)
    }
    auto.refreshedAt = now()
  })()
  auto.inflight = task
  try {
    await task
  } finally {
    auto.inflight = null
  }
}

/** Kick a throttled live read of the `autoHandoff` setting. */
function ensureAutoHandoff(ctx, auto, now = () => Date.now()) {
  if (auto.inflight !== null) return
  // With a live config ref the Host already tells us the truth on every read;
  // polling the settings service would only duplicate it.
  if (auto.ref !== null && auto.ref !== undefined) {
    auto.source = 'volatile'
    auto.error = undefined
    return
  }
  if (now() - auto.refreshedAt < AUTO_REFRESH_MS) return
  void Promise.resolve(refreshAutoHandoff(ctx, auto, now)).catch((error) => {
    ctx.logger?.warn?.(`session-handoff: the autoHandoff refresh failed (${String(error)})`)
  })
}

/** Normalize the bundle config once; patch rows may be partial or absent. */
/**
 * Read a config value that may have arrived as a live (volatile) ref instead of a
 * plain value. Tolerates plain values so the same path serves older builds and
 * the selftest, which calls `apply()` with a plain object.
 */
function readRef(raw) {
  if (typeof raw === 'boolean' || typeof raw === 'number' || typeof raw === 'string') return raw
  if (raw !== null && typeof raw === 'object' && typeof raw.get === 'function') {
    try {
      return raw.get()
    } catch {
      return undefined
    }
  }
  return undefined
}

function normalizeConfig(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const turnsWatch = Math.max(0, finite(input.turnsWatch, DEFAULTS.turnsWatch))
  const turnsSoft = Math.max(turnsWatch, finite(input.turnsSoft, DEFAULTS.turnsSoft))
  const turnsUrgent = Math.max(turnsSoft, finite(input.turnsUrgent, DEFAULTS.turnsUrgent))
  const stepsWatch = Math.max(0, finite(input.stepsWatch, DEFAULTS.stepsWatch))
  const stepsSoft = Math.max(stepsWatch, finite(input.stepsSoft, DEFAULTS.stepsSoft))
  const stepsUrgent = Math.max(stepsSoft, finite(input.stepsUrgent, DEFAULTS.stepsUrgent))
  const contextWatch = clamp(finite(input.contextWatch, DEFAULTS.contextWatch), 0, 1)
  const contextSoft = clamp(Math.max(contextWatch, finite(input.contextSoft, DEFAULTS.contextSoft)), 0, 1)
  const contextUrgent = clamp(Math.max(contextSoft, finite(input.contextUrgent, DEFAULTS.contextUrgent)), 0, 1)
  // Only an explicit false turns automatic handoff off; anything else (missing,
  // true, or a non-boolean value) keeps the default on.
  // A volatile field arrives as a live ref rather than a plain boolean, so unwrap
  // it for the activation snapshot and keep the ref for the per-call reads.
  const autoHandoffRef =
    input.autoHandoff !== null && typeof input.autoHandoff === 'object' && typeof input.autoHandoff.get === 'function'
      ? input.autoHandoff
      : undefined
  const autoHandoffRaw = autoHandoffRef === undefined ? input.autoHandoff : readRef(autoHandoffRef)
  const autoHandoff = autoHandoffRaw === false ? false : DEFAULTS.autoHandoff
  const subagentMode = SUBAGENT_MODES.has(String(input.subagents ?? '').toLowerCase())
    ? String(input.subagents).toLowerCase()
    : DEFAULTS.subagents
  return {
    turnsWatch,
    turnsSoft,
    turnsUrgent,
    stepsWatch,
    stepsSoft,
    stepsUrgent,
    contextWatch,
    contextSoft,
    contextUrgent,
    autoHandoff,
    autoHandoffRef,
    handoffModels: normalizeHandoffModels(input.handoffModels),
    handoffDir: typeof input.handoffDir === 'string' && input.handoffDir.trim() !== '' ? input.handoffDir.trim() : DEFAULTS.handoffDir,
    language: String(input.language ?? DEFAULTS.language).toLowerCase().startsWith('en') ? 'en' : 'zh',
    handoffPrompt: typeof input.handoffPrompt === 'string' ? input.handoffPrompt.trim().slice(0, HANDOFF_PROMPT_MAX) : DEFAULTS.handoffPrompt,
    concludeTurn: input.concludeTurn !== false,
    autoOpenNewSession: input.autoOpenNewSession !== false,
    transcript: input.transcript !== false,
    transcriptMaxChars: clamp(finite(input.transcriptMaxChars, DEFAULTS.transcriptMaxChars), 10000, 2000000),
    transcriptReasoning: input.transcriptReasoning === true,
    transcriptToolOutput: input.transcriptToolOutput !== false,
    subagents: subagentMode,
    subagentTakeover: input.subagentTakeover !== false,
    subagentMaxItems: Math.round(clamp(finite(input.subagentMaxItems, DEFAULTS.subagentMaxItems), 0, 50)),
    subagentChars: Math.round(clamp(finite(input.subagentChars, DEFAULTS.subagentChars), 200, 8000)),
  }
}

/** A compact human-readable token count. */
function formatTokens(value) {
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)}B`
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}k`
  return String(Math.round(value))
}

/** The pressure level implied by one metric against its watch/soft/urgent thresholds. */
function metricLevel(value, watch, soft, urgent) {
  if (value >= urgent) return 'urgent'
  if (value >= soft) return 'recommended'
  if (value >= watch) return 'watch'
  return 'low'
}

/** Raise `level` to at least `candidate`; returns the winner. */
function higherLevel(level, candidate) {
  return LEVEL_RANK[candidate] > LEVEL_RANK[level] ? candidate : level
}

/** Compute the current handoff pressure from the folded Session state. */
function assess(state, config) {
  const ratio = state.contextWindow > 0 && state.lastInputTokens > 0 ? state.lastInputTokens / state.contextWindow : 0
  const turnLevel = metricLevel(state.turn, config.turnsWatch, config.turnsSoft, config.turnsUrgent)
  const stepLevel = metricLevel(state.step, config.stepsWatch, config.stepsSoft, config.stepsUrgent)
  const contextLevel = metricLevel(ratio, config.contextWatch, config.contextSoft, config.contextUrgent)
  const level = [turnLevel, stepLevel, contextLevel].reduce(higherLevel, 'low')
  const signals = []
  if (turnLevel !== 'low') signals.push(`turn ${state.turn} (${turnLevel})`)
  if (stepLevel !== 'low') signals.push(`step ${state.step} (${stepLevel})`)
  if (contextLevel !== 'low') signals.push(`context ${Math.round(ratio * 100)}% (${contextLevel})`)
  return { level, ratio, turnLevel, stepLevel, contextLevel, signals }
}

/**
 * Build the model-facing pressure block. Empty string means "say nothing".
 * `autoHandoff` is the value in force right now (see `createAutoState`); it
 * defaults to the activation snapshot for callers without a live settings read.
 */
function pressureText(state, assessment, config, autoHandoff = config.autoHandoff) {
  if (state === undefined) return ''
  const percent = Math.round(assessment.ratio * 100)
  const attributes = [
    `turn="${state.turn}"`,
    `step="${state.step}"`,
    `context="${percent}%"`,
    `context_tokens="${state.lastInputTokens}${state.contextWindow > 0 ? `/${state.contextWindow}` : ''}"`,
    `cumulative_tokens="${formatTokens(state.totalTokens)}"`,
  ]
  if (state.inputTokens > 0 && state.cacheReadTokens >= 0) {
    attributes.push(`cache_read="${Math.round((state.cacheReadTokens / state.inputTokens) * 100)}%"`)
  }

  const lines = [`<session-pressure ${attributes.join(' ')}>`, `level: ${assessment.level}`]
  if (state.handoffSucceeded) {
    lines.push('handoff: already completed in this session; do not call session_handoff again.')
  } else if (state.handoffPending.length > 0) {
    lines.push('handoff: a session_handoff call is already pending; do not start another.')
  } else if (!autoHandoff) {
    lines.push('handoff: automatic handoff is disabled (autoHandoff: false); only the manual button triggers it.')
  } else if (assessment.level === 'urgent') {
    lines.push('handoff: urgent — finish the current atomic action, then call session_handoff before starting anything new.')
  } else if (assessment.level === 'recommended') {
    lines.push('handoff: recommended — call session_handoff at the next durable checkpoint.')
  } else if (assessment.level === 'watch') {
    lines.push('handoff: watch — keep the next durable checkpoint in mind; do not interrupt atomic work.')
  } else {
    lines.push('handoff: not needed yet; keep working.')
  }
  if (assessment.signals.length > 0) lines.push(`signals: ${assessment.signals.join(', ')}`)
  lines.push(`thresholds: recommended at turn>=${config.turnsSoft}, step>=${config.stepsSoft}, context>=${Math.round(config.contextSoft * 100)}%; urgent at turn>=${config.turnsUrgent}, step>=${config.stepsUrgent}, context>=${Math.round(config.contextUrgent * 100)}%`)
  lines.push('</session-pressure>')
  return lines.join('\n')
}

/**
 * The policy section shown in every system prompt. `autoHandoff` must be the
 * value in force at assembly time: a registered section may hold a plain string,
 * so the caller passes a factory (see the activation wiring) rather than freezing
 * this text at activation.
 */
function policyText(config, autoHandoff = config.autoHandoff) {
  return `## Session longevity and handoff

Long sessions accumulate context and degrade reasoning quality. The host publishes a \`<session-pressure>\` block with the current turn, step, context usage, and a level: \`low\`, \`watch\`, \`recommended\`, or \`urgent\`.

When the level is \`recommended\` or \`urgent\` AND the work is at a durable checkpoint, call \`session_handoff\` exactly once. A durable checkpoint means:
- no file edit is half-applied and no long command is still running;
- the test/build state is known and recorded;
- the next unit of work can be stated without re-reading the whole conversation.

Before calling, fill the handoff completely: goal, current state, completed work, remaining work, decisions and constraints, key files, verification, and a self-contained next prompt. The next Session cannot see this conversation, so the next prompt must stand on its own.

**Important: Extract project name from README.** Before calling \`session_handoff\`, read the README file (README.md, README.rst, README.txt, etc.) in the project directory to extract the project name. Pass it as the \`projectName\` argument. This will set the new Session's title and opening line. If no README exists, infer from the project folder name or conversation context.

\`session_handoff\` writes a Markdown handoff plus a searchable transcript sidecar, opens a fresh Session in the same working directory, sends the continuation prompt, and ends this turn. The fresh Session reads the handoff first and greps the transcript only when a detail is missing. After it returns successfully, stop: the new Session has already started. Do not call it mid-step, do not call it for a trivial session, and never call it from a subagent Session.

When the handoff request names a next-Session mode (for example \`agentPreset: "ptc"\`), pass that exact id as the \`agentPreset\` argument. Omit \`agentPreset\` only when the request says to inherit the current mode.

${config.subagents === 'off' ? '' : `The handoff also snapshots this Session's subagents into the document. With \`subagents: "${config.subagents}"\`, still-running ones are ${config.subagents === 'interrupt' ? 'interrupted (fire-and-forget) so they stop spending tokens' : 'left running'}; the fresh Session receives a self-contained resume prompt for each unfinished subagent and respawns it with its own \`subagent\` tool. Do not rely on the fresh Session being able to message the old children directly.`}

${autoHandoff ? `Current thresholds: recommended at turn ${config.turnsSoft}, step ${config.stepsSoft}, or context ${Math.round(config.contextSoft * 100)}%; urgent at turn ${config.turnsUrgent}, step ${config.stepsUrgent}, or context ${Math.round(config.contextUrgent * 100)}%.` : 'Automatic handoff is disabled (`autoHandoff: false`): never call `session_handoff` on your own; only the user\'s manual handoff button triggers it.'}`
}

/** Render a bullet list, preserving multi-line items with indentation. */
function bulletList(items) {
  if (!Array.isArray(items)) return ''
  const rendered = items
    .filter((item) => typeof item === 'string' && item.trim() !== '')
    .map((item) => `- ${item.trim().replace(/\r?\n/g, '\n  ')}`)
  return rendered.join('\n')
}

/** Pick a fence longer than any backtick run inside the content. */
function codeFence(content) {
  const runs = String(content).match(/`+/g) ?? []
  const longest = runs.reduce((maximum, run) => Math.max(maximum, run.length), 0)
  return '`'.repeat(Math.max(3, longest + 1))
}

/** Cut text at a character budget, marking that it was shortened. */
function shorten(text, maximum) {
  const value = String(text ?? '')
  if (value.length <= maximum) return value
  return `${value.slice(0, Math.max(0, maximum - 1))}…`
}

/** Flatten one content-block array into plain Markdown-safe text. */
function contentText(content, maximum) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'image') {
      parts.push(`[image: ${block.attachment?.name ?? block.attachment?.mediaType ?? 'image'}]`)
    }
  }
  return shorten(parts.join('\n').trim(), maximum)
}

/** Render multi-line text as a Markdown blockquote. */
function quoteBlock(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n')
}

/**
 * Drop the delivery boilerplate the host appends to a delegated prompt
 * ("Your parent agent id is ... send_message ..."). It describes the old
 * parent, so it is noise for the successor.
 */
function stripParentBoilerplate(text) {
  return String(text ?? '')
    .replace(/\n\s*Your parent agent id is\b[\s\S]*$/i, '')
    .trim()
}

/**
 * Fold one subagent Session log into the pieces a successor needs: the original
 * task, the latest assistant progress, the last tools, and whether its final
 * turn actually completed.
 */
function summarizeSubagentEvents(events, maximum) {
  let task = ''
  let progress = ''
  let lastTurnReason
  let turns = 0
  let steps = 0
  let lastTime = 0
  const tools = []
  for (const event of Array.isArray(events) ? events : []) {
    const type = event?.type
    const data = event?.data ?? {}
    const time = Number(event?.time)
    if (Number.isFinite(time)) lastTime = Math.max(lastTime, time)
    if (type === 'turn/start') {
      turns = Math.max(turns, Number(data.turn) || 0)
      continue
    }
    if (type === 'step/start') {
      steps += 1
      continue
    }
    if (type === 'user/message') {
      // The first genuine user message is the task the parent handed over.
      if (data.source?.kind !== 'user') continue
      if (task === '') task = stripParentBoilerplate(contentText(data.content, maximum))
      continue
    }
    if (type === 'assistant/message') {
      const text = stripParentBoilerplate(contentText(data.message?.content, maximum))
      if (text !== '') progress = text
      continue
    }
    if (type === 'tool/call') {
      const name = typeof data.name === 'string' ? data.name : ''
      if (name !== '' && tools[tools.length - 1] !== name) {
        tools.push(name)
        if (tools.length > 6) tools.shift()
      }
      continue
    }
    if (type === 'turn/end') {
      lastTurnReason = data.reason?.kind
    }
  }
  return { task, progress, tools, turns, steps, lastTime, lastTurnReason }
}

/**
 * Snapshot the Session's subagents for the handoff.
 *
 * Only direct children are read in detail (deeper descendants belong to their
 * parent's task); every still-running descendant is interrupted when the
 * `interrupt` mode is active. The fresh Session cannot message these children
 * directly, so it receives self-contained resume prompts instead.
 */
async function collectSubagents(ctx, session, config, agent) {
  const report = {
    available: false,
    error: undefined,
    total: 0,
    running: 0,
    interruptRequested: 0,
    interruptFailed: 0,
    omitted: 0,
    items: [],
  }
  if (config.subagents === 'off') return report
  const service = serviceOf(ctx, 'subagents')
  if (service === undefined || typeof service.listDescendants !== 'function') return report
  report.available = true

  let rows
  try {
    rows = await service.listDescendants(session.id)
  } catch (error) {
    report.error = String(error)
    ctx.logger?.warn?.(`session_handoff could not list subagents: ${String(error)}`)
    return report
  }

  const children = (Array.isArray(rows) ? rows : []).filter(
    (row) => row !== null && typeof row === 'object' && row.kind === 'child' && typeof row.id === 'string' && row.id !== '',
  )
  report.running = children.filter((row) => row.activity === 'running').length

  let direct = children.filter((row) => (row.depth ?? 1) === 1)
  // Hosts that report a flat child list without depth still deserve a snapshot.
  if (direct.length === 0) direct = children
  report.total = direct.length
  report.omitted = Math.max(0, direct.length - config.subagentMaxItems)
  const chosen = config.subagentMaxItems > 0 ? direct.slice(0, config.subagentMaxItems) : []

  const query = serviceOf(ctx, 'sessionQuery')
  for (const row of chosen) {
    let summary = { task: '', progress: '', tools: [], turns: 0, steps: 0, lastTime: 0, lastTurnReason: undefined }
    if (query !== undefined && typeof query.readSession === 'function') {
      try {
        const snapshot = await query.readSession(row.id)
        summary = summarizeSubagentEvents(snapshot?.events, config.subagentChars)
      } catch (error) {
        ctx.logger?.warn?.(`session_handoff could not read subagent ${row.id}: ${String(error)}`)
      }
    }
    const item = {
      id: row.id,
      label: typeof row.label === 'string' && row.label.trim() !== '' ? row.label.trim() : undefined,
      mode: typeof row.mode === 'string' ? row.mode : 'unknown',
      depth: row.depth ?? 1,
      parentId: typeof row.parentId === 'string' ? row.parentId : undefined,
      activity: row.activity === 'running' ? 'running' : 'inactive',
      interruptRequested: false,
      interruptError: undefined,
      ...summary,
    }
    item.unfinished = item.activity === 'running' || item.lastTurnReason !== 'completed' || item.progress === ''
    report.items.push(item)
  }

  if (config.subagents === 'interrupt') {
    for (const row of children.filter((entry) => entry.activity === 'running')) {
      const item = report.items.find((entry) => entry.id === row.id)
      try {
        service.interrupt(
          row.id,
          agent !== undefined
            ? { kind: 'ancestor', agent }
            : { kind: 'user' },
        )
        report.interruptRequested += 1
        if (item !== undefined) item.interruptRequested = true
      } catch (error) {
        report.interruptFailed += 1
        if (item !== undefined) item.interruptError = String(error)
        ctx.logger?.warn?.(`session_handoff could not interrupt subagent ${row.id}: ${String(error)}`)
      }
    }
  }
  return report
}

/** Human-readable status for one subagent snapshot line. */
function subagentStatusText(item, config) {
  const labels = LABELS[config.language]
  if (item.activity !== 'running') return labels.subagentInactive
  if (item.interruptError !== undefined) return `${labels.subagentInterruptFailed} (${item.interruptError})`
  if (item.interruptRequested) return labels.subagentInterruptRequested
  return labels.subagentRunning
}

/** Render the "Subagents" section of the handoff document. */
function subagentMarkdown(report, config) {
  if (report === undefined || report.available !== true) return ''
  const labels = LABELS[config.language]
  const lines = [`## ${labels.subagents} (${report.items.length}/${report.total})`, '']
  if (report.error !== undefined) lines.push(`> ${labels.subagentUnavailable}: ${report.error}`, '')
  for (const [index, item] of report.items.entries()) {
    lines.push(`### ${index + 1}. ${item.label ?? item.id}`, '')
    lines.push(`- ${labels.subagentId}: \`${item.id}\``)
    lines.push(`- ${labels.subagentMode}: \`${item.mode}\` / depth ${item.depth}`)
    lines.push(`- ${labels.subagentStatus}: ${subagentStatusText(item, config)}`)
    lines.push(`- ${labels.subagentTurns}: ${item.turns} / ${item.steps}`)
    lines.push('')
    lines.push(`${labels.subagentTask}:`, '', quoteBlock(item.task !== '' ? item.task : labels.empty), '')
    if (item.progress !== '') {
      lines.push(`${labels.subagentProgress}:`, '', quoteBlock(item.progress), '')
    }
    if (item.tools.length > 0) {
      lines.push(`- ${labels.subagentTools}: ${item.tools.map((tool) => `\`${tool}\``).join(', ')}`, '')
    }
  }
  if (report.omitted > 0) lines.push(`> ${labels.subagentOmitted.replace('{n}', String(report.omitted))}`, '')
  return lines.join('\n')
}

/** Build the self-contained prompt the fresh Session uses to respawn one subagent. */
function buildSubagentResumePrompt(item, config) {
  const name = item.label ?? item.id
  const task = item.task !== '' ? item.task : undefined
  const progress = item.progress !== '' ? item.progress : undefined
  const tools = item.tools.length > 0 ? item.tools.map((tool) => `\`${tool}\``).join(', ') : undefined
  if (config.language === 'en') {
    const lines = [
      `You are taking over an unfinished subagent task from an old Session. Old subagent: ${name} (id: ${item.id}), state at handoff: ${item.activity}.`,
      '',
      'Original task:',
      task ?? '(no original task was recorded)',
      '',
      'What it had done so far:',
      progress ?? '(no assistant progress was recorded)',
    ]
    if (tools !== undefined) lines.push('', `Last tools: ${tools}`)
    lines.push(
      '',
      'Continue the work; do not redo what is already finished:',
      '1. First check the current workspace (files, git status, existing artifacts) and confirm the progress above still holds.',
      '2. Finish only what is missing. If the task is in fact complete, report the result and the evidence instead of redoing it.',
      '3. You cannot see the old Session; all context you need is in this prompt. State your assumptions and list anything that needs confirmation.',
      '4. Finish with: what you did, files changed, verification commands and results, and remaining risks.',
    )
    return lines.join('\n')
  }
  const lines = [
    `你接替旧会话里一个尚未完成的子智能体任务。旧子智能体：${name}（id: ${item.id}），交接时状态：${subagentStatusText(item, config)}。`,
    '',
    '原任务：',
    task ?? '（没有记录到原任务）',
    '',
    '它已经做到的：',
    progress ?? '（没有助手进展记录）',
  ]
  if (tools !== undefined) lines.push('', `最后调用的工具：${tools}`)
  lines.push(
    '',
    '请接着做，不要重复已完成的部分：',
    '1. 先核对工作区现状（文件、git 状态、已有产物），确认上面的进度仍然成立。',
    '2. 只补完未完成的部分；如果原任务实际上已经完成，直接汇报结论与证据，不要重做。',
    '3. 你看不到旧会话，所有必要背景都在本提示里；缺信息时写明假设，并列出需要确认的问题。',
    '4. 结束时给出：做了什么、改了哪些文件、验证命令与结果、剩余风险。',
  )
  return lines.join('\n')
}

/** Render the "Subagent takeover" block appended to the fresh Session prompt. */
function subagentTakeoverText(report, config) {
  if (report === undefined || report.available !== true || config.subagentTakeover !== true) return ''
  const labels = LABELS[config.language]
  if (report.total === 0 || report.items.length === 0) return ''
  const pending = report.items.filter((item) => item.unfinished)
  if (pending.length === 0) {
    return `\n\n## ${labels.subagentTakeoverTitle}\n${labels.subagentTakeoverDone}`
  }
  const lines = [
    `\n## ${labels.subagentTakeoverTitle}`,
    '',
    labels.subagentTakeoverIntro.replace('{n}', String(pending.length)),
    '',
  ]
  for (const [index, item] of pending.entries()) {
    const prompt = buildSubagentResumePrompt(item, config)
    const fence = codeFence(prompt)
    lines.push(`### ${index + 1}. ${item.label ?? item.id}`, '', `${fence}text`, prompt, fence, '')
  }
  return lines.join('\n').trimEnd()
}

/** Compact counters for the tool's structured output and result message. */
function subagentCounters(report, config) {
  const available = report?.available === true
  const items = available && Array.isArray(report.items) ? report.items : []
  return {
    available,
    total: available ? report.total : 0,
    running: available ? report.running : 0,
    interrupted: available ? report.interruptRequested : 0,
    takeover: available && config.subagentTakeover === true ? items.filter((item) => item.unfinished).length : 0,
    omitted: available ? report.omitted : 0,
  }
}

/**
 * Export the Session log as a searchable sidecar. It is deliberately not fed
 * into the fresh Session's context: the handoff document stays the hot summary,
 * and the new Session reads this file only when a detail is missing.
 */
function buildTranscriptMarkdown(options) {
  const { session, cwd, now, config, events } = options
  const lines = [
    '# Session transcript',
    '',
    `- Session: \`${session.id}\``,
    `- Exported: ${now.toISOString()}`,
    `- Working directory: \`${cwd}\``,
    '',
    '> Machine-exported evidence. Search this file with grep/read when a detail is missing; do not load it whole into context.',
    '',
  ]
  for (const event of events) {
    const type = event?.type
    const data = event?.data ?? {}
    if (type === 'turn/start') {
      lines.push('', `## Turn ${data.turn ?? '?'}`, '')
      continue
    }
    if (type === 'user/message') {
      // Runtime-context / compaction injections are not human turns.
      if (data.source?.kind !== 'user') continue
      const text = contentText(data.content, 12000)
      if (text !== '') lines.push('### User', '', text, '')
      continue
    }
    if (type === 'assistant/message') {
      const content = data.message?.content
      if (config.transcriptReasoning && Array.isArray(content)) {
        const reasoning = content
          .filter((block) => block?.type === 'reasoning' && typeof block.text === 'string')
          .map((block) => block.text)
          .join('\n')
        if (reasoning !== '') lines.push('#### Reasoning', '', shorten(reasoning, 8000), '')
      }
      const text = contentText(content, 12000)
      if (text !== '') lines.push('### Assistant', '', text, '')
      continue
    }
    if (type === 'tool/call') {
      const raw = typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {})
      const fence = codeFence(raw)
      lines.push(`### Tool call: ${data.name ?? 'unknown'}`, '', `${fence}json`, shorten(raw, 4000), fence, '')
      continue
    }
    if (type === 'tool/result') {
      if (!config.transcriptToolOutput) continue
      const text = contentText(data.message?.content, 8000)
      if (text !== '') lines.push('### Tool result', '', text, '')
      if (data.error !== undefined) {
        lines.push(`> Error: ${String(data.error?.name ?? data.error?.code ?? data.error)}`)
      }
    }
  }

  let body = lines.join('\n')
  const maximum = config.transcriptMaxChars
  if (body.length > maximum) {
    const headLength = Math.floor(maximum * 0.25)
    const tailLength = Math.max(0, maximum - headLength - 200)
    const omitted = body.length - headLength - tailLength
    body = `${body.slice(0, headLength)}\n\n<!-- ${omitted} characters omitted; search the original Session log if needed -->\n\n${body.slice(-tailLength)}`
  }
  return body
}

/** Build the durable handoff document. */
function buildHandoffMarkdown(options) {
  const { args, session, cwd, now, config, state, transcriptPath, preset, subagents } = options
  const labels = LABELS[config.language]
  const lines = [`# ${labels.title}`, '']
  lines.push(`- ${labels.createdAt}: ${now.toISOString()}`)
  lines.push(`- ${labels.fromSession}: \`${session.id}\``)
  lines.push(`- ${labels.turnStep}: ${state.turn} / ${state.step}`)
  lines.push(`- ${labels.cwd}: \`${cwd}\``)
  const nextPreset = typeof preset === 'string' && preset !== '' ? preset : session.header.agentPreset
  if (nextPreset !== undefined) lines.push(`- ${labels.preset}: \`${nextPreset}\``)
  lines.push('')

  if (typeof args.goal === 'string' && args.goal.trim() !== '') {
    lines.push(`## ${labels.goal}`, '', args.goal.trim(), '')
  }
  lines.push(`## ${labels.state}`, '', args.summary.trim(), '')

  const sections = [
    [labels.completed, args.completed],
    [labels.remaining, args.remaining],
    [labels.decisions, args.decisions],
    [labels.files, args.files],
    [labels.verification, args.verification],
  ]
  for (const [heading, items] of sections) {
    const body = bulletList(items)
    if (body !== '') lines.push(`## ${heading}`, '', body, '')
  }

  if (typeof args.reason === 'string' && args.reason.trim() !== '') {
    lines.push(`## ${labels.reason}`, '', args.reason.trim(), '')
  }

  const subagentSection = subagentMarkdown(subagents, config)
  if (subagentSection !== '') lines.push(subagentSection, '')

  if (typeof transcriptPath === 'string' && transcriptPath !== '') {
    lines.push(`## ${labels.transcript}`, '', `${labels.transcriptHint}:`, '', `\`${transcriptPath}\``, '')
  }

  const fence = codeFence(args.nextPrompt)
  lines.push(`## ${labels.next}`, '', `${fence}text`, args.nextPrompt.trim(), fence, '')
  return lines.join('\n')
}

/**
 * Resolve the project name for the continuation prompt.
 *
 * The session cwd is often the workspace root (e.g. the folder that holds all
 * project checkouts), not the actual project folder. When the cwd is the
 * workspace root, try to find the project name from the summary content or fall
 * back to the workspace root's own name.
 */
function projectNameOf(cwd, summary) {
  const name = basename(cwd)
  // If the cwd itself is the `workspaces` root, there is no project folder to
  // name; fall back to the workspace root's own name.
  if (name.toLowerCase() === 'workspaces') return name
  // If a parent directory is named `workspaces`, the folder directly under it
  // is the project — that is exactly `name`.
  // If the cwd is the workspace root (not a project folder), try to extract
  // the project name from the summary text. Look for patterns like:
  //   项目「XXX」 / 项目「XXX」 / project "XXX" / Project: XXX
  if (typeof summary === 'string' && summary !== '') {
    const patterns = [
      /项目「([^」]+)」/,
      /项目"([^"]+)"/,
      /project\s+"([^"]+)"/i,
      /Project:\s*(.+)/i,
    ]
    for (const re of patterns) {
      const m = summary.match(re)
      if (m && m[1]) return m[1].trim()
    }
  }
  return name
}

/** Build the first user message for the fresh Session. */
function buildContinuationPrompt(options) {
  const { handoffPath, summary, nextPrompt, config, transcriptPath, subagents, cwd, projectName } = options
  const transcriptNote = typeof transcriptPath === 'string' && transcriptPath !== ''
    ? (config.language === 'en'
      ? `\n\nIf a detail is missing from the handoff document, search the full transcript on demand (do not load it whole):\n${transcriptPath}`
      : `\n\n如果交接文档里缺少某个细节，可按需检索完整转录（不要整份读入）：\n${transcriptPath}`)
    : ''
  const takeoverNote = subagentTakeoverText(subagents, config)
  if (config.language === 'en') {
    return `You are taking over a handoff session for project "${projectName ?? projectNameOf(cwd, summary)}".

Read the handoff document first:
${handoffPath}

Handoff summary:
${summary}${transcriptNote}${takeoverNote}

Requirements:
1. Briefly confirm the task and current state you are taking over. Do not repeat completed work.
2. Continue from the first item under "Remaining"; if you change the order, say why.
3. Follow the decisions and constraints in the handoff document.
4. If the document conflicts with the repository's current state, trust the repository and point out the conflict.

Continuation prompt:
${nextPrompt}`
  }
  return `你正在接手项目「${projectName ?? projectNameOf(cwd, summary)}」的交接会话。

请先阅读交接文档：
${handoffPath}

交接摘要：
${summary}${transcriptNote}${takeoverNote}

要求：
1. 先简短确认你接手的任务和当前状态，不要重复已完成的工作。
2. 从“待办”中的第一项继续；如需调整顺序，请说明原因。
3. 遵守交接文档中的决策与约束。
4. 如果交接文档与仓库现状冲突，以仓库现状为准，并指出冲突。

继续指令：
${nextPrompt}`
}

/**
 * Resolve a Host service that this plugin can live without.
 *
 * Only `tools` and `systemPrompt` are hard requirements. Everything else is
 * looked up here so that a DSH build which renames, moves, or drops a service
 * degrades to a warning instead of failing plugin activation.
 */
function serviceOf(ctx, name) {
  if (ctx === undefined || ctx === null) return undefined
  try {
    if (typeof ctx.get === 'function') {
      // `get` is authoritative when it exists: a service it reports as absent is
      // absent, even if a stale property happens to linger on the context.
      return ctx.get(name)
    }
  } catch {
    // Lookup API changed shape: fall through to the property.
  }
  return ctx[name]
}

/** Normalize optional array arguments; the model may omit them. */
function stringList(value) {
  if (!Array.isArray(value)) return []
  return value.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
}

/** Case- and separator-insensitive path comparison key. */
function normalizePath(value) {
  return String(value ?? '').replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase()
}

/**
 * Whether the workspace registry holds this Session.
 * Returns true/false, or undefined when the registry cannot be read, so callers
 * can fall back to the weaker "log exists" check instead of failing hard.
 */
async function workspaceHolds(ctx, sessionId) {
  try {
    const workspaces = serviceOf(ctx, 'workspaceRegistry')?.list?.() ?? []
    if (!Array.isArray(workspaces) || workspaces.length === 0) return undefined
    return workspaces.some((workspace) => Array.isArray(workspace?.sessionIds) && workspace.sessionIds.includes(sessionId))
  } catch {
    return undefined
  }
}

/** Find the workspace that owns this cwd, if any. */
function workspaceFor(ctx, cwd) {
  try {
    const workspaces = serviceOf(ctx, 'workspaceRegistry')?.list?.() ?? []
    const target = normalizePath(cwd)
    // Longest prefix wins: a workspace nested inside another one (for example
    // F:\\project\\notes registered alongside F:\\project) must be matched before
    // its parent, otherwise the parent shadows it and the new Session is created
    // with a bare cwd that no workspace then accepts.
    let best
    let bestLength = -1
    for (const workspace of workspaces) {
      const root = normalizePath(workspace.path)
      const hit = target === root || target.startsWith(`${root}\\`) || target.startsWith(`${root}/`)
      if (hit && root.length > bestLength) {
        best = workspace
        bestLength = root.length
      }
    }
    return best
  } catch {
    return undefined
  }
}

/** Find an already-written handoff for this source Session after a Host restart. */
async function findExistingHandoff(directory, sessionId, labels) {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    const needles = [
      `- ${labels.fromSession}: \`${sessionId}\``,
      `- ${LABELS.zh.fromSession}: \`${sessionId}\``,
      `- ${LABELS.en.fromSession}: \`${sessionId}\``,
    ]
    const newSessionLabels = [labels.newSession, LABELS.zh.newSession, LABELS.en.newSession].filter(Boolean)
    const names = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md') && !entry.name.endsWith('.transcript.md'))
      .map((entry) => entry.name)
      .sort()
      .reverse()
    for (const name of names) {
      const path = join(directory, name)
      const text = await readFile(path, 'utf8')
      if (!needles.some((needle) => text.includes(needle))) continue
      let newSessionId
      for (const label of newSessionLabels) {
        const match = text.match(new RegExp(`^- ${label}: \`([^\`]+)\``, 'm'))
        if (match) {
          newSessionId = match[1]
          break
        }
      }
      const transcriptSection = text.split(/^## (?:完整转录|Full transcript)$/m)[1] ?? ''
      const transcriptMatch = transcriptSection.match(/`([^`\n]+\.transcript\.md)`/)
      return { path, newSessionId, transcriptPath: transcriptMatch?.[1] }
    }
  } catch {
    // Directory missing or unreadable: treat as no previous handoff.
  }
  return undefined
}

/**
 * Decide whether the Session recorded by a previous handoff is still reusable.
 *
 * A Session whose stored log was deleted can stay attached to this process for
 * the rest of its life, and `sessionController.resolveAgent` returns that live
 * Agent without touching disk. Reusing it strands the user in a conversation
 * that no longer exists after a restart, so durability is read from the Session
 * listing's `persisted` flag; the live-Agent probe stays only as a last resort.
 */
async function probeHandoffTarget(ctx, sessionId) {
  const query = serviceOf(ctx, 'sessionQuery')
  if (query !== undefined && typeof query.listSessions === 'function') {
    try {
      const records = await query.listSessions()
      const record = Array.isArray(records) ? records.find((entry) => entry?.header?.id === sessionId) : undefined
      if (record === undefined) return { durable: false, reason: 'it is no longer listed' }
      if (record.persisted !== true) {
        if (record.live === true) return { durable: false, reason: 'its Agent is still in memory but its stored log is gone' }
        return { durable: false, reason: 'neither a stored log nor a live Agent remains' }
      }
      // A stored log alone is not enough. A Session whose workspace attach was
      // refused still writes a log to disk, but no workspace lists it and the UI
      // cannot open it, so reusing it strands the user exactly like a deleted log.
      const held = await workspaceHolds(ctx, sessionId)
      if (held === false) return { durable: false, reason: 'its stored log exists but no workspace holds it' }
      if (held === true) return { durable: true, reason: 'its stored log is present and a workspace holds it' }
      return { durable: true, reason: 'its stored log is present (workspace membership unverified)' }
    } catch (error) {
      ctx.logger?.warn?.(`session_handoff: listing Sessions to verify ${sessionId} failed (${String(error)}); falling back to a live-Agent probe`)
    }
  }
  const persistence = serviceOf(ctx, 'sessionPersistence')
  if (persistence !== undefined && typeof persistence.stat === 'function') {
    try {
      const snapshot = await persistence.stat(sessionId)
      if (snapshot === undefined) return { durable: false, reason: 'persistence reports no stored log' }
      const held = await workspaceHolds(ctx, sessionId)
      if (held === false) return { durable: false, reason: 'its stored log exists but no workspace holds it' }
      if (held === true) return { durable: true, reason: 'persistence reports a stored log and a workspace holds it' }
      return { durable: true, reason: 'persistence reports a stored log (workspace membership unverified)' }
    } catch (error) {
      ctx.logger?.warn?.(`session_handoff: stat of previous new Session ${sessionId} failed (${String(error)}); falling back to a live-Agent probe`)
    }
  }
  try {
    const controller = serviceOf(ctx, 'sessionController')
    if (controller === undefined || typeof controller.resolveAgent !== 'function') {
      return { durable: true, reason: 'durability unverified: this DSH build exposes no sessionController' }
    }
    const resolved = await controller.resolveAgent(sessionId)
    if (resolved !== null && typeof resolved === 'object' && 'error' in resolved) {
      return { durable: false, reason: `resolveAgent reported ${String(resolved.error?.message ?? resolved.error)}` }
    }
    // A live Agent can still be unreachable in the sidebar when its workspace
    // attach was refused, so the membership check applies on this path too.
    const held = await workspaceHolds(ctx, sessionId)
    if (held === false) return { durable: false, reason: 'a live Agent remains but no workspace holds it' }
    if (held === true) return { durable: true, reason: 'a live Agent remains and a workspace holds it' }
    return { durable: true, reason: 'resolveAgent returned a live Agent (durability unverified)' }
  } catch (error) {
    return { durable: false, reason: `resolveAgent failed: ${String(error)}` }
  }
}

/** Register the tool. */
function createTool(ctx, config, completed, inFlight, getPressureState, runtime) {
  return {
    name: TOOL_NAME,
    description:
      'Create a durable handoff and continue the work in a fresh Session. Call this once, only at a clean checkpoint, when the <session-pressure> block reports level recommended or urgent. It writes a Markdown handoff plus a searchable transcript sidecar, snapshots this Session\'s subagents (optionally interrupting the ones still running, per config), opens a new Session in the same workspace, sends the continuation prompt with self-contained subagent resume prompts, and ends this turn. The new Session cannot see this conversation, so every argument must be self-contained.',
    parameters: {
      type: 'object',
      properties: {
        goal: {
          type: 'string',
          description: 'The overarching goal of the work, in one or two sentences. Optional when the summary already states it.',
        },
        summary: {
          type: 'string',
          description: 'Current state of the project and the exact point where the work stands. This is the most important field.',
        },
        completed: {
          type: 'array',
          items: { type: 'string' },
          description: 'Work that is finished and must not be redone. Include verification results.',
        },
        remaining: {
          type: 'array',
          items: { type: 'string' },
          description: 'Ordered next steps. The fresh Session starts with the first item.',
        },
        decisions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Decisions, constraints, conventions, and pitfalls the next Session must respect.',
        },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Key file paths and what each one contains or why it matters. Use workspace-relative paths where possible.',
        },
        verification: {
          type: 'array',
          items: { type: 'string' },
          description: 'Commands run and their results: tests, builds, type checks, and any known failures.',
        },
        reason: {
          type: 'string',
          description: 'Why the handoff is happening now, for example long session, high step count, or context pressure.',
        },
        nextPrompt: {
          type: 'string',
          description: 'A self-contained prompt for the fresh Session. State what to do next, which files to read first, and how to verify the result. Do not refer to "the previous conversation".',
        },
        forceNew: {
          type: 'boolean',
          description: 'Create a replacement Session even when this Session already has a recorded handoff. Use when the recorded new Session was deleted or is no longer visible in the workspace.',
        },
        agentPreset: {
          type: 'string',
          description: 'Agent preset id for the fresh Session, chosen by the user in the handoff panel. Omit to inherit the current Session preset.',
        },
        // Always offered: the panel's list comes from the live model catalog, so
        // there is no "no roster configured" state to hide the argument behind.
        // With a declared allow-list the description can name the exact pairs;
        // against a live catalog it names the contract instead and the call site
        // validates the pair against the roster read at that moment.
        model: config.handoffModels.length > 0
          ? handoffModelParameter(config.handoffModels)
          : liveModelParameter(),
        projectName: {
          type: 'string',
          description: 'The project name to use for the new Session title and continuation prompt opening line. IMPORTANT: Before calling this tool, read the README.md file (or README.rst, README.txt, etc.) in the project directory to extract the project name. If no README exists or the name cannot be determined, infer from the project folder name or conversation context. If omitted, falls back to the cwd basename.',
        },
      },
      required: ['summary', 'nextPrompt'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['created', 'reused'] },
          newSessionId: { type: 'string' },
          handoffPath: { type: 'string' },
          transcriptPath: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          subagents: {
            type: 'object',
            properties: {
              available: { type: 'boolean' },
              total: { type: 'number' },
              running: { type: 'number' },
              interrupted: { type: 'number' },
              takeover: { type: 'number' },
              omitted: { type: 'number' },
            },
            required: ['available', 'total', 'running', 'interrupted', 'takeover', 'omitted'],
            additionalProperties: false,
          },
          message: { type: 'string' },
        },
        required: ['status', 'newSessionId', 'handoffPath', 'transcriptPath', 'subagents', 'message'],
        additionalProperties: false,
      },
      render(_args, value) {
        return [{ type: 'text', text: value.message }]
      },
      presentationMeta(_args, value) {
        return {
          newSessionId: value.newSessionId,
          handoffPath: value.handoffPath,
          transcriptPath: value.transcriptPath ?? null,
        }
      },
    },
    async execute(args, exec) {
      const agent = exec.agent ?? serviceOf(ctx, 'agents')?.currentInitiator?.()
      if (agent === undefined) throw new Error('session_handoff must run inside an agent Session')
      const session = agent.session
      const header = session.header
      if (header.origin === 'subagent' || header.parentSession !== undefined) {
        throw new Error('session_handoff is only available in a top-level Session, not in a subagent Session')
      }

      const running = inFlight.get(session.id)
      if (running !== undefined) return await running

      const operation = performHandoff({ ctx, config, session, args, exec, getPressureState, runtime })
      inFlight.set(session.id, operation)
      try {
        const result = await operation
        completed.set(session.id, result)
        return result
      } finally {
        inFlight.delete(session.id)
      }
    },
  }
}

/** Perform the handoff: document, fresh Session, continuation prompt. */
async function performHandoff(options) {
  const { ctx, config, session, args, exec, getPressureState, runtime } = options
  const cwd = session.header.cwd ?? process.cwd()
  const labels = LABELS[config.language] ?? LABELS.zh
  const now = new Date()
  const state = (typeof getPressureState === 'function' ? getPressureState(session) : undefined) ?? {
    turn: 0,
    step: 0,
    contextWindow: 0,
    lastInputTokens: 0,
    totalTokens: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    handoffPending: [],
    handoffSucceeded: false,
    newSessionId: null,
  }

  const summary = String(args?.summary ?? '').trim()
  const nextPrompt = String(args?.nextPrompt ?? '').trim()
  const projectName = typeof args?.projectName === 'string' && args.projectName.trim() !== ''
    ? args.projectName.trim()
    : undefined
  const forceNew = args?.forceNew === true
  const requestedPreset = typeof args?.agentPreset === 'string' && args.agentPreset.trim() !== ''
    ? args.agentPreset.trim()
    : undefined
  const requestedModel = args?.model !== null && typeof args?.model === 'object'
    && typeof args.model.provider === 'string' && args.model.provider.trim() !== ''
    && typeof args.model.model === 'string' && args.model.model.trim() !== ''
    ? { provider: args.model.provider.trim(), model: args.model.model.trim() }
    : undefined
  if (summary === '') throw new Error('session_handoff requires a non-empty summary')
  if (nextPrompt === '') throw new Error('session_handoff requires a non-empty nextPrompt')
  // A requested model must be one the user was actually offered. Accepting an
  // unknown pair would either fail inside the Host or, worse, hand the user a
  // Session on another model than the one they picked. A declared allow-list is
  // checked strictly. Against a live catalog the roster cached on this
  // activation is the reference; when the catalog could not be read at all the
  // panel was showing a fallback list, so refusing would punish the user for a
  // Host problem - apply the pair and log the doubt instead.
  if (requestedModel !== undefined) {
    const matches = (rows) => (Array.isArray(rows) ? rows : [])
      .some((row) => row.provider === requestedModel.provider && row.model === requestedModel.model)
    const roster = runtime?.roster
    if (config.handoffModels.length > 0 && !matches(config.handoffModels)) {
      const allowed = config.handoffModels.map((row) => `${row.provider}/${row.model}`).join(', ') || 'none configured'
      throw new Error(`session_handoff: model ${requestedModel.provider}/${requestedModel.model} is not one of the configured handoffModels (${allowed}). Omit the model argument to inherit the current model, or add that pair to handoffModels.`)
    } else if (config.handoffModels.length === 0 && !matches(roster?.models)) {
      const known = (Array.isArray(roster?.models) ? roster.models : []).map((row) => `${row.provider}/${row.model}`).join(', ') || 'none readable'
      if (roster !== undefined && roster.source === 'catalog') {
        throw new Error(`session_handoff: model ${requestedModel.provider}/${requestedModel.model} is not in the model list the panel offered (known: ${known}). Pick a pair the panel shows, or omit the model argument to inherit the current model.`)
      }
      ctx.logger?.warn?.(`session_handoff: model ${requestedModel.provider}/${requestedModel.model} is not in the readable model list (${known}, source: ${roster?.source ?? 'pending'}); applying it anyway because the catalog could not be confirmed`)
    }
  }

  // A handoff cannot continue without creating and seeding a Session. Check this
  // before writing any file so an unsupported Host leaves nothing half-done.
  const sessionController = serviceOf(ctx, 'sessionController')
  if (sessionController === undefined
    || typeof sessionController.create !== 'function'
    || typeof sessionController.prompt !== 'function') {
    throw new Error('session_handoff needs the DSH sessionController service (create/prompt), which this DSH build does not expose. Update dsh-handoff-session; if it is already the latest version, this DSH release is not supported yet.')
  }

  const normalized = {
    goal: typeof args.goal === 'string' ? args.goal : undefined,
    summary,
    completed: stringList(args.completed),
    remaining: stringList(args.remaining),
    decisions: stringList(args.decisions),
    files: stringList(args.files),
    verification: stringList(args.verification),
    reason: typeof args.reason === 'string' ? args.reason : undefined,
    nextPrompt,
  }

  const directory = isAbsolute(config.handoffDir) ? config.handoffDir : join(cwd, config.handoffDir)
  const previousHandoff = await findExistingHandoff(directory, session.id, labels)
  const recordedId = previousHandoff !== undefined && typeof previousHandoff.newSessionId === 'string' && previousHandoff.newSessionId !== ''
    ? previousHandoff.newSessionId
    : undefined
  let previousTarget
  if (recordedId !== undefined && !forceNew) {
    previousTarget = await probeHandoffTarget(ctx, recordedId)
    if (!previousTarget.durable) {
      ctx.logger?.warn?.(`session_handoff: previous new Session ${recordedId} cannot be reused because ${previousTarget.reason}; creating a replacement`)
    }
  }
  if (previousHandoff !== undefined && recordedId !== undefined && !forceNew && previousTarget?.durable === true) {
    if (config.concludeTurn) exec.concludeTurn()
    const message = [
      'Handoff already completed for this Session.',
      `- New Session: ${recordedId}`,
      `- Handoff document: ${previousHandoff.path}`,
      ...(previousHandoff.transcriptPath !== undefined ? [`- Full transcript: ${previousHandoff.transcriptPath}`] : []),
      'Switch to the new Session in the sidebar to continue.',
    ].join('\n')
    return {
      status: 'reused',
      newSessionId: recordedId,
      handoffPath: previousHandoff.path,
      transcriptPath: previousHandoff.transcriptPath ?? null,
      subagents: subagentCounters(undefined, config),
      message,
    }
  }
  await mkdir(directory, { recursive: true })
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  const safeSession = session.id.slice(-8).replace(/[^a-zA-Z0-9_-]/g, '') || 'session'

  let transcriptPath
  if (config.transcript) {
    try {
      const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
      const transcript = buildTranscriptMarkdown({ session, cwd, now, config, events })
      transcriptPath = join(directory, `handoff-${stamp}-${safeSession}.transcript.md`)
      await writeFile(transcriptPath, transcript, 'utf8')
    } catch (error) {
      transcriptPath = undefined
      ctx.logger?.warn?.(`session_handoff could not write the transcript: ${String(error)}`)
    }
  }

  const subagents = await collectSubagents(ctx, session, config, exec.agent)
  const subagentStats = subagentCounters(subagents, config)

  const markdown = buildHandoffMarkdown({ args: normalized, session, cwd, now, config, state, transcriptPath, preset: requestedPreset, subagents })
  const handoffPath = join(directory, `handoff-${stamp}-${safeSession}.md`)
  await writeFile(handoffPath, markdown, 'utf8')

  let created
  let presetDropped = false
  let attachNote
  const workspace = workspaceFor(ctx, cwd)
  const sameDirectory = workspace !== undefined && workspace.path.replace(/[\\/]+$/, '').toLowerCase() === cwd.replace(/[\\/]+$/, '').toLowerCase()
  const preset = requestedPreset ?? session.header.agentPreset
  const createFreshSession = async () => {
    const request = sameDirectory ? { workspaceId: workspace.id } : { cwd }
    if (preset !== undefined && !presetDropped) request.agentPreset = preset
    const answer = await sessionController.create(request)
    if (answer === undefined || typeof answer.sessionId !== 'string' || answer.sessionId === '') {
      throw new Error('sessionController.create returned no sessionId')
    }
    if (workspace !== undefined && !sameDirectory) {
      // A workspace only accepts Sessions whose cwd is its own root. When the old
      // Session ran in a subdirectory (F:\project\notes inside F:\project) the
      // attach is refused, but the new Session already exists with the right cwd,
      // so keep it and report the grouping mismatch instead of failing the handoff.
      try {
        await workspace.attachSession?.(answer.sessionId)
      } catch (error) {
        attachNote = `- Workspace: the new Session works in ${cwd}, a subdirectory of the workspace rooted at ${workspace.path}, so DSH keeps it out of that workspace (${String(error)})`
      }
    }
    return answer
  }
  try {
    created = await createFreshSession()
  } catch (error) {
    // A preset id this profile no longer has (removed, renamed, or inherited from
    // an older DSH) makes session.create fail. The handoff document is already
    // valid, so retry once with the profile's own default instead of leaving the
    // user with no new Session at all.
    if (preset !== undefined && /preset/i.test(String(error))) {
      presetDropped = true
      try {
        created = await createFreshSession()
      } catch (retryError) {
        throw new Error(`The handoff document was written to ${handoffPath}, but creating the fresh Session failed: ${String(retryError)}`)
      }
    } else {
      throw new Error(`The handoff document was written to ${handoffPath}, but creating the fresh Session failed: ${String(error)}`)
    }
  }

  try {
    await writeFile(handoffPath, `${markdown.trimEnd()}\n\n- ${labels.newSession}: \`${created.sessionId}\`\n`, 'utf8')
  } catch (error) {
    ctx.logger?.warn?.(`session_handoff could not record the new Session id in the handoff document: ${String(error)}`)
  }

  // Switch model if the user selected one, before sending the continuation
  // prompt. selectModel is optional like the other Host services this feature
  // reaches: when the build does not expose it, say so in the log and let the
  // fresh Session keep the model it inherited - the handoff itself succeeded.
  if (requestedModel !== undefined) {
    if (typeof sessionController.selectModel === 'function') {
      try {
        await sessionController.selectModel({ sessionId: created.sessionId, ...requestedModel })
      } catch (error) {
        ctx.logger?.warn?.(`session_handoff: could not switch model to ${requestedModel.provider}/${requestedModel.model}: ${String(error)}`)
      }
    } else {
      ctx.logger?.warn?.(`session_handoff: this DSH build exposes no sessionController.selectModel; the fresh Session keeps its inherited model (requested ${requestedModel.provider}/${requestedModel.model})`)
    }
  }

  // Rename the new Session if projectName is provided.
  if (projectName !== undefined && typeof sessionController.rename === 'function') {
    try {
      await sessionController.rename({ sessionId: created.sessionId, title: projectName })
    } catch (error) {
      ctx.logger?.warn?.(`session_handoff: could not rename new Session to "${projectName}": ${String(error)}`)
    }
  }

  const continuation = buildContinuationPrompt({
    handoffPath,
    summary: normalized.summary,
    nextPrompt: normalized.nextPrompt,
    config,
    transcriptPath,
    subagents,
    cwd,
    projectName,
  })
  try {
    await sessionController.prompt(
      {
        requestId: randomUUID(),
        sessionId: created.sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: continuation }],
      },
      exec.signal,
    )
  } catch (error) {
    throw new Error(`The fresh Session ${created.sessionId} was created, but the continuation prompt was rejected: ${String(error)}. The handoff document is at ${handoffPath}.`)
  }

  if (config.concludeTurn) exec.concludeTurn()

  const message = [
    'Handoff complete. A fresh Session is running.',
    `- New Session: ${created.sessionId}`,
    ...(presetDropped ? [`- Preset: ${preset} is not available in this profile, so the new Session uses the default preset`] : []),
    ...(attachNote ? [attachNote] : []),
    ...(recordedId !== undefined && previousTarget?.durable === false ? [`- Replaced: ${recordedId} (${previousTarget.reason})`] : []),
    `- Handoff document: ${handoffPath}`,
    ...(transcriptPath !== undefined ? [`- Full transcript: ${transcriptPath}`] : []),
    ...(subagentStats.available && subagentStats.total > 0
      ? [`- Subagents: ${subagentStats.total} tracked, ${subagentStats.running} running, ${subagentStats.interrupted} interrupt requested, ${subagentStats.takeover} handed over`]
      : []),
    '- Continuation prompt: queued in the new Session',
    'Switch to the new Session in the sidebar to continue.',
  ].join('\n')
  return { status: 'created', newSessionId: created.sessionId, handoffPath, transcriptPath: transcriptPath ?? null, subagents: subagentStats, message }
}

/** Read the current agent-preset roster, tolerating profiles without the registry. */
async function listAgentPresets(ctx) {
  const registry = serviceOf(ctx, 'agentPresets')
  if (registry === undefined || typeof registry.remoteExportList !== 'function') return []
  try {
    const result = await registry.remoteExportList()
    const rows = Array.isArray(result?.presets) ? result.presets : []
    return rows
      .filter((row) => row !== null && typeof row === 'object' && typeof row.id === 'string' && row.id !== '')
      .map((row) => ({
        id: row.id,
        name: typeof row.name === 'string' && row.name !== '' ? row.name : row.id,
        ...(typeof row.description === 'string' && row.description !== '' ? { description: row.description } : {}),
        isDefault: row.isDefault === true,
        broken: row.broken !== undefined && row.broken !== false,
      }))
  } catch (error) {
    ctx.logger?.warn?.(`session_handoff: listing agent presets failed: ${String(error)}`)
    return []
  }
}

/** Read the pressure projection on either side of the 0.2 -> 0.3 registration change. */
function readPressureState(handle, projections, session) {
  if (handle !== undefined && typeof handle.stateOf === 'function') {
    try {
      return handle.stateOf(session)
    } catch {
      // Fall through to the legacy registry read below.
    }
  }
  // DSH 0.2.0-0.2.1 returns a disposer from register() and exposes the state
  // only through the registry-level stateOf(session, key) call.
  if (projections !== undefined && typeof projections.stateOf === 'function') {
    try {
      return projections.stateOf(session, PROJECTION_KEY)
    } catch {
      // Both the handle and the legacy registry read failed; continue without metrics.
    }
  }
  return undefined
}

/** Register the pressure projection. */
function registerProjection(ctx, config, getPresets, runtime) {
  const projections = serviceOf(ctx, 'sessionProjections')
  if (projections === undefined || typeof projections.register !== 'function') {
    ctx.logger?.warn?.('session-handoff: this DSH build exposes no sessionProjections service; pressure metrics and the panel status stay empty until it returns')
    return undefined
  }
  return projections.register({
    key: PROJECTION_KEY,
    stateVersion: 3,
    stateSchema: { parse: (value) => value },
    wire: {
      viewSchema: { parse: (value) => value },
      view: (state) => {
        const assessment = assess(state, config)
        return {
          turn: state.turn,
          step: state.step,
          contextWindow: state.contextWindow,
          lastInputTokens: state.lastInputTokens,
          totalTokens: state.totalTokens,
          ratio: assessment.ratio,
          level: assessment.level,
          metrics: [
            {
              id: 'turns',
              value: state.turn,
              watch: config.turnsWatch,
              soft: config.turnsSoft,
              urgent: config.turnsUrgent,
              level: assessment.turnLevel,
            },
            {
              id: 'steps',
              value: state.step,
              watch: config.stepsWatch,
              soft: config.stepsSoft,
              urgent: config.stepsUrgent,
              level: assessment.stepLevel,
            },
            {
              id: 'context',
              value: assessment.ratio,
              watch: config.contextWatch,
              soft: config.contextSoft,
              urgent: config.contextUrgent,
              level: assessment.contextLevel,
            },
          ],
          handoffPending: Array.isArray(state.handoffPending)
            ? state.handoffPending.length > 0
            : Boolean(state.handoffPending),
          handoffSucceeded: state.handoffSucceeded,
          newSessionId: state.newSessionId ?? null,
          autoOpenNewSession: config.autoOpenNewSession,
          // The live value, not the activation snapshot: the panel's switch shows what
          // the Host's volatile config ref (or, without one, the settings service)
          // holds right now, and `…Source` says how sure we are. `autoHandoff` is
          // evaluated first so `autoHandoffSource` below reports the same read.
          autoHandoff: effectiveAutoHandoff(runtime, config),
          autoHandoffSource: runtime?.auto?.source ?? 'config',
          autoHandoffError: runtime?.auto?.error ?? null,
          handoffPrompt: config.handoffPrompt,
          presets: typeof getPresets === 'function' ? getPresets() : [],
          models: runtime?.roster?.models ?? config.handoffModels,
          modelSource: runtime?.roster?.source ?? 'pending',
          modelFailures: runtime?.roster?.failures ?? [],
        }
      },
    },
    init: () => ({
      turn: 0,
      step: 0,
      contextWindow: 0,
      lastInputTokens: 0,
      totalTokens: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      handoffPending: [],
      handoffSucceeded: false,
      newSessionId: null,
    }),
    apply: (state, event) => {
      switch (event.type) {
        case 'turn/start':
          return { ...state, turn: Number(event.data?.turn) || state.turn }
        case 'step/start':
          // event.data.step is the step index within one turn; the policy needs
          // the cumulative session step count, so count step/start events.
          return { ...state, step: state.step + 1 }
        case 'request/context':
          return {
            ...state,
            contextWindow: Number(event.data?.contextWindow) || state.contextWindow,
          }
        case 'assistant/message': {
          const usage = event.data?.usage
          if (usage === undefined || usage === null) return state
          const uncached = Number(usage.inputTokens) || 0
          const cacheRead = Number(usage.cacheReadTokens) || 0
          const cacheWrite = Number(usage.cacheWriteTokens) || 0
          const prompt = uncached + cacheRead + cacheWrite
          const output = Number(usage.outputTokens) || 0
          const total = Number(usage.totalTokens) || prompt + output
          return {
            ...state,
            lastInputTokens: prompt,
            totalTokens: state.totalTokens + total,
            inputTokens: state.inputTokens + prompt,
            cacheReadTokens: state.cacheReadTokens + cacheRead,
          }
        }
        case 'tool/call': {
          if (event.data?.name !== TOOL_NAME) return state
          const callId = String(event.data.callId)
          const pending = Array.isArray(state.handoffPending) ? state.handoffPending : []
          return {
            ...state,
            handoffPending: [...pending.filter((id) => id !== callId), callId].slice(-8),
          }
        }
        case 'tool/result': {
          const callId = String(event.data?.message?.toolCallId ?? event.data?.callId ?? '')
          const pending = Array.isArray(state.handoffPending) ? state.handoffPending : []
          if (!pending.includes(callId)) return state
          const handoffPending = pending.filter((id) => id !== callId)
          if (event.data?.error !== undefined) return { ...state, handoffPending }
          const newSessionId = event.data?.meta?.newSessionId
          return {
            ...state,
            handoffPending,
            handoffSucceeded: true,
            ...(typeof newSessionId === 'string' && newSessionId !== '' ? { newSessionId } : {}),
          }
        }
        default:
          return state
      }
    },
  })
}

// Only core services are hard requirements. Subagents, sessionController,
// sessionQuery, sessionPersistence, workspaceRegistry, agentPresets, settings and
// modelController are resolved through serviceOf(), so a DSH build that renames,
// moves, or drops one of them degrades to a warning (or to the activation config
// for `autoHandoff`) instead of blocking activation.
export const inject = ['tools', 'systemPrompt', 'sessionProjections']

/** Activate the bundle. */
export async function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const completed = new Map()
  const inFlight = new Map()
  let presets = []
  let pressureHandle
  // Live mirrors of the two values the handoff panel owns: the model roster (from
  // the model catalog) and `autoHandoff` (from the settings service). They are
  // refreshed under throttles and read synchronously by the policy section, the
  // pressure block, the tool, and the projection.
  const runtime = {
    roster: createRosterState(config),
    auto: createAutoState(config),
  }
  const projections = serviceOf(ctx, 'sessionProjections')
  try {
    // 0.2.2+/0.3 return an awaitable handle; 0.2.0/0.2.1 return a synchronous
    // disposer and must be read through the registry-level stateOf fallback.
    pressureHandle = await registerProjection(ctx, config, () => presets, runtime)
  } catch (error) {
    ctx.logger?.warn?.(`session-handoff: the pressure projection could not be registered on this DSH build (${String(error)}); continuing without pressure metrics`)
  }
  const getPressureState = (session) => readPressureState(pressureHandle, projections, session)

  ctx.effect(() => {
    let stopped = false
    let presetTimer
    // Preset declarations may register just after this plugin activates. Keep
    // retrying briefly until the roster is non-empty, then stop polling.
    const refreshPresets = (attempt = 0) => {
      void listAgentPresets(ctx).then((rows) => {
        if (stopped) return
        if (rows.length > 0) {
          presets = rows
          return
        }
        if (attempt >= 20) return
        presetTimer = setTimeout(() => refreshPresets(attempt + 1), 500)
      })
    }
    refreshPresets()

    // Warm both live reads once at activation. Failures are recorded on the state
    // (and shown by the panel) rather than thrown: a build without the settings or
    // model-catalog service must still activate.
    ensureRoster(ctx, config, runtime.roster)
    ensureAutoHandoff(ctx, runtime.auto)

    const disposers = []
    // Each contribution is installed independently: a DSH build that changes
    // one API shape (systemPrompt.context, tools.register, ...) must not take
    // the rest of the plugin down with it.
    const install = (label, contribution) => {
      try {
        const dispose = contribution()
        if (typeof dispose === 'function') disposers.push(dispose)
      } catch (error) {
        ctx.logger?.warn?.(`session-handoff: ${label} could not be registered on this DSH build (${String(error)}); continuing without it`)
      }
    }

    install('the Session policy section', () => ctx.systemPrompt.section({
      name: 'session-handoff-policy',
      order: 650,
      // A section may hold a factory, so the auto-handoff sentence follows the
      // live value instead of the wording frozen at activation.
      text: () => policyText(config, effectiveAutoHandoff(runtime, config)),
    }))
    install('the pressure context block', () => ctx.systemPrompt.context({
      name: 'session-handoff-pressure',
      order: 4500,
      text: (context) => {
        const agent = context?.agent ?? context?.scope
        if (agent?.session === undefined) return ''
        const state = getPressureState(agent.session)
        if (state === undefined) return ''
        // Every prompt assembly is a natural, throttled refresh point: a switch
        // flipped in the panel is reflected in the next request's policy wording.
        ensureAutoHandoff(ctx, runtime.auto)
        ensureRoster(ctx, config, runtime.roster)
        return pressureText(state, assess(state, config), config, effectiveAutoHandoff(runtime, config))
      },
    }))
    install('the session_handoff tool', () => ctx.tools.register(createTool(ctx, config, completed, inFlight, getPressureState, runtime)))
    return () => {
      stopped = true
      if (presetTimer !== undefined) clearTimeout(presetTimer)
      for (const dispose of disposers.reverse()) {
        try {
          dispose?.()
        } catch (error) {
          ctx.logger?.warn?.(`session-handoff: cleanup failed: ${String(error)}`)
        }
      }
    }
  }, 'session-handoff activation')
}

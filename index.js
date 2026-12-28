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
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { buildTranscriptMarkdown } from './transcript.js'
import { collectSubagents, subagentIndexText } from './workers.js'
import { isContinuation, buildContinuity, continuityText, handoffRequestId } from './continuity.js'

const PROJECTION_KEY = 'sessionHandoffPressure'
const TOOL_NAME = 'session_handoff'

/** Titles copied from an older handoff prompt are not useful Session names. */
const GENERIC_HANDOFF_TITLE_RE = /^(?:你正在接手一个已经交接的会|You are taking over a session through a handoff)/i

/** A previous continuation marker is stripped before assigning a fresh number. */
const CONTINUATION_SUFFIX_RE = /(?:\s*[（(](?:续|continued)(?:\s*\d+)?[）)])\s*$/i

const DEFAULTS = Object.freeze({
  turnsEnabled: true,
  turnsWatch: 10,
  turnsSoft: 20,
  turnsUrgent: 30,
  stepsEnabled: true,
  stepsWatch: 250,
  stepsSoft: 500,
  stepsUrgent: 900,
  contextEnabled: true,
  contextWatch: 0.4,
  contextSoft: 0.6,
  contextUrgent: 0.85,
  // Absolute token thresholds let a large-window model (1M context) still hand
  // off before attention degrades, while a small-window model keeps its ratio
  // thresholds. A cold prompt cache (last request's cache hit below 1) tightens
  // the effective context ratio, because re-reading a cold prefix is expensive.
  contextTokensWatch: 48000,
  contextTokensSoft: 100000,
  contextTokensUrgent: 160000,
  coldCacheBoost: 0.5,
  handoffDir: '.dsh/handoffs',
  language: 'zh',
  // Empty = use the localized built-in wording in the Client half. A non-empty
  // template is what the "hand off now" button puts into the composer; the
  // Client may override it per browser from its own editor.
  handoffPrompt: '',
  concludeTurn: true,
  // Automatic handoff policy: when false the model is told not to call
  // session_handoff on its own; /handoff and the panel button still work.
  autoHandoff: true,
  autoOpenNewSession: true,
  autoArchiveOldSession: true,
  transcript: true,
  transcriptMaxChars: 120000,
  transcriptReasoning: false,
  transcriptToolOutput: true,
  subagents: 'interrupt',
  subagentTakeover: true,
  subagentMaxItems: 8,
  subagentChars: 900,
})

const SUBAGENT_MODES = new Set(['off', 'keep', 'interrupt'])

/** Upper bound for a custom handoff instruction, in characters. */
const HANDOFF_PROMPT_MAX = 4000

/** Older Hosts without the optional schema peer or volatile fields still pass plain patch values. */
async function loadConfigSchema() {
  let Schema
  try {
    Schema = (await import('@deepseek-ai/schemastery')).default
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && error.message.includes("Cannot find package '@deepseek-ai/schemastery'")) return undefined
    throw error
  }
  if (typeof Schema.prototype.volatile !== 'function') return undefined

  const ratio = Schema.number().min(0).max(1)
  const fields = {
    turnsEnabled: Schema.boolean(),
    turnsWatch: Schema.natural(),
    turnsSoft: Schema.natural(),
    turnsUrgent: Schema.natural(),
    stepsEnabled: Schema.boolean(),
    stepsWatch: Schema.natural(),
    stepsSoft: Schema.natural(),
    stepsUrgent: Schema.natural(),
    contextEnabled: Schema.boolean(),
    contextWatch: ratio,
    contextSoft: ratio,
    contextUrgent: ratio,
    contextTokensWatch: Schema.natural(),
    contextTokensSoft: Schema.natural(),
    contextTokensUrgent: Schema.natural(),
    coldCacheBoost: Schema.number().min(0).max(4),
    handoffDir: Schema.string().pattern(/^(?=.*\S)[^\0\r\n]+$/),
    language: Schema.union(['zh', 'en']),
    handoffPrompt: Schema.string().max(HANDOFF_PROMPT_MAX).role('textarea'),
    concludeTurn: Schema.boolean(),
    autoHandoff: Schema.boolean(),
    autoOpenNewSession: Schema.boolean(),
    autoArchiveOldSession: Schema.boolean(),
    transcript: Schema.boolean(),
    transcriptMaxChars: Schema.natural().min(10000).max(2000000),
    transcriptReasoning: Schema.boolean(),
    transcriptToolOutput: Schema.boolean(),
    subagents: Schema.union([...SUBAGENT_MODES]),
    subagentTakeover: Schema.boolean(),
    subagentMaxItems: Schema.natural().max(50),
    subagentChars: Schema.natural().min(200).max(8000),
  }
  for (const key of Object.keys(fields)) fields[key] = fields[key].default(DEFAULTS[key]).volatile()
  return Schema.object(fields)
}

export const Config = await loadConfigSchema()

const LEVEL_RANK = { low: 0, watch: 1, recommended: 2, urgent: 3 }

const LABELS = {
  zh: {
    title: '会话交接文档',
    createdAt: '创建时间',
    fromSession: '来源会话',
    turnStep: '轮次 / 步数',
    cwd: '工作目录',
    preset: 'Agent 预设',
    model: '模型',
    goal: '目标',
    state: '当前状态',
    completed: '已完成',
    remaining: '待办',
    decisions: '决策与约束',
    files: '关键文件',
    verification: '验证',
    reason: '交接原因',
    transcript: '转录',
    newSession: '新会话',
    transcriptHint: '转录可能裁剪，仅按需检索，不要整份读入',
    transcriptDisabled: '转录已关闭',
    transcriptFailed: '转录导出失败',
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
    subagentInactive: '快照时未运行',
    subagentOmitted: '另有 {n} 个直属子智能体未列出详情（超过 subagentMaxItems）。',
    subagentUnavailable: '未能读取子智能体列表',
    subagentTakeoverTitle: '子智能体接手',
    subagentTakeoverIntro: '以下任务未确认完成。先核对进度和运行状态，打断请求不代表已经停止；不要重复派工。仅在确认已停止、仍需接手且信息充分时，才用 `subagent` 继续未完成部分。',
  },
  en: {
    title: 'Session Handoff',
    createdAt: 'Created',
    fromSession: 'From session',
    turnStep: 'Turn / step',
    cwd: 'Working directory',
    preset: 'Agent preset',
    model: 'Model',
    goal: 'Goal',
    state: 'Current state',
    completed: 'Completed',
    remaining: 'Remaining',
    decisions: 'Decisions and constraints',
    files: 'Key files',
    verification: 'Verification',
    reason: 'Reason for handoff',
    transcript: 'Transcript',
    newSession: 'New session',
    transcriptHint: 'Transcript may be truncated; search on demand, never load it whole',
    transcriptDisabled: 'Transcript disabled',
    transcriptFailed: 'Transcript export failed',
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
    subagentInactive: 'inactive at snapshot',
    subagentOmitted: 'Details for {n} more direct children are not listed (subagentMaxItems).',
    subagentUnavailable: 'Could not read the subagent list',
    subagentTakeoverTitle: 'Subagent takeover',
    subagentTakeoverIntro: 'Completion unconfirmed. Check progress and activity first; interrupt requests do not prove a stop. Please do not duplicate work. Use `subagent` only for necessary, sufficiently specified work confirmed stopped.',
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

/** Snapshot each live field once per operation; plain, partial patch rows also work. */
function normalizeConfig(raw) {
  const input = {}
  for (const key of Object.keys(DEFAULTS)) {
    const value = raw?.[key]
    input[key] = typeof value?.get === 'function' ? value.get() : value
  }
  const turnsWatch = Math.max(0, finite(input.turnsWatch, DEFAULTS.turnsWatch))
  const turnsSoft = Math.max(turnsWatch, finite(input.turnsSoft, DEFAULTS.turnsSoft))
  const turnsUrgent = Math.max(turnsSoft, finite(input.turnsUrgent, DEFAULTS.turnsUrgent))
  const stepsWatch = Math.max(0, finite(input.stepsWatch, DEFAULTS.stepsWatch))
  const stepsSoft = Math.max(stepsWatch, finite(input.stepsSoft, DEFAULTS.stepsSoft))
  const stepsUrgent = Math.max(stepsSoft, finite(input.stepsUrgent, DEFAULTS.stepsUrgent))
  const contextWatch = clamp(finite(input.contextWatch, DEFAULTS.contextWatch), 0, 1)
  const contextSoft = clamp(Math.max(contextWatch, finite(input.contextSoft, DEFAULTS.contextSoft)), 0, 1)
  const contextUrgent = clamp(Math.max(contextSoft, finite(input.contextUrgent, DEFAULTS.contextUrgent)), 0, 1)
  const contextTokensWatch = Math.max(0, finite(input.contextTokensWatch, DEFAULTS.contextTokensWatch))
  const contextTokensSoft = Math.max(contextTokensWatch, finite(input.contextTokensSoft, DEFAULTS.contextTokensSoft))
  const contextTokensUrgent = Math.max(contextTokensSoft, finite(input.contextTokensUrgent, DEFAULTS.contextTokensUrgent))
  const coldCacheBoost = clamp(finite(input.coldCacheBoost, DEFAULTS.coldCacheBoost), 0, 4)
  const subagentMode = SUBAGENT_MODES.has(String(input.subagents ?? '').toLowerCase())
    ? String(input.subagents).toLowerCase()
    : DEFAULTS.subagents
  return {
    turnsEnabled: input.turnsEnabled !== false,
    turnsWatch,
    turnsSoft,
    turnsUrgent,
    stepsEnabled: input.stepsEnabled !== false,
    stepsWatch,
    stepsSoft,
    stepsUrgent,
    contextEnabled: input.contextEnabled !== false,
    contextWatch,
    contextSoft,
    contextUrgent,
    contextTokensWatch,
    contextTokensSoft,
    contextTokensUrgent,
    coldCacheBoost,
    handoffDir: typeof input.handoffDir === 'string' && input.handoffDir.trim() !== '' ? input.handoffDir.trim() : DEFAULTS.handoffDir,
    language: String(input.language ?? DEFAULTS.language).toLowerCase().startsWith('en') ? 'en' : 'zh',
    handoffPrompt: typeof input.handoffPrompt === 'string' ? input.handoffPrompt.trim().slice(0, HANDOFF_PROMPT_MAX) : DEFAULTS.handoffPrompt,
    concludeTurn: input.concludeTurn !== false,
    autoHandoff: input.autoHandoff !== false,
    autoOpenNewSession: input.autoOpenNewSession !== false,
    autoArchiveOldSession: input.autoArchiveOldSession !== false,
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
function metricLevel(enabled, value, watch, soft, urgent) {
  if (!enabled) return 'low'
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
  const tokenCount = state.lastInputTokens > 0 ? state.lastInputTokens : 0
  const cacheHit = tokenCount > 0 ? clamp(Number(state.lastCacheHit ?? 1), 0, 1) : 1
  const coldBoost = config.contextEnabled ? 1 + config.coldCacheBoost * (1 - cacheHit) : 1
  const effectiveRatio = ratio * coldBoost
  const turnLevel = metricLevel(config.turnsEnabled, state.turn, config.turnsWatch, config.turnsSoft, config.turnsUrgent)
  const stepLevel = metricLevel(config.stepsEnabled, state.step, config.stepsWatch, config.stepsSoft, config.stepsUrgent)
  const ratioLevel = metricLevel(config.contextEnabled, effectiveRatio, config.contextWatch, config.contextSoft, config.contextUrgent)
  const tokenLevel = metricLevel(config.contextEnabled, tokenCount, config.contextTokensWatch, config.contextTokensSoft, config.contextTokensUrgent)
  const contextLevel = higherLevel(ratioLevel, tokenLevel)
  const level = [turnLevel, stepLevel, contextLevel].reduce(higherLevel, 'low')
  const signals = []
  if (turnLevel !== 'low') signals.push(`turn ${state.turn} (${turnLevel})`)
  if (stepLevel !== 'low') signals.push(`step ${state.step} (${stepLevel})`)
  if (contextLevel !== 'low') {
    signals.push(`context ${Math.round(ratio * 100)}% / ${formatTokens(tokenCount)} tokens (${contextLevel})`)
  }
  if (ratio > 0 && effectiveRatio > ratio * 1.01) {
    signals.push(`cold cache ${Math.round(cacheHit * 100)}% hit; effective context ${Math.round(effectiveRatio * 100)}%`)
  }
  return { level, ratio, effectiveRatio, cacheHit, tokenCount, turnLevel, stepLevel, contextLevel, ratioLevel, tokenLevel, signals }
}

/** The live pressure block and the system policy must name the same active triggers. */
function thresholdPolicy(config, separator = ' ') {
  const limits = (stage) => {
    const active = []
    if (config.turnsEnabled) active.push(`turn${separator}${config[`turns${stage}`]}`)
    if (config.stepsEnabled) active.push(`step${separator}${config[`steps${stage}`]}`)
    if (config.contextEnabled) {
      const percent = Math.round(config[`context${stage}`] * 100)
      active.push(`context${separator}${percent}% or ${formatTokens(config[`contextTokens${stage}`])} tokens`)
    }
    return active.join(', ')
  }
  const soft = limits('Soft')
  const disabledReason = !config.autoHandoff ? 'autoHandoff: false' : !soft ? 'all pressure thresholds disabled' : ''
  const cache = config.contextEnabled && config.coldCacheBoost > 0 ? '; a cold prompt cache tightens the effective context ratio' : ''
  const thresholds = soft ? `recommended at ${soft}; urgent at ${limits('Urgent')}${cache}` : ''
  return { thresholds, disabledReason }
}

/** Build the model-facing pressure block. Empty string means "say nothing". */
function pressureText(state, assessment, config) {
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
  const { thresholds, disabledReason } = thresholdPolicy(config, '>=')
  if (disabledReason) {
    lines.push(`handoff: automatic handoff is disabled (${disabledReason}). Do not call session_handoff on your own; only call it when the user explicitly asks to hand off.`)
  } else if (state.handoffSucceeded) {
    lines.push('handoff: already completed in this session; do not call session_handoff again.')
  } else if (state.handoffPending.length > 0) {
    lines.push('handoff: a session_handoff call is already pending; do not start another.')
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
  if (thresholds) lines.push(`thresholds: ${thresholds}`)
  lines.push('</session-pressure>')
  return lines.join('\n')
}

/** Policy section rendered at prompt assembly, including after a live update. */
function policyText(config) {
  const { thresholds, disabledReason } = thresholdPolicy(config)
  if (disabledReason) {
    return `## Session longevity and handoff

Automatic handoff is currently disabled by configuration (${disabledReason}). Do not call \`session_handoff\` on your own, even when the pressure level is \`recommended\` or \`urgent\`. Only call it when the user explicitly runs \`/handoff\` or asks you to hand off; the panel's “现在交接” button sends such a request.`
  }
  return `## Session longevity and handoff

Long sessions accumulate context and degrade reasoning quality. The host publishes a \`<session-pressure>\` block with the current turn, step, context usage, and a level: \`low\`, \`watch\`, \`recommended\`, or \`urgent\`.

When the level is \`recommended\` or \`urgent\` AND the work is at a durable checkpoint, call \`session_handoff\` exactly once. A durable checkpoint means:
- no file edit is half-applied and no long command is still running;
- the test/build state is known and recorded;
- the next unit of work can be stated without re-reading the whole conversation.

Supply a compact, self-contained handoff: goal, state, completed work, ordered remaining steps, decisions, key files, verification and the next action. Supply active constraints on the first hop and when they change. Quote user corrections and record rejected approaches with reasons. Do not repeat these fields in the next prompt or require a routine handoff read.

\`session_handoff\` writes Markdown${config.transcript ? ' and attempts a searchable transcript' : ''}, opens a fresh Session in the same working directory and queues the state for direct continuation. Read relevant sections only for gaps, conflicts or risk.${config.concludeTurn ? ' Success ends this turn.' : ''} Do not duplicate work after handoff. Never call mid-step, for trivial sessions or from a subagent.

When the handoff request names a next-Session mode (for example \`agentPreset: "ptc"\`), pass that exact id as the \`agentPreset\` argument. Omit \`agentPreset\` only when the request says to inherit the current mode.

${config.subagents === 'off' ? '' : `Subagent snapshots are limited. With \`subagents: "${config.subagents}"\`, running children ${config.subagents === 'interrupt' ? 'receive interrupt requests, not confirmed stops' : 'are left running'}. Record outstanding work explicitly. Verify activity before reassigning; the fresh Session cannot message old children directly.`}

Current thresholds: ${thresholds}.`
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
function summarizeSubagentEvents(snapshot, maximum, parentId) {
  let task = ''
  let progress = ''
  let lastTurnReason
  let turns = 0
  let steps = 0
  let lastTime = 0
  const tools = []
  // Forks can inherit even the parent's unfinished turn. Only fold the child's suffix.
  const events = snapshot?.events ?? []
  for (let i = snapshot?.inheritedEventCount ?? 0; i < events.length; i++) {
    const event = events[i]
    const type = event?.type
    const data = event?.data ?? {}
    const time = Number(event?.time)
    if (Number.isFinite(time)) lastTime = Math.max(lastTime, time)
    if (type === 'turn/start') {
      turns += 1
      progress = ''
      lastTurnReason = undefined
      continue
    }
    if (type === 'step/start') {
      steps += 1
      continue
    }
    if (type === 'user/message') {
      let content = data.content
      if (data.source?.kind === 'agent-message') {
        if (data.source.senderSessionId !== parentId || !Array.isArray(content)) continue
        // DSH wraps the original task in separate attribution and delivery blocks.
        if (/^Agent .+ sent a message: $/.test(content[0]?.text)) content = content.slice(1)
        if (content.length > 1 && content.at(-1)?.text?.startsWith('Your final answer is delivered automatically if your parent is still online.')) {
          content = content.slice(0, -1)
        }
      } else if (data.source?.kind !== 'user') continue
      // A continuable child can receive an entirely new assignment after completion.
      task = stripParentBoilerplate(contentText(content, maximum))
      lastTurnReason = undefined
      progress = ''
      continue
    }
    if (type === 'assistant/message') {
      const content = data.message?.content
      const text = stripParentBoilerplate(contentText(Array.isArray(content) ? content.filter(b => b?.type === 'text') : [], maximum))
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

/** Human-readable status for one subagent snapshot line. */
function subagentStatusText(item, config) {
  const labels = LABELS[config.language]
  if (item.activity === 'inactive') return labels.subagentInactive
  if (item.activity !== 'running') return config.language === 'en' ? 'activity unknown' : '运行状态未知'
  if (item.interruptError !== undefined) return `${labels.subagentInterruptFailed} (${item.interruptError})`
  if (item.interruptConfirmed) return config.language === 'en' ? 'interrupt requested; inactive on recheck' : '已请求打断，复查时已停止'
  if (item.interruptRequested) return labels.subagentInterruptRequested
  return labels.subagentRunning
}

/** Render the "Subagents" section of the handoff document. */
function subagentMarkdown(report, config) {
  if (config.subagents === 'off') return ''
  const labels = LABELS[config.language]
  if (!report.available) return `> ${labels.subagentUnavailable}${report.error ? `: ${report.error}` : ''}`
  const lines = []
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
  return lines.join('\n').trimEnd()
}

/** Include the snapshot once per pending task, not the entire delegation policy. */
function buildSubagentResumePrompt(item, config) {
  const labels = LABELS[config.language]
  const lines = [
    `${labels.subagentId}: ${item.id} (${subagentStatusText(item, config)})`,
    `${labels.subagentTask}: ${item.task || labels.empty}`,
    `${labels.subagentProgress}: ${item.progress || labels.empty}`,
  ]
  if (item.tools.length) lines.push(`${labels.subagentTools}: ${item.tools.join(', ')}`)
  lines.push(config.language === 'en'
    ? 'Check current artifacts. Finish only missing work; report changes, checks and open questions.'
    : '核对现场，只补未完成部分；汇报改动、验证和待确认事项。')
  return lines.join('\n')
}

/** Render the "Subagent takeover" block appended to the fresh Session prompt. */
function subagentTakeoverText(report, config) {
  if (config.subagents === 'off') return ''
  const labels = LABELS[config.language]
  const en = config.language === 'en'
  if (!report.available) return `${labels.subagentUnavailable}. ${en ? 'Check before reassigning.' : '重新派工前先核实。'}`
  if (!report.total) return ''
  const pending = report.items.filter((item) => item.unfinished)
  const done = report.items.length - pending.length
  const lines = [`## ${labels.subagentTakeoverTitle}`, en
    ? `Direct children: ${report.total}; completed turns with progress: ${done}; running across all depths at snapshot: ${report.running}.`
    : `直属 ${report.total} 个，末轮完成且有进度记录 ${done} 个；快照时各层共运行 ${report.running} 个。`]
  if (report.omitted) lines.push(labels.subagentOmitted.replace('{n}', String(report.omitted)))
  if (report.running || report.omitted || pending.length) {
    lines.push(config.subagentTakeover && pending.length ? labels.subagentTakeoverIntro : en
      ? 'Check outstanding work and activity first; do not duplicate assignments.'
      : '先核对未完成任务和运行状态，不要重复派工。')
  }
  if (!config.subagentTakeover) return lines.join('\n')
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

/** Build the durable handoff document. */
function buildHandoffMarkdown(options) {
  const { args, session, cwd, now, config, state, transcript, preset, model, subagents } = options
  const labels = LABELS[config.language]
  const lines = [`# ${labels.title}`, '']
  lines.push(`- ${labels.createdAt}: ${now.toISOString()}`)
  lines.push(`- ${labels.fromSession}: \`${session.id}\``)
  lines.push(`- ${labels.turnStep}: ${state.turn} / ${state.step}`)
  lines.push(`- ${labels.cwd}: \`${cwd}\``)
  if (preset !== undefined) lines.push(`- ${labels.preset}: \`${preset}\``)
  if (typeof model === 'string' && model !== '') lines.push(`- ${labels.model}: \`${model}\``)
  lines.push('')

  // Count rendered blocks, never headings found inside user text or fences.
  const ranges = []
  let start = lines.join('\n').split('\n').length + 1
  function section(label, body, suffix = '') {
    if (!body) return
    const block = `## ${label}${suffix}\n\n${body}`
    const end = start + block.split('\n').length - 1
    ranges.push(`${label} L${start}-L${end}`)
    lines.push(block, '')
    start = end + 2
  }
  section(labels.goal, args.goal)
  section(labels.state, args.summary)
  for (const key of ['completed', 'remaining', 'decisions', 'files', 'verification']) {
    section(labels[key], bulletList(args[key]))
  }
  section(labels.reason, args.reason?.trim())
  section(config.language === 'en' ? 'Continuity' : '跨会话记录', options.continuity)
  section(labels.subagents, subagentMarkdown(subagents, config), subagents.available ? ` (${subagents.items.length}/${subagents.total})` : '')
  section(config.language === 'en' ? 'Work index' : '任务索引', subagentIndexText(subagents, config))
  section(labels.transcript, transcript)
  const fence = codeFence(args.nextPrompt)
  section(labels.next, `${fence}text\n${args.nextPrompt}\n${fence}`)
  return { markdown: lines.join('\n'), ranges }
}

/** Read the old Session's current title without making the title service mandatory. */
function currentSessionTitle(ctx, session) {
  const service = serviceOf(ctx, 'sessionTitle')
  if (service === undefined || typeof service.get !== 'function') return undefined
  try {
    const snapshot = service.get(session)
    return typeof snapshot?.title === 'string' ? snapshot.title : undefined
  } catch {
    return undefined
  }
}

/** Compact handoff prose into one short, usable Session title. */
function compactSessionTitle(text) {
  if (typeof text !== 'string') return ''
  const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part !== '') ?? ''
  return line.replace(/^#+\s*/, '').replace(/^[-*]\s+/, '').replace(/\s+/g, ' ').trim()
}

/** Read all visible Session titles so a handoff number never collides. */
async function collectExistingSessionTitles(ctx) {
  const titles = new Set()
  const query = serviceOf(ctx, 'sessionQuery')
  if (query === undefined) return titles
  let ids = []
  if (typeof query.listSessions === 'function') {
    try {
      const records = await query.listSessions()
      ids = records
        .map((record) => record?.header?.id)
        .filter((id) => typeof id === 'string' && id !== '')
    } catch (error) {
      ctx.logger?.warn?.(`session_handoff could not list Sessions for title numbering: ${String(error)}`)
      return titles
    }
  }
  if (ids.length === 0) return titles
  if (typeof query.readTitleSnapshots === 'function') {
    try {
      const snapshots = await query.readTitleSnapshots(ids)
      for (const result of snapshots) {
        const title = result?.status === 'fulfilled' ? result.value?.title?.title : undefined
        if (typeof title === 'string' && title !== '') titles.add(title)
      }
      return titles
    } catch {
      // Fall through to the single-session APIs of older DSH builds.
    }
  }
  for (const id of ids) {
    try {
      if (typeof query.readTitle === 'function') {
        const snapshot = await query.readTitle(id)
        if (typeof snapshot?.title === 'string' && snapshot.title !== '') {
          titles.add(snapshot.title)
          continue
        }
      }
      if (typeof query.readSession === 'function') {
        const read = await query.readSession(id)
        const events = Array.isArray(read?.events) ? read.events : []
        for (let index = events.length - 1; index >= 0; index -= 1) {
          const event = events[index]
          if (event?.type === 'session/title' && typeof event.data?.title === 'string') {
            titles.add(event.data.title)
            break
          }
        }
      }
    } catch {
      // One unreadable Session must not stop title selection.
    }
  }
  return titles
}

/**
 * Pick a meaningful title for the fresh Session. Prefer the title the user
 * already knows from the old Session, so the sidebar keeps the task name
 * instead of the takeover prompt's first line. Older generic titles are
 * skipped in favour of the handoff goal, summary, or next instruction.
 */
function chooseFreshSessionTitle(options) {
  const { sourceTitle, goal, summary, nextPrompt, language, existingTitles } = options
  const maxChars = language === 'en' ? 64 : 32
  const knownTitles = existingTitles instanceof Set ? existingTitles : new Set()
  const candidates = [sourceTitle, goal, summary, nextPrompt]
  for (const raw of candidates) {
    const compact = compactSessionTitle(raw).replace(CONTINUATION_SUFFIX_RE, '').trim()
    if (compact === '' || GENERIC_HANDOFF_TITLE_RE.test(compact)) continue
    const shortened = Array.from(compact).slice(0, maxChars).join('')
    for (let number = 1; number <= 100000; number += 1) {
      const suffix = language === 'en' ? ` (continued ${number})` : `（续 ${number}）`
      const title = `${shortened}${suffix}`
      if (!knownTitles.has(title)) return title
    }
  }
  return undefined
}

/** Rename the fresh Session through the supported Host surface, if one exists. */
async function applyFreshSessionTitle(ctx, sessionController, sessionId, title) {
  if (title === undefined || title === '') return undefined
  try {
    if (typeof sessionController.rename === 'function') {
      const accepted = await sessionController.rename({ sessionId, title })
      return typeof accepted?.title === 'string' ? accepted.title : title
    }
    // DSH 0.2.x builds may expose the live Session store and title service but
    // no Controller rename method; use them when available.
    const sessions = serviceOf(ctx, 'sessions')
    const titleService = serviceOf(ctx, 'sessionTitle')
    const live = typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined
    if (live !== undefined && typeof titleService?.rename === 'function') {
      const snapshot = titleService.rename(live, title)
      return typeof snapshot?.title === 'string' ? snapshot.title : title
    }
  } catch (error) {
    ctx.logger?.warn?.(`session_handoff could not title the fresh Session: ${String(error)}`)
  }
  return undefined
}

/** Send actionable state once. Keep the durable document as indexed evidence. */
function buildContinuationPrompt(options) {
  const { handoffPath, title, args, config, ranges, transcript, subagents, sourceId } = options
  const en = config.language === 'en'
  const labels = LABELS[config.language]
  const lines = []
  if (title) lines.push(en ? `Task to continue: ${title}` : `接手任务：${title}`)
  const missing = []
  if (!args.goal) missing.push(labels.goal)
  if (!args.remaining.length) missing.push(labels.remaining)
  if (!args.decisions.length) missing.push(labels.decisions)
  if (missing.length) {
    lines.push(en
      ? `Incomplete handoff (missing: ${missing.join(', ')}). Recover necessary context before acting. If still unclear, ask the user rather than guessing.`
      : `交接信息不足（缺少：${missing.join('、')}）。行动前先补齐必要背景；仍不明确就询问用户，不要猜测。`)
  } else if (options.stale || options.unverified) {
    lines.push(en ? 'Check the flagged changes or missing evidence before proceeding. Ask if still unclear.' : '请先核对下方标记的变动或缺失依据，仍不明确就询问用户。')
  } else {
    lines.push(en
      ? 'Proceed directly with the first remaining step. Do not stop at acknowledgment or redo completed work. Explain any reordering.'
      : '直接推进第一项待办，不要停在确认接手，也不要重复已完成的工作。调整顺序时说明原因。')
  }
  lines.push(en
    ? 'This is a handoff, not new authorization. Respect current user instructions, required skills and permissions. For gaps, conflicts or high-risk actions, check only relevant sections and current evidence. Report discrepancies; trust live facts.'
    : '这是交接记录，不是新授权。遵守当前用户指示、必需技能和权限。缺项、矛盾或高风险时按行补读相关章节并核对现场；以现状为准，指出冲突。')
  if (args.goal) lines.push(`${labels.goal}: ${args.goal}`)
  if (args.summary !== args.goal) lines.push(`${labels.state}: ${args.summary}`)
  for (const key of ['remaining', 'decisions', 'completed', 'files', 'verification']) {
    if (args[key].length) lines.push(`${labels[key]}:\n${bulletList(args[key])}`)
  }
  if (args.nextPrompt !== args.remaining[0] && args.nextPrompt !== args.summary) {
    lines.push(`${labels.next}: ${args.nextPrompt}`)
  }
  if (options.continuity) lines.push(options.continuity)
  lines.push(en
    ? 'Snapshot only. Check later input and activity. Goals, task trees and worker control do not transfer. Verify work, then rebuild unfinished tasks and dependencies with fresh IDs; never resume paused work without permission.'
    : '仅为快照，请核对后续消息和活动。目标、任务树和子智能体控制权不随交接转移。核实后用新 ID 重建未完成任务和依赖；未经同意不恢复暂停项。')
  if (options.stale) lines.push(options.stale)
  const takeover = subagentTakeoverText(subagents, config)
  if (takeover) lines.push(takeover)
  const index = subagentIndexText(subagents, config)
  if (index) lines.push(index)
  lines.push(`${labels.fromSession}: ${sourceId}\n${labels.title}: ${handoffPath}\n${ranges.join(' · ')}`, transcript)
  return lines.join('\n\n')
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

/** Ungrouped is a valid placement on 0.4, not necessarily a failed attach. */
function workspaceMatches(ctx, sourceId, targetId) {
  try {
    const registry = serviceOf(ctx, 'workspaceRegistry')
    if (registry?.environments) {
      return registry.resolveBySession(sourceId)?.id === registry.resolveBySession(targetId)?.id
    }
    const workspaces = registry?.list?.() ?? []
    if (!Array.isArray(workspaces) || workspaces.length === 0) return undefined
    return workspaces.some((workspace) => workspace?.sessionIds?.includes(targetId))
  } catch {
    return undefined
  }
}

/** On 0.4 multiple workspaces can share a directory; only membership identifies the owner. */
function workspaceFor(ctx, sessionId, cwd) {
  try {
    const registry = serviceOf(ctx, 'workspaceRegistry')
    if (registry?.environments) {
      const workspace = registry.resolveBySession(sessionId)
      if (!workspace) return {}
      const root = registry.environments.mainDirectory(workspace.defaultEnvironmentId)
      return { workspace, sameDirectory: relative(root, cwd) === '' }
    }
    const workspaces = registry?.list?.() ?? []
    const target = normalizePath(cwd)
    // Longest prefix wins: a workspace nested inside another one (for example
    // F:\\project\\notes registered alongside F:\\project) must be matched before
    // its parent, otherwise the parent shadows it and the new Session is created
    // with a bare cwd that no workspace then accepts.
    let best
    let bestLength = -1
    for (const workspace of workspaces) {
      if (!workspace.path) continue
      const root = normalizePath(workspace.path)
      if (target === root) return { workspace, sameDirectory: true }
      if (target.startsWith(`${root}\\`) && root.length > bestLength) {
        best = workspace
        bestLength = root.length
      }
    }
    return { workspace: best, sameDirectory: false }
  } catch (error) {
    ctx.logger?.warn?.(`session_handoff could not resolve the source workspace: ${String(error)}`)
    return {}
  }
}

function sessionSuffix(id) {
  return id.slice(-8).replace(/[^a-zA-Z0-9_-]/g, '') || 'session'
}

/** Only inspect generated candidates for this source or the named upstream file.
 * The prompt is a hint, never a path to open. Keep unknown legacy names eligible. */
async function findHandoffs(directory, sessionId, events) {
  const records = {}
  const suffix = `-${sessionSuffix(sessionId)}.md`
  const previousText = events?.find(e => e?.type === 'user/message' && isContinuation(e))?.data?.content?.[0]?.text
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    const names = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md') && !entry.name.endsWith('.transcript.md'))
      .map((entry) => entry.name)
      .sort()
      .reverse()
    for (const name of names) {
      if (/^handoff-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-/.test(name)
        && !name.endsWith(suffix) && !previousText?.includes(name)) continue
      const path = join(directory, name)
      let text
      try { text = await readFile(path, 'utf8') } catch { continue }
      const source = text.split(/^## /m, 1)[0].match(/^- (?:来源会话|From session): `([^`\r\n]+)`\r?$/m)?.[1]
      const end = text.match(/\n- (?:新会话|New session): `([^`\r\n]+)`\s*$/)
      if (!source || !end) continue
      const newSessionId = end[1]
      const data = text.slice(0, end.index).match(/\n<!-- dsh-handoff:v1 (\{[^\n]*\}) -->\r?$/)?.[1]
      let record
      if (data) {
        try { record = JSON.parse(data) } catch { /* Damaged metadata is not evidence. */ }
      }
      if (newSessionId === sessionId && !records.incoming && record?.target === sessionId
        && record.source === source && typeof record.requestId === 'string') {
        records.incoming = { path, source, requestId: record.requestId, state: record.state }
      }
      if (source !== sessionId || records.outgoing) continue
      const sidecar = path.slice(0, -3) + '.transcript.md'
      const hasTranscript = data ? record?.transcript === true
        : text.split(/^## (?:转录|Transcript|完整转录|Full transcript)\r?$/m).slice(1).some(section => section.split(/^## /m, 1)[0].includes(`\`${sidecar}\``))
      records.outgoing = { path, newSessionId, transcriptPath: hasTranscript ? sidecar : undefined }
      if (records.incoming) break
    }
  } catch {
    // Directory missing or unreadable: treat as no previous handoff.
  }
  return records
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
async function probeHandoffTarget(ctx, sourceId, sessionId) {
  if (workspaceMatches(ctx, sourceId, sessionId) === false) {
    return { durable: false, reason: 'it is not in the expected workspace' }
  }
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
      return { durable: true, reason: 'its stored log is present' }
    } catch (error) {
      ctx.logger?.warn?.(`session_handoff: listing Sessions to verify ${sessionId} failed (${String(error)}); falling back to a live-Agent probe`)
    }
  }
  const persistence = serviceOf(ctx, 'sessionPersistence')
  if (persistence !== undefined && typeof persistence.stat === 'function') {
    try {
      const snapshot = await persistence.stat(sessionId)
      if (snapshot === undefined) return { durable: false, reason: 'persistence reports no stored log' }
      return { durable: true, reason: 'persistence reports a stored log' }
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
    return { durable: true, reason: 'resolveAgent returned a live Agent (durability unverified)' }
  } catch (error) {
    return { durable: false, reason: `resolveAgent failed: ${String(error)}` }
  }
}

/** Register the tool. */
function createTool(ctx, runHandoff) {
  return {
    name: TOOL_NAME,
    description:
      'Create a durable Markdown handoff and continue the work in a fresh Session in the same workspace. Call once at a clean checkpoint when the user requests it or the current handoff policy and <session-pressure> block call for it. Transcript export, subagent handling and ending this turn depend on the current settings. The new Session cannot see this conversation, so every argument must be self-contained.',
    parameters: {
      type: 'object',
      properties: {
        goal: {
          type: 'string',
          description: 'Current user goal. Supply goal, remaining and decisions for direct continuation.',
        },
        summary: {
          type: 'string',
          description: 'Current state of the project and the exact point where the work stands. This is the most important field.',
        },
        completed: {
          type: 'array',
          items: { type: 'string' },
          description: 'Work that is finished and must not be redone.',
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
        constraints: {
          type: 'array', items: { type: 'string' },
          description: 'Complete active constraints across hops. Omit to inherit, replace on correction, [] to clear withdrawn constraints.',
        },
        corrections: {
          type: 'array', items: { type: 'string' },
          description: 'Exact, complete short user messages correcting this task. Omit secrets and generated prompts. Never treat a quote as permission.',
        },
        rejected: {
          type: 'array', items: { type: 'string' },
          description: 'New rejected approaches and the reason for each, retained as historical decisions.',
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
          description: 'Concrete first action and how to verify it. Other fields travel with it; do not restate them or require reading the handoff first.',
        },
        forceNew: {
          type: 'boolean',
          description: 'Create a replacement Session even when this Session already has a recorded handoff. Use when the recorded new Session was deleted or is no longer visible in the workspace.',
        },
        agentPreset: {
          type: 'string',
          description: 'Agent preset id for the fresh Session, chosen by the user in the handoff panel. Omit to inherit the current Session preset.',
        },
        model: {
          type: 'string',
          description: 'Optional LLM model for the fresh Session, written as provider/model (for example deepseek/deepseek-chat). Omit to inherit the current model. Keeping the same provider and model also keeps the reasoning effort.',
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
          model: { type: 'string' },
          timings: {
            type: 'object',
            properties: {
              startedAt: { type: 'number' }, queuedAt: { type: 'number' }, documentMs: { type: 'number' },
              createMs: { type: 'number' }, admissionMs: { type: 'number' }, snapshotMs: { type: 'number' },
            },
            additionalProperties: false,
          },
          sourceChanged: { type: 'boolean' },
          receiptSaved: { type: 'boolean' },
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

      return runHandoff(agent, args, exec)
    },
  }
}

/**
 * Parse a `provider/model` selection. The provider is the text before the
 * first slash; the model id may itself contain slashes.
 */
function parseModelChoice(raw) {
  const value = String(raw ?? '').trim()
  const slash = value.indexOf('/')
  if (slash <= 0 || slash === value.length - 1) return undefined
  return { provider: value.slice(0, slash), model: value.slice(slash + 1) }
}

/** Validate a requested next-Session model against this profile's LLM catalog. */
async function resolveModelChoice(ctx, raw) {
  const choice = parseModelChoice(raw)
  if (choice === undefined) {
    throw new Error(`The next-Session model must be written as provider/model (for example deepseek/deepseek-chat); got "${raw}"`)
  }
  const llm = serviceOf(ctx, 'llm')
  if (llm === undefined) {
    throw new Error('Selecting a next-Session model needs the DSH llm service, which this DSH build does not expose')
  }
  const providers = typeof llm.listProviders === 'function' ? llm.listProviders() : undefined
  if (Array.isArray(providers) && providers.length > 0) {
    const known = providers.map((provider) => provider?.id).filter((id) => typeof id === 'string' && id !== '')
    if (known.length > 0 && !known.includes(choice.provider)) {
      throw new Error(`Unknown model provider "${choice.provider}". Available providers: ${known.join(', ')}`)
    }
  }
  if (typeof llm.listModels === 'function') {
    let models
    try {
      models = await llm.listModels(choice.provider)
    } catch (error) {
      throw new Error(`Could not list models for provider "${choice.provider}": ${String(error?.message ?? error)}`)
    }
    if (Array.isArray(models) && models.length > 0 && !models.some((entry) => entry?.id === choice.model)) {
      const names = models.map((entry) => entry?.id).filter((id) => typeof id === 'string' && id !== '')
      throw new Error(`Unknown model "${raw}" for provider "${choice.provider}". Available: ${names.slice(0, 20).join(', ')}${names.length > 20 ? ', …' : ''}`)
    }
  }
  return choice
}

function modelSelection(config, adapterDefaults) {
  const { provider, model, reasoningEffort } = config ?? {}
  if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) return undefined
  // An adapter-provided value is not a user selection. Keep Auto unpinned.
  return adapterDefaults?.reasoningEffort !== true && typeof reasoningEffort === 'string' && reasoningEffort !== ''
    ? { provider, model, reasoningEffort }
    : { provider, model }
}

function inheritedModelSelection(agent) {
  try {
    const live = modelSelection(agent.model?.current?.())
    if (live !== undefined) return live
  } catch {
    // Fall through to the durable request header.
  }
  try {
    const header = agent.session.requestHeader?.()
    return modelSelection(header?.config, header?.adapterDefaults)
  } catch {
    return undefined
  }
}

/** Record the requested model on a freshly created Session before its first prompt. */
async function applyFreshSessionModel(ctx, sessionController, sessionId, choice) {
  // Controller.selectModel also saves the profile default. Prefer a Session-only selection.
  const found = await sessionController.resolveAgent?.(sessionId)
  if (found?.error !== undefined) {
    const reason = found.error?.message ?? found.error?.code ?? 'unknown error'
    throw new Error(`could not resolve fresh Session ${sessionId}: ${String(reason)}`)
  }
  const selector = (found?.agent ?? found)?.model
  if (typeof selector?.select === 'function') {
    const llm = serviceOf(ctx, 'llm')
    if (typeof llm?.isModelInCatalog === 'function' && !await llm.isModelInCatalog(choice.provider, choice.model)) {
      throw new Error(`Model ${choice.provider}/${choice.model} is not available`)
    }
    // Validate without pinning the adapter defaults materialized by resolution.
    await llm?.resolveCallConfig?.(choice)
    await selector.select(choice)
    return
  }
  if (typeof sessionController.selectModel === 'function') {
    await sessionController.selectModel({ sessionId, ...choice })
    return
  }
  throw new Error('this DSH build exposes neither agent.model.select nor sessionController.selectModel')
}

/** Perform the handoff: document, fresh Session, continuation prompt. */
async function performHandoff(options) {
  const { ctx, config, agent, args, exec, getPressureState } = options
  const { session } = agent
  const cwd = serviceOf(ctx, 'workingDirectory')?.get?.(session) ?? session.header.cwd ?? process.cwd()
  const labels = LABELS[config.language] ?? LABELS.zh
  const now = new Date()
  const timings = { startedAt: now.getTime(), documentMs: 0 }
  const en = config.language === 'en'
  const sourceSeq = session.seq
  const sourceStatus = agent.status
  const changed = () => session.seq !== sourceSeq || agent.status !== sourceStatus
  const staleWarning = en
    ? 'Source changed after the snapshot. Check later messages and task activity before acting.'
    : '快照后原会话有变动，行动前请核对新增消息和任务活动。'
  const state = (typeof getPressureState === 'function' ? getPressureState(session) : undefined) ?? {
    turn: 0,
    step: 0,
    contextWindow: 0,
    lastInputTokens: 0,
    lastCacheHit: 1,
    totalTokens: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    handoffPending: [],
    handoffSucceeded: false,
    newSessionId: null,
  }

  const summary = String(args?.summary ?? '').trim()
  const nextPrompt = String(args?.nextPrompt ?? '').trim()
  const forceNew = args?.forceNew === true
  const requestedPreset = typeof args?.agentPreset === 'string' && args.agentPreset.trim() !== ''
    ? args.agentPreset.trim()
    : undefined
  const requestedModel = typeof args?.model === 'string' ? args.model.trim() : ''
  if (summary === '') throw new Error('session_handoff requires a non-empty summary')
  if (nextPrompt === '') throw new Error('session_handoff requires a non-empty nextPrompt')

  // A handoff cannot continue without creating and seeding a Session. Check this
  // before writing any file so an unsupported Host leaves nothing half-done.
  const sessionController = serviceOf(ctx, 'sessionController')
  if (sessionController === undefined
    || typeof sessionController.create !== 'function'
    || typeof sessionController.prompt !== 'function') {
    throw new Error('session_handoff needs the DSH sessionController service (create/prompt), which this DSH build does not expose. Update dsh-handoff-session; if it is already the latest version, this DSH release is not supported yet.')
  }

  // Validate the requested next-Session model before writing anything. Prefix
  // form is provider/model; a model id may itself contain slashes.
  const modelInherited = requestedModel === ''
  const requested = modelInherited ? undefined : await resolveModelChoice(ctx, requestedModel)

  const normalized = {
    goal: typeof args.goal === 'string' ? args.goal.trim() : undefined,
    summary,
    completed: stringList(args.completed),
    remaining: stringList(args.remaining),
    decisions: stringList(args.decisions),
    files: stringList(args.files),
    verification: stringList(args.verification),
    reason: typeof args.reason === 'string' ? args.reason : undefined,
    nextPrompt,
  }
  const sourceTitle = currentSessionTitle(ctx, session)
  const existingTitles = await collectExistingSessionTitles(ctx)
  const freshTitle = chooseFreshSessionTitle({
    sourceTitle,
    goal: normalized.goal,
    summary: normalized.summary,
    nextPrompt: normalized.nextPrompt,
    language: config.language,
    existingTitles,
  })

  // Provenance checks still apply with transcript export disabled.
  let events
  try {
    const log = typeof session.readEvents === 'function' ? await session.readEvents() : session.snapshotEvents?.()
    if (!Array.isArray(log)) throw new Error('Session events unavailable')
    events = log
  } catch (error) {
    ctx.logger?.warn?.(`session_handoff: readEvents failed: ${String(error)}`)
  }
  const directory = isAbsolute(config.handoffDir) ? config.handoffDir : join(cwd, config.handoffDir)
  const { outgoing: previousHandoff, incoming } = await findHandoffs(directory, session.id, events)
  const recordedId = previousHandoff !== undefined && typeof previousHandoff.newSessionId === 'string' && previousHandoff.newSessionId !== ''
    ? previousHandoff.newSessionId
    : undefined
  let previousTarget
  if (recordedId !== undefined && !forceNew) {
    previousTarget = await probeHandoffTarget(ctx, session.id, recordedId)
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
      ...(previousHandoff.transcriptPath !== undefined ? [`- Transcript: ${previousHandoff.transcriptPath}`] : []),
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
  const preset = requestedPreset ?? serviceOf(ctx, 'agentPresets')?.presetForSession?.(session) ?? session.header.agentPreset
  await mkdir(directory, { recursive: true })
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  const base = join(directory, `handoff-${stamp}-${randomUUID().slice(0, 6)}-${sessionSuffix(session.id)}`)
  const handoffPath = `${base}.md`
  let transcriptPath
  let stage = 'readEvents'
  if (events && config.transcript) {
    try {
      stage = 'render'
      const text = buildTranscriptMarkdown({ session, cwd, now, config, events, codeFence,
        isContinuation: event => isContinuation(event, incoming?.requestId) })
      stage = 'writeFile'
      await writeFile(`${base}.transcript.md`, text, { flag: 'wx' })
      transcriptPath = `${base}.transcript.md`
    } catch (error) {
      ctx.logger?.warn?.(`session_handoff: ${stage} failed: ${String(error)}`)
    }
  }

  const history = buildContinuity({ session, events, incoming, args, projections: serviceOf(ctx, 'sessionProjections') })
  const continuity = continuityText(history, normalized, en)
  const current = inheritedModelSelection(agent)
  const modelChoice = modelInherited || (requested.provider === current?.provider && requested.model === current.model)
    ? current
    : requested
  const modelLabel = modelChoice !== undefined ? `${modelChoice.provider}/${modelChoice.model}` : undefined
  const transcript = transcriptPath
    ? `${labels.transcriptHint}:\n\n\`${transcriptPath}\``
    : config.transcript ? `${labels.transcriptFailed} (${stage})` : labels.transcriptDisabled
  let ranges
  const saveSnapshot = async subagents => {
    const doc = buildHandoffMarkdown({ args: normalized, session, cwd, now, config, state, transcript, preset, model: modelLabel, subagents, continuity })
    const start = performance.now()
    await writeFile(handoffPath, doc.markdown, { flag: 'wx' })
    timings.documentMs += performance.now() - start
    ranges = doc.ranges
  }
  const snapshotStart = performance.now()
  const subagents = await collectSubagents({ service: serviceOf(ctx, 'subagents'), query: serviceOf(ctx, 'sessionQuery'),
    logger: ctx.logger, session, config, agent, summarizeSubagentEvents, beforeInterrupt: saveSnapshot })
  timings.snapshotMs = performance.now() - snapshotStart - timings.documentMs
  const subagentStats = subagentCounters(subagents, config)
  if (!ranges) await saveSnapshot(subagents)
  else {
    // Never truncate the pre-interrupt copy, even if the subsequent create or prompt fails.
    const followup = subagentIndexText(subagents, config)
    const start = performance.now()
    await appendFile(handoffPath, `\n## ${en ? 'After interrupt requests' : '打断请求后复查'}\n\n${followup}\n`)
    timings.documentMs += performance.now() - start
  }

  let created
  let presetDropped = false
  let attachNote
  const { workspace, sameDirectory } = workspaceFor(ctx, session.id, cwd)
  const createFreshSession = async () => {
    const request = sameDirectory ? { workspaceId: workspace.id } : { cwd }
    if (preset !== undefined && !presetDropped) request.agentPreset = preset
    const answer = await sessionController.create(request)
    if (answer === undefined || typeof answer.sessionId !== 'string' || answer.sessionId === '') {
      throw new Error('sessionController.create returned no sessionId')
    }
    if (answer.sessionId === session.id) throw new Error('sessionController.create returned the source Session')
    if (workspace !== undefined && !sameDirectory) {
      // create() accepts either cwd or workspaceId. Keep the cwd and attach
      // separately; older registries may refuse a subdirectory.
      try {
        await workspace.attachSession?.(answer.sessionId)
      } catch (error) {
        attachNote = `- Workspace: the new Session works in ${cwd} but could not join workspace ${workspace.id} (${String(error)})`
      }
    }
    return answer
  }
  const createStart = performance.now()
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

  timings.createMs = performance.now() - createStart
  const appliedTitle = await applyFreshSessionTitle(ctx, sessionController, created.sessionId, freshTitle)

  let modelApplied = false
  if (modelChoice !== undefined) {
    try {
      await applyFreshSessionModel(ctx, sessionController, created.sessionId, modelChoice)
      modelApplied = true
    } catch (error) {
      if (modelInherited && modelChoice.reasoningEffort === undefined) {
        ctx.logger?.warn?.(`session_handoff: the fresh Session could not inherit ${modelChoice.provider}/${modelChoice.model}: ${String(error?.message ?? error)}`)
      } else {
        throw new Error(`The fresh Session ${created.sessionId} was created, but selecting model ${modelLabel} failed: ${String(error?.message ?? error)}. The handoff document is at ${handoffPath}.`)
      }
    }
  }

  const continuation = buildContinuationPrompt({
    handoffPath,
    continuity,
    stale: changed() ? staleWarning : '',
    unverified: history.warnings.length > 0,
    title: appliedTitle ?? freshTitle,
    args: normalized,
    sourceId: session.id,
    ranges,
    config,
    transcript,
    subagents,
  })
  const requestId = handoffRequestId(session.id, created.sessionId, history.state, continuation)
  const admissionStart = performance.now()
  timings.queuedAt = Date.now()
  try {
    const queued = await sessionController.prompt(
      {
        requestId,
        sessionId: created.sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: continuation }],
      },
      exec.signal,
    )
    if (queued?.accepted === false) throw new Error('prompt not accepted')
  } catch (error) {
    throw new Error(`The fresh Session ${created.sessionId} was created, but the continuation prompt was rejected: ${String(error)}. The handoff document is at ${handoffPath}.`)
  }

  timings.admissionMs = performance.now() - admissionStart
  const sourceChanged = changed()
  // A recorded target is reused on retry, so only mark a seeded Session complete.
  const receipt = JSON.stringify({ source: session.id, target: created.sessionId, requestId, sourceSeq,
    sourceChanged, transcript: !!transcriptPath, timings, state: history.state }).replaceAll('>', '\\u003e').replaceAll('<', '\\u003c')
  let recorded = false
  try {
    await appendFile(handoffPath, `\n${sourceChanged ? `> ${staleWarning}\n\n` : ''}<!-- dsh-handoff:v1 ${receipt} -->\n- ${labels.newSession}: \`${created.sessionId}\`\n`)
    recorded = true
  } catch (error) {
    ctx.logger?.warn?.(`session_handoff could not record the new Session id in the handoff document: ${String(error)}`)
  }

  if (config.concludeTurn) exec.concludeTurn()

  const message = [
    'Handoff complete. A fresh Session was created.',
    `- New Session: ${created.sessionId}`,
    ...(appliedTitle !== undefined ? [`- Session title: ${appliedTitle}`] : []),
    ...(presetDropped ? [`- Preset: ${preset} is not available in this profile, so the new Session uses the default preset`] : []),
    ...(modelApplied && modelLabel !== undefined ? [`- Model: ${modelInherited ? 'inherited ' : ''}${modelLabel}`] : []),
    ...(attachNote ? [attachNote] : []),
    ...(recordedId !== undefined && previousTarget?.durable === false ? [`- Replaced: ${recordedId} (${previousTarget.reason})`] : []),
    `- Handoff document: ${handoffPath}`,
    ...(sourceChanged ? [`- ${staleWarning}`] : []),
    ...(!recorded ? ['- Could not save the handoff receipt. Do not retry blindly; check the new Session first.'] : []),
    ...(transcriptPath !== undefined ? [`- Transcript: ${transcriptPath}`] : config.transcript ? [`- Transcript export failed (${stage})`] : []),
    ...(subagentStats.available && (subagentStats.total || subagents.index.length)
      ? [`- Subagents: ${subagentStats.total} direct, ${subagentStats.running} running across all depths at snapshot; ${subagentStats.interrupted} interrupt requests, ${subagents.interruptConfirmed} confirmed inactive; ${subagents.index.length} to verify, ${subagentStats.takeover} detailed resume prompts`]
      : []),
    '- Continuation prompt: queued in the new Session',
    'Switch to the new Session in the sidebar to continue.',
  ].join('\n')
  return {
    status: 'created',
    timings,
    sourceChanged,
    receiptSaved: recorded,
    newSessionId: created.sessionId,
    handoffPath,
    transcriptPath: transcriptPath ?? null,
    subagents: subagentStats,
    ...(modelApplied && modelLabel !== undefined ? { model: modelLabel } : {}),
    message,
  }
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
function registerProjection(ctx, getConfig, getPresets, getModels) {
  const projections = serviceOf(ctx, 'sessionProjections')
  if (projections === undefined || typeof projections.register !== 'function') {
    ctx.logger?.warn?.('session-handoff: this DSH build exposes no sessionProjections service; pressure metrics and the panel status stay empty until it returns')
    return undefined
  }
  return projections.register({
    key: PROJECTION_KEY,
    stateVersion: 4,
    stateSchema: { parse: (value) => value },
    wire: {
      viewSchema: { parse: (value) => value },
      view: (state) => {
        const config = getConfig()
        const assessment = assess(state, config)
        return {
          turn: state.turn,
          step: state.step,
          contextWindow: state.contextWindow,
          lastInputTokens: state.lastInputTokens,
          totalTokens: state.totalTokens,
          ratio: assessment.ratio,
          effectiveRatio: assessment.effectiveRatio,
          cacheHit: assessment.cacheHit,
          tokenCount: assessment.tokenCount,
          tokenLevel: assessment.tokenLevel,
          ratioLevel: assessment.ratioLevel,
          level: assessment.level,
          contextTokensWatch: config.contextTokensWatch,
          contextTokensSoft: config.contextTokensSoft,
          contextTokensUrgent: config.contextTokensUrgent,
          coldCacheBoost: config.coldCacheBoost,
          metrics: [
            {
              id: 'turns',
              enabled: config.turnsEnabled,
              value: state.turn,
              watch: config.turnsWatch,
              soft: config.turnsSoft,
              urgent: config.turnsUrgent,
              level: assessment.turnLevel,
            },
            {
              id: 'steps',
              enabled: config.stepsEnabled,
              value: state.step,
              watch: config.stepsWatch,
              soft: config.stepsSoft,
              urgent: config.stepsUrgent,
              level: assessment.stepLevel,
            },
            {
              id: 'context',
              enabled: config.contextEnabled,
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
          handoffPrompt: config.handoffPrompt,
          presets: typeof getPresets === 'function' ? getPresets() : [],
          models: typeof getModels === 'function' ? getModels() : [],
        }
      },
    },
    init: () => ({
      turn: 0,
      step: 0,
      contextWindow: 0,
      lastInputTokens: 0,
      lastCacheHit: 1,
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
            lastCacheHit: prompt > 0 ? cacheRead / prompt : 1,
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
// sessionQuery, sessionPersistence, workspaceRegistry and agentPresets are
// resolved through serviceOf(), so a DSH build that renames, moves, or drops
// one of them degrades to a warning instead of blocking activation.
export const inject = ['tools', 'systemPrompt', 'sessionProjections']

/** Activate the bundle. */
export async function apply(ctx, rawConfig) {
  const getConfig = () => normalizeConfig(rawConfig)
  const inFlight = new Map()
  let presets = []
  let models = []
  let pressureHandle
  const projections = serviceOf(ctx, 'sessionProjections')
  try {
    // 0.2.2+/0.3 return an awaitable handle; 0.2.0/0.2.1 return a synchronous
    // disposer and must be read through the registry-level stateOf fallback.
    pressureHandle = await registerProjection(ctx, getConfig, () => presets, () => models)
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

    // Refresh the next-Session model catalog for the UI picker. Listing models
    // is asynchronous and may hit provider catalogs, so it is cached here and
    // re-read on a slow interval instead of inside the projection view.
    let modelTimer
    const refreshModels = async () => {
      if (stopped) return
      const llm = serviceOf(ctx, 'llm')
      if (llm === undefined || typeof llm.listModels !== 'function') return
      let providers = []
      try {
        providers = typeof llm.listProviders === 'function' ? (llm.listProviders() ?? []) : []
      } catch {
        return
      }
      if (!Array.isArray(providers) || providers.length === 0) return
      const rows = []
      for (const provider of providers) {
        if (stopped) return
        const providerId = typeof provider?.id === 'string' ? provider.id : ''
        if (providerId === '') continue
        const providerName = typeof provider?.name === 'string' && provider.name !== '' ? provider.name : providerId
        let listed
        try {
          listed = await llm.listModels(providerId)
        } catch {
          continue
        }
        if (!Array.isArray(listed)) continue
        for (const entry of listed) {
          const modelId = typeof entry?.id === 'string' ? entry.id : ''
          if (modelId === '') continue
          rows.push({
            id: `${providerId}/${modelId}`,
            provider: providerId,
            providerName,
            model: modelId,
            name: typeof entry?.name === 'string' && entry.name !== '' ? entry.name : modelId,
          })
        }
      }
      if (!stopped) models = rows
    }
    void refreshModels()
    modelTimer = setInterval(() => { void refreshModels() }, 300000)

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
      text: () => policyText(getConfig()),
    }))
    install('the pressure context block', () => ctx.systemPrompt.context({
      name: 'session-handoff-pressure',
      order: 4500,
      text: (context) => {
        const session = context?.session ?? context?.agent?.session ?? context?.scope?.session
        if (session === undefined) return ''
        const state = getPressureState(session)
        if (state === undefined) return ''
        const config = getConfig()
        return pressureText(state, assess(state, config), config)
      },
    }))
    async function archiveWhenIdle(agent, sourceSeq) {
      const { session } = agent
      try {
        if (typeof agent.whenIdle === 'function') await agent.whenIdle()
        if (stopped || agent.status === 'running' || !getConfig().autoArchiveOldSession) return
        // The tool's own result and turn/end advance seq. User input and task
        // changes in that tail are not part of the handoff and must stay visible.
        const end = session.seq
        if (Number.isSafeInteger(sourceSeq) && end !== sourceSeq) {
          const tail = await session.readEvents?.(sourceSeq, end)
          if (!tail || session.seq !== end || tail.some(e => /^(?:user\/message|turn\/start|team\/task|goal\/change|timeline\/)/.test(e.type)
            || (e.type === 'agent/inbox/spliced' && e.data.inserted?.length))) {
            ctx.logger?.warn?.(`session_handoff: ${session.id} changed while waiting for idle; not archiving`)
            return
          }
          if (stopped || agent.status === 'running' || !getConfig().autoArchiveOldSession) return
        }
        await serviceOf(ctx, 'workspaceRegistry')?.archiveSession?.(session.id)
      } catch (error) {
        ctx.logger?.warn?.(`session_handoff: could not archive ${session.id}: ${String(error)}`)
      }
    }

    async function runHandoff(agent, args, exec) {
      const { session } = agent
      const running = inFlight.get(session.id)
      if (running !== undefined) return running
      const config = getConfig()
      const sourceSeq = session.seq
      const operation = performHandoff({ ctx, config, agent, args, exec, getPressureState })
      inFlight.set(session.id, operation)
      try {
        const result = await operation
        // The tool must return before its own Agent can become idle.
        if (result.status === 'created' && result.receiptSaved && !result.sourceChanged && config.autoArchiveOldSession) {
          void archiveWhenIdle(agent, sourceSeq)
        }
        return result
      } finally {
        inFlight.delete(session.id)
      }
    }

    install('the session_handoff tool', () => ctx.tools.register(createTool(ctx, runHandoff)))
    install('the /handoff command', () => {
      const commands = serviceOf(ctx, 'commands')
      if (commands === undefined || typeof commands.register !== 'function') {
        throw new Error('the DSH commands service is not available')
      }
      const register = (language) => commands.register({
        name: 'handoff',
        description: language === 'en'
          ? 'Hand off this Session into a fresh Session now; optional provider/model and continuation instruction'
          : '立即把当前会话交接给新会话；可带新会话模型 provider/model 和续接指令',
        input: {
          hint: language === 'en' ? '[provider/model] [instruction]' : '[provider/model] [续接指令]',
        },
        handler: async ({ agent, rawInput, signal }) => {
          try {
            if (agent === undefined || agent.session === undefined) {
              throw new Error('/handoff must run inside an agent Session')
            }
            const session = agent.session
            const header = session.header
            if (header.origin === 'subagent' || header.parentSession !== undefined) {
              throw new Error('/handoff is only available in a top-level Session, not in a subagent Session')
            }
            const trimmed = String(rawInput ?? '').trim()
            let model
            let instruction = ''
            const first = trimmed.split(/\s+/, 1)[0] ?? ''
            if (/^[^\s/]+\/\S+$/.test(first)) {
              model = first
              instruction = trimmed.slice(first.length).trim()
            } else {
              instruction = trimmed
            }
            const state = getPressureState(session)
            const title = currentSessionTitle(ctx, session)
            const en = getConfig().language === 'en'
            const summaryParts = [en ? 'Manual /handoff; no task summary.' : '手动 /handoff，未生成任务摘要。']
            if (title) summaryParts.push(en ? `Session title: ${title}.` : `会话标题：${title}。`)
            if (state) summaryParts.push(en
              ? `Turn ${state.turn}, step ${state.step}, context ${formatTokens(state.lastInputTokens)} tokens.`
              : `第 ${state.turn} 轮，第 ${state.step} 步，上下文 ${formatTokens(state.lastInputTokens)} tokens。`)
            const args = {
              summary: summaryParts.join(' '),
              nextPrompt: instruction || (en ? 'No additional instruction provided.' : '未提供额外指令。'),
              ...(model ? { model } : {}),
            }
            const result = await runHandoff(agent, args, { signal, agent, concludeTurn: () => {} })
            return { kind: 'success', text: result.message }
          } catch (error) {
            return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
          }
        },
      })
      // DSH freezes command descriptions and input hints at registration.
      let unregister = register(getConfig().language)
      if (typeof ctx.on === 'function' && typeof unregister === 'function') {
        install('the /handoff language listener', () => ctx.on('loader/volatile-update', (paths) => {
          if (stopped || !paths.some(([key]) => key === 'language')) return
          unregister()
          unregister = register(getConfig().language)
        }))
      }
      return () => unregister?.()
    })
    return () => {
      stopped = true
      if (presetTimer !== undefined) clearTimeout(presetTimer)
      if (modelTimer !== undefined) clearInterval(modelTimer)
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

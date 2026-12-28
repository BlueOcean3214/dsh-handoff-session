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
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import Schema from '@deepseek-ai/schemastery'

const PROJECTION_KEY = 'sessionHandoffPressure'
const TOOL_NAME = 'session_handoff'

/** Titles copied from an older handoff prompt are not useful Session names. */
const GENERIC_HANDOFF_TITLE_RE = /^(?:你正在接手一个已经交接的会|You are taking over a session through a handoff)/i

/** A previous continuation marker is stripped before assigning a fresh number. */
const CONTINUATION_SUFFIX_RE = /(?:\s*[（(](?:续|continued)(?:\s*\d+)?[）)])\s*$/i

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
  // Absolute token thresholds let a large-window model (1M context) still hand
  // off before attention degrades, while a small-window model keeps its ratio
  // thresholds. A cold prompt cache (last request's cache hit below 1) tightens
  // the effective context ratio, because re-reading a cold prefix is expensive.
  contextTokensWatch: 480000,
  contextTokensSoft: 1000000,
  contextTokensUrgent: 1600000,
  coldCacheBoost: 0.5,
  // Re-list the provider model catalog for the next-Session picker. 0 keeps
  // the one startup read but disables periodic polling.
  modelRefreshMs: 300000,
  // Client display controls. percentDisplay: auto = show the dock percentage
  // from watch upward, always = always, never = never (the tooltip keeps it).
  percentDisplay: 'auto',
  showTurns: true,
  showSteps: true,
  showContext: true,
  handoffDir: '.dsh/handoffs',
  // 'timestamp' keeps handoff-<time>-<session>.md; 'title' names the two files
  // after the conversation title and falls back to the timestamp form.
  handoffFileNaming: 'timestamp',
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
const PERCENT_DISPLAY_MODES = new Set(['auto', 'always', 'never'])

/**
 * Settings shown in the DSH plugin page. Health thresholds are volatile so a
 * change takes effect without restarting the plugin; the Handoff panel only
 * presents the current health and the handoff actions.
 */
export const Config = Schema.object({
  turnsWatch: Schema.natural().max(1000000).default(DEFAULTS.turnsWatch).description('轮数 · 留意阈值（开始提醒留意）').volatile(),
  turnsSoft: Schema.natural().max(1000000).default(DEFAULTS.turnsSoft).description('轮数 · 建议交接阈值（例如设为 50：到 50 轮才建议交接）').volatile(),
  turnsUrgent: Schema.natural().max(1000000).default(DEFAULTS.turnsUrgent).description('轮数 · 尽快交接阈值（应不小于建议交接阈值）').volatile(),
  stepsWatch: Schema.natural().max(1000000000).default(DEFAULTS.stepsWatch).description('步数 · 留意阈值').volatile(),
  stepsSoft: Schema.natural().max(1000000000).default(DEFAULTS.stepsSoft).description('步数 · 建议交接阈值（例如设为 1000：到 1000 步才建议交接）').volatile(),
  stepsUrgent: Schema.natural().max(1000000000).default(DEFAULTS.stepsUrgent).description('步数 · 尽快交接阈值（应不小于建议交接阈值）').volatile(),
  contextWatch: Schema.number().min(0).max(1).step(0.01).default(DEFAULTS.contextWatch).description('上下文占比 · 留意阈值（0.4 表示 40%）').volatile(),
  contextSoft: Schema.number().min(0).max(1).step(0.01).default(DEFAULTS.contextSoft).description('上下文占比 · 建议交接阈值（0.6 表示 60%）').volatile(),
  contextUrgent: Schema.number().min(0).max(1).step(0.01).default(DEFAULTS.contextUrgent).description('上下文占比 · 尽快交接阈值（0.85 表示 85%）').volatile(),
  contextTokensWatch: Schema.number().min(0).max(1000000000).step(1000).default(DEFAULTS.contextTokensWatch).description('上下文 token 数 · 留意阈值').volatile(),
  contextTokensSoft: Schema.number().min(0).max(1000000000).step(1000).default(DEFAULTS.contextTokensSoft).description('上下文 token 数 · 建议交接阈值').volatile(),
  contextTokensUrgent: Schema.number().min(0).max(1000000000).step(1000).default(DEFAULTS.contextTokensUrgent).description('上下文 token 数 · 尽快交接阈值').volatile(),
  coldCacheBoost: Schema.number().min(0).max(4).step(0.05).default(DEFAULTS.coldCacheBoost).description('冷缓存加成：0 关闭；越大，缓存命中率低时越早提醒（0–4）').volatile(),
})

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
    model: '模型',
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
    model: 'Model',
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

/** Resolve Schemastery volatile fields and plain config objects uniformly. */
function unwrapConfig(raw) {
  if (raw === null || typeof raw !== 'object') return {}
  const source = typeof raw.get === 'function' ? raw.get() : raw
  if (source === null || typeof source !== 'object') return {}
  const input = {}
  for (const [key, value] of Object.entries(source)) {
    input[key] = value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
  }
  return input
}

/** Normalize the bundle config once; patch rows may be partial or absent. */
function normalizeConfig(raw) {
  const input = unwrapConfig(raw)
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
  const modelRefreshMs = Math.round(clamp(finite(input.modelRefreshMs, DEFAULTS.modelRefreshMs), 0, 86400000))
  const percentDisplay = PERCENT_DISPLAY_MODES.has(String(input.percentDisplay ?? '').toLowerCase())
    ? String(input.percentDisplay).toLowerCase()
    : DEFAULTS.percentDisplay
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
    contextTokensWatch,
    contextTokensSoft,
    contextTokensUrgent,
    coldCacheBoost,
    modelRefreshMs,
    percentDisplay,
    showTurns: input.showTurns !== false,
    showSteps: input.showSteps !== false,
    showContext: input.showContext !== false,
    handoffDir: typeof input.handoffDir === 'string' && input.handoffDir.trim() !== '' ? input.handoffDir.trim() : DEFAULTS.handoffDir,
    handoffFileNaming: input.handoffFileNaming === 'title' ? 'title' : DEFAULTS.handoffFileNaming,
    language: String(input.language ?? DEFAULTS.language).toLowerCase().startsWith('en') ? 'en' : 'zh',
    handoffPrompt: typeof input.handoffPrompt === 'string' ? input.handoffPrompt.trim().slice(0, HANDOFF_PROMPT_MAX) : DEFAULTS.handoffPrompt,
    concludeTurn: input.concludeTurn !== false,
    autoHandoff: input.autoHandoff !== false,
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
  const tokenCount = state.lastInputTokens > 0 ? state.lastInputTokens : 0
  const cacheHit = tokenCount > 0 ? clamp(Number(state.lastCacheHit ?? 1), 0, 1) : 1
  const coldBoost = 1 + config.coldCacheBoost * (1 - cacheHit)
  const effectiveRatio = ratio * coldBoost
  const turnLevel = metricLevel(state.turn, config.turnsWatch, config.turnsSoft, config.turnsUrgent)
  const stepLevel = metricLevel(state.step, config.stepsWatch, config.stepsSoft, config.stepsUrgent)
  const ratioLevel = metricLevel(effectiveRatio, config.contextWatch, config.contextSoft, config.contextUrgent)
  const tokenLevel = metricLevel(tokenCount, config.contextTokensWatch, config.contextTokensSoft, config.contextTokensUrgent)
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
  if (!config.autoHandoff) {
    lines.push('handoff: automatic handoff is disabled (autoHandoff: false). Do not call session_handoff on your own; only call it when the user explicitly asks to hand off.')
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
  lines.push(`thresholds: recommended at turn>=${config.turnsSoft}, step>=${config.stepsSoft}, context>=${Math.round(config.contextSoft * 100)}% or ${formatTokens(config.contextTokensSoft)} tokens; urgent at turn>=${config.turnsUrgent}, step>=${config.stepsUrgent}, context>=${Math.round(config.contextUrgent * 100)}% or ${formatTokens(config.contextTokensUrgent)} tokens${config.coldCacheBoost > 0 ? '; a cold prompt cache tightens the effective context ratio' : ''}`)
  lines.push('</session-pressure>')
  return lines.join('\n')
}

/** Static policy section shown in every system prompt. */
function policyText(config) {
  if (!config.autoHandoff) {
    return `## Session longevity and handoff

Automatic handoff is currently disabled by configuration (\`autoHandoff: false\`). Do not call \`session_handoff\` on your own, even when the pressure level is \`recommended\` or \`urgent\`. Only call it when the user explicitly runs \`/handoff\` or asks you to hand off; the panel's “现在交接” button sends such a request.`
  }
  return `## Session longevity and handoff

Long sessions accumulate context and degrade reasoning quality. The host publishes a \`<session-pressure>\` block with the current turn, step, context usage, and a level: \`low\`, \`watch\`, \`recommended\`, or \`urgent\`.

When the level is \`recommended\` or \`urgent\` AND the work is at a durable checkpoint, call \`session_handoff\` exactly once. A durable checkpoint means:
- no file edit is half-applied and no long command is still running;
- the test/build state is known and recorded;
- the next unit of work can be stated without re-reading the whole conversation.

Before calling, fill the handoff completely: goal, current state, completed work, remaining work, decisions and constraints, key files, verification, and a self-contained next prompt. The next Session cannot see this conversation, so the next prompt must stand on its own.

\`session_handoff\` writes a Markdown handoff plus a searchable transcript sidecar, opens a fresh Session in the same working directory, sends the continuation prompt, and ends this turn. The fresh Session reads the handoff first and greps the transcript only when a detail is missing. After it returns successfully, stop: the new Session has already started. Do not call it mid-step, do not call it for a trivial session, and never call it from a subagent Session.

When the handoff request names a next-Session mode (for example \`agentPreset: "ptc"\`), pass that exact id as the \`agentPreset\` argument. Omit \`agentPreset\` only when the request says to inherit the current mode.

${config.subagents === 'off' ? '' : `The handoff also snapshots this Session's subagents into the document. With \`subagents: "${config.subagents}"\`, still-running ones are ${config.subagents === 'interrupt' ? 'interrupted (fire-and-forget) so they stop spending tokens' : 'left running'}; the fresh Session receives a self-contained resume prompt for each unfinished subagent and respawns it with its own \`subagent\` tool. Do not rely on the fresh Session being able to message the old children directly.`}

Current thresholds: recommended at turn ${config.turnsSoft}, step ${config.stepsSoft}, or context ${Math.round(config.contextSoft * 100)}% / ${formatTokens(config.contextTokensSoft)} tokens; urgent at turn ${config.turnsUrgent}, step ${config.stepsUrgent}, or context ${Math.round(config.contextUrgent * 100)}% / ${formatTokens(config.contextTokensUrgent)} tokens.${config.coldCacheBoost > 0 ? ' When the last request\'s prompt cache hit rate is low, the effective context ratio is raised so the handoff trigger fires earlier.' : ''}`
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
  const { args, session, cwd, now, config, state, transcriptPath, preset, model, subagents } = options
  const labels = LABELS[config.language]
  const lines = [`# ${labels.title}`, '']
  lines.push(`- ${labels.createdAt}: ${now.toISOString()}`)
  lines.push(`- ${labels.fromSession}: \`${session.id}\``)
  lines.push(`- ${labels.turnStep}: ${state.turn} / ${state.step}`)
  lines.push(`- ${labels.cwd}: \`${cwd}\``)
  const nextPreset = typeof preset === 'string' && preset !== '' ? preset : session.header.agentPreset
  if (nextPreset !== undefined) lines.push(`- ${labels.preset}: \`${nextPreset}\``)
  if (typeof model === 'string' && model !== '') lines.push(`- ${labels.model}: \`${model}\``)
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

/** Build the first user message for the fresh Session. */
function buildContinuationPrompt(options) {
  const { handoffPath, title, summary, nextPrompt, config, transcriptPath, subagents } = options
  const taskLine = typeof title === 'string' && title.trim() !== ''
    ? (config.language === 'en' ? `Task to continue: ${title.trim()}\n\n` : `接手任务：${title.trim()}\n\n`)
    : ''
  const transcriptNote = typeof transcriptPath === 'string' && transcriptPath !== ''
    ? (config.language === 'en'
      ? `\n\nIf a detail is missing from the handoff document, search the full transcript on demand (do not load it whole):\n${transcriptPath}`
      : `\n\n如果交接文档里缺少某个细节，可按需检索完整转录（不要整份读入）：\n${transcriptPath}`)
    : ''
  const takeoverNote = subagentTakeoverText(subagents, config)
  if (config.language === 'en') {
    return `${taskLine}You are taking over a session through a handoff.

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
  return `${taskLine}你正在接手一个已经交接的会话。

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
 * Resolve a workspace's main directory across DSH versions.
 * DSH 0.4 removed Workspace.path in favor of the default environment's
 * main directory; older builds only expose workspace.path.
 */
function workspaceRoot(ctx, workspace) {
  let root = workspace?.path
  if (typeof workspace?.defaultEnvironmentId === 'string') {
    try {
      const environments = serviceOf(ctx, 'workspaceRegistry')?.environments
      const resolved = typeof environments?.mainDirectory === 'function'
        ? environments.mainDirectory(workspace.defaultEnvironmentId)
        : undefined
      if (typeof resolved === 'string' && resolved.trim() !== '') root = resolved
    } catch {
      // Fall back to workspace.path for hosts without environment directories.
    }
  }
  return normalizePath(root)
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
      const root = workspaceRoot(ctx, workspace)
      if (root === '') continue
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

/** Drop a final path separator so the workspace folder name is stable. */
export function trimTrailingSeparators(value) {
  return String(value ?? '').replace(/[\\/]+$/, '')
}

/** Folder name for the current workspace, falling back to the cwd basename. */
export function workspaceFolderName(ctx, cwd) {
  let raw = ''
  try {
    const workspace = workspaceFor(ctx, cwd)
    if (workspace !== undefined) {
      if (typeof workspace.path === 'string' && workspace.path.trim() !== '') raw = workspace.path
      if (typeof workspace.defaultEnvironmentId === 'string') {
        const environments = serviceOf(ctx, 'workspaceRegistry')?.environments
        const resolved = typeof environments?.mainDirectory === 'function'
          ? environments.mainDirectory(workspace.defaultEnvironmentId)
          : undefined
        if (typeof resolved === 'string' && resolved.trim() !== '') raw = resolved
      }
    }
  } catch {
    // Fall back to the cwd basename when the registry shape is unavailable.
  }
  // Do not use workspaceRoot() here: it lowercases paths for comparison and
  // would lose the original folder-name casing on disk.
  const name = basename(trimTrailingSeparators(raw || String(cwd ?? '')))
  return name !== '' ? name : 'workspace'
}

/**
 * Expand `{workspace}` in handoffDir, then resolve an absolute path or a path
 * relative to the session cwd. This keeps one folder per workspace under a
 * shared handoff root.
 */
export function resolveHandoffDirectory(ctx, cwd, configured) {
  const expanded = String(configured).replace(/\{workspace\}/gi, workspaceFolderName(ctx, cwd))
  return isAbsolute(expanded) ? expanded : join(cwd, expanded)
}

/** Make a conversation title safe as a file stem on Windows and POSIX. */
export function handoffTitleStem(sourceTitle) {
  const title = typeof sourceTitle === 'string' ? sourceTitle.trim().replace(/\.md$/i, '') : ''
  if (title === '' || GENERIC_HANDOFF_TITLE_RE.test(title)) return undefined
  let stem = Array.from(title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, ''))
    .slice(0, 80)
    .join('')
    .replace(/[.\s]+$/g, '')
  if (stem === '') return undefined
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(stem)) stem = `对话-${stem}`
  return stem
}

/**
 * Pick a stem whose handoff and transcript files do not overwrite an existing
 * pair. The title-shaped name wins; conflicts get the timestamp fallback, then
 * a numeric suffix.
 */
export async function uniqueHandoffStem(directory, preferred, fallback) {
  const taken = async (stem) => {
    for (const name of [`${stem}.md`, `${stem}.transcript.md`]) {
      try {
        await access(join(directory, name))
        return true
      } catch {
        // Missing file: this candidate name is free.
      }
    }
    return false
  }
  if (!(await taken(preferred))) return preferred
  if (fallback !== preferred && !(await taken(fallback))) return fallback
  for (let n = 2; n < 10000; n += 1) {
    const candidate = `${preferred}-${n}`
    if (!(await taken(candidate))) return candidate
  }
  return `${fallback}-${Date.now()}`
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
function createTool(ctx, config, completed, inFlight, getPressureState) {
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
        model: {
          type: 'string',
          description: 'Optional LLM model for the fresh Session, written as provider/model (for example deepseek/deepseek-chat). Validate against this profile\'s available models. Omit to keep the profile default/current model.',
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

      const operation = performHandoff({ ctx, config, session, args, exec, getPressureState })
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

/**
 * Resolve the model the initiating Session is actually using, so a handoff
 * without an explicit model keeps working on the same route instead of
 * silently falling back to the profile default.
 */
function inheritedModelSelection(session, agent) {
  try {
    const live = typeof agent?.model?.current === 'function' ? agent.model.current() : undefined
    if (live !== null && typeof live === 'object'
      && typeof live.provider === 'string' && live.provider !== ''
      && typeof live.model === 'string' && live.model !== '') {
      return {
        provider: live.provider,
        model: live.model,
        ...(typeof live.reasoningEffort === 'string' && live.reasoningEffort !== ''
          ? { reasoningEffort: live.reasoningEffort }
          : {}),
      }
    }
  } catch {
    // Fall through to the durable request header.
  }
  try {
    const config = typeof session?.requestHeader === 'function' ? session.requestHeader()?.config : undefined
    if (config !== null && typeof config === 'object'
      && typeof config.provider === 'string' && config.provider !== ''
      && typeof config.model === 'string' && config.model !== '') {
      return { provider: config.provider, model: config.model }
    }
  } catch {
    // No durable header is available; leave the profile default in place.
  }
  return undefined
}

/** Record the requested model on a freshly created Session before its first prompt. */
async function applyFreshSessionModel(sessionController, sessionId, choice) {
  if (typeof sessionController.selectModel === 'function') {
    await sessionController.selectModel({
      sessionId,
      provider: choice.provider,
      model: choice.model,
      ...(choice.reasoningEffort === undefined ? {} : { reasoningEffort: choice.reasoningEffort }),
    })
    return
  }
  if (typeof sessionController.resolveAgent !== 'function') {
    throw new Error('this DSH build does not expose sessionController.resolveAgent, so the next-Session model cannot be selected')
  }
  const found = await sessionController.resolveAgent(sessionId)
  if (found?.error !== undefined) {
    const reason = found.error?.message ?? found.error?.code ?? 'unknown error'
    throw new Error(`could not resolve fresh Session ${sessionId}: ${String(reason)}`)
  }
  // The real Controller returns { agent } | { error }; tolerate a direct Agent
  // from older or test doubles that predate the envelope.
  const agent = found?.agent ?? found
  const selector = agent?.model
  if (selector === undefined || typeof selector.select !== 'function') {
    throw new Error('this DSH build does not expose agent.model.select, so the next-Session model cannot be selected')
  }
  selector.select({
    provider: choice.provider,
    model: choice.model,
    ...(choice.reasoningEffort === undefined ? {} : { reasoningEffort: choice.reasoningEffort }),
  })
}

/** Perform the handoff: document, fresh Session, continuation prompt. */
async function performHandoff(options) {
  const { ctx, config, session, args, exec, getPressureState } = options
  const cwd = session.header.cwd ?? process.cwd()
  const labels = LABELS[config.language] ?? LABELS.zh
  const now = new Date()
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
  let modelChoice
  let modelInherited = false
  if (requestedModel !== '') {
    modelChoice = await resolveModelChoice(ctx, requestedModel)
  } else {
    const inherited = inheritedModelSelection(session, exec.agent)
    if (inherited !== undefined) {
      modelChoice = inherited
      modelInherited = true
    }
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

  const directory = resolveHandoffDirectory(ctx, cwd, config.handoffDir)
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
  const fallbackStem = `handoff-${stamp}-${safeSession}`
  const titleStem = config.handoffFileNaming === 'title' ? handoffTitleStem(sourceTitle) : undefined
  const stem = await uniqueHandoffStem(directory, titleStem ?? fallbackStem, fallbackStem)

  let transcriptPath
  if (config.transcript) {
    try {
      const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
      const transcript = buildTranscriptMarkdown({ session, cwd, now, config, events })
      transcriptPath = join(directory, `${stem}.transcript.md`)
      await writeFile(transcriptPath, transcript, 'utf8')
    } catch (error) {
      transcriptPath = undefined
      ctx.logger?.warn?.(`session_handoff could not write the transcript: ${String(error)}`)
    }
  }

  const subagents = await collectSubagents(ctx, session, config, exec.agent)
  const subagentStats = subagentCounters(subagents, config)

  const modelLabel = modelChoice !== undefined ? `${modelChoice.provider}/${modelChoice.model}` : undefined
  const markdown = buildHandoffMarkdown({ args: normalized, session, cwd, now, config, state, transcriptPath, preset: requestedPreset, model: modelLabel, subagents })
  const handoffPath = join(directory, `${stem}.md`)
  await writeFile(handoffPath, markdown, 'utf8')

  let created
  let presetDropped = false
  let attachNote
  const workspace = workspaceFor(ctx, cwd)
  const workspaceDirectory = workspace !== undefined ? workspaceRoot(ctx, workspace) : ''
  const sameDirectory = workspace !== undefined && workspaceDirectory === normalizePath(cwd)
  const preset = requestedPreset ?? session.header.agentPreset
  const createFreshSession = async () => {
    const request = sameDirectory ? { workspaceId: workspace.id } : { cwd }
    if (preset !== undefined && !presetDropped) request.agentPreset = preset
    const answer = await sessionController.create(request)
    if (answer === undefined || typeof answer.sessionId !== 'string' || answer.sessionId === '') {
      throw new Error('sessionController.create returned no sessionId')
    }
    if (workspace !== undefined && !sameDirectory) {
      // Older DSH builds only attach Sessions whose cwd is the workspace root.
      // DSH 0.4 accepts the Session in a subdirectory; if a host still refuses,
      // the new Session already exists with the right cwd, so keep it and report
      // the grouping mismatch instead of failing the handoff.
      try {
        await workspace.attachSession?.(answer.sessionId)
      } catch (error) {
        attachNote = `- Workspace: the new Session works in ${cwd}, while the workspace is rooted at ${workspaceDirectory}, and DSH refused to attach it to that workspace (${String(error)})`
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

  const appliedTitle = await applyFreshSessionTitle(ctx, sessionController, created.sessionId, freshTitle)

  let modelApplied = false
  if (modelChoice !== undefined) {
    try {
      await applyFreshSessionModel(sessionController, created.sessionId, modelChoice)
      modelApplied = true
    } catch (error) {
      if (modelInherited) {
        ctx.logger?.warn?.(`session_handoff: the fresh Session could not inherit ${modelChoice.provider}/${modelChoice.model}: ${String(error?.message ?? error)}`)
      } else {
        throw new Error(`The fresh Session ${created.sessionId} was created, but selecting model ${modelLabel} failed: ${String(error?.message ?? error)}. The handoff document is at ${handoffPath}.`)
      }
    }
  }

  const continuation = buildContinuationPrompt({
    handoffPath,
    title: appliedTitle ?? freshTitle,
    summary: normalized.summary,
    nextPrompt: normalized.nextPrompt,
    config,
    transcriptPath,
    subagents,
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
    ...(appliedTitle !== undefined ? [`- Session title: ${appliedTitle}`] : []),
    ...(presetDropped ? [`- Preset: ${preset} is not available in this profile, so the new Session uses the default preset`] : []),
    ...(modelApplied && modelLabel !== undefined ? [`- Model: ${modelInherited ? 'inherited ' : ''}${modelLabel}`] : []),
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
  return {
    status: 'created',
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
function registerProjection(ctx, config, getPresets, getModels) {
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
          percentDisplay: config.percentDisplay,
          showTurns: config.showTurns,
          showSteps: config.showSteps,
          showContext: config.showContext,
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
  const config = normalizeConfig(rawConfig)
  // A volatile settings change keeps this activation alive and updates the
  // config references in place. Refresh our normalized copy so the projection,
  // system prompt and tool all judge health with the new thresholds.
  if (typeof ctx.on === 'function') {
    ctx.on('loader/volatile-update', () => {
      try {
        Object.assign(config, normalizeConfig(rawConfig))
      } catch (error) {
        ctx.logger?.warn?.(`session-handoff: could not apply updated settings (${String(error)})`)
      }
    })
  }
  const completed = new Map()
  const inFlight = new Map()
  let presets = []
  let models = []
  let pressureHandle
  const projections = serviceOf(ctx, 'sessionProjections')
  try {
    // 0.2.2+/0.3 return an awaitable handle; 0.2.0/0.2.1 return a synchronous
    // disposer and must be read through the registry-level stateOf fallback.
    pressureHandle = await registerProjection(ctx, config, () => presets, () => models)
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
    // Keep the startup read so the picker has a catalog immediately, but let
    // profile config opt out of the periodic provider-catalog polling.
    if (config.modelRefreshMs > 0) {
      modelTimer = setInterval(() => { void refreshModels() }, config.modelRefreshMs)
    }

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
      text: () => policyText(config),
    }))
    install('the pressure context block', () => ctx.systemPrompt.context({
      name: 'session-handoff-pressure',
      order: 4500,
      text: (context) => {
        const agent = context?.agent ?? context?.scope
        if (agent?.session === undefined) return ''
        const state = getPressureState(agent.session)
        if (state === undefined) return ''
        return pressureText(state, assess(state, config), config)
      },
    }))
    install('the session_handoff tool', () => ctx.tools.register(createTool(ctx, config, completed, inFlight, getPressureState)))
    install('the /handoff command', () => {
      const commands = serviceOf(ctx, 'commands')
      if (commands === undefined || typeof commands.register !== 'function') {
        throw new Error('the DSH commands service is not available')
      }
      return commands.register({
        name: 'handoff',
        description: config.language === 'en'
          ? 'Hand off this Session into a fresh Session now; optional provider/model and continuation instruction'
          : '立即把当前会话交接给新会话；可带新会话模型 provider/model 和续接指令',
        input: {
          hint: config.language === 'en' ? '[provider/model] [instruction]' : '[provider/model] [续接指令]',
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
            const running = inFlight.get(session.id)
            if (running !== undefined) {
              const result = await running
              return { kind: 'success', text: result.message }
            }
            const state = getPressureState(session)
            const title = currentSessionTitle(ctx, session)
            const summaryParts = [
              'User requested an immediate handoff with the /handoff command.',
              title ? `Current Session title: ${title}.` : undefined,
              state === undefined
                ? undefined
                : `State at request: turn ${state.turn}, step ${state.step}, context ${formatTokens(state.lastInputTokens)} tokens.`,
            ].filter(Boolean)
            const nextPrompt = instruction !== ''
              ? `${instruction}\n\nContinue the work from the previous Session. Read the handoff document first; open the transcript sidecar and grep it only for details the handoff does not cover.`
              : 'Continue the work from the previous Session. Read the handoff document first; open the transcript sidecar and grep it only for details the handoff does not cover.'
            const args = {
              summary: summaryParts.join(' '),
              nextPrompt,
              ...(title ? { goal: title } : {}),
              ...(model ? { model } : {}),
            }
            const operation = performHandoff({
              ctx,
              config,
              session,
              args,
              exec: { signal, agent, concludeTurn: () => {} },
              getPressureState,
            })
            inFlight.set(session.id, operation)
            try {
              const result = await operation
              completed.set(session.id, result)
              return { kind: 'success', text: result.message }
            } finally {
              inFlight.delete(session.id)
            }
          } catch (error) {
            return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
          }
        },
      })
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

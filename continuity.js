import { createHash } from 'node:crypto'

// Bind the compact record to the actual queued text. Editing an old Markdown
// file or editing a queued message must not silently change inherited facts.
export function handoffRequestId(source, target, state, text) {
  return 'handoff-v1-' + createHash('sha256').update(JSON.stringify([source, target, state, text])).digest('hex')
}

// A queued prompt has the same source.kind as an interactive prompt. A receipt
// can identify our own input, but cannot prove who wrote any other input.
export function isContinuation(event, requestId) {
  const data = event?.data
  if (requestId && data?.source?.rpcId === requestId) return true
  if (/^handoff-v1-[a-f0-9]{64}$/.test(data?.source?.rpcId)) return true
  const text = data?.content?.[0]?.text ?? ''
  // Older handoffs have no receipt. Recognize them only to exclude evidence.
  return /^(?:你正在接手一个已经交接的会|You are taking over a session through a handoff)/i.test(text)
    || /(?:这是交接记录，不是新授权。|This is a handoff, not new authorization\.)/.test(text)
}

const strings = values => Array.isArray(values) ? values.filter(v => typeof v === 'string' && v.trim()).map(v => v.trim()) : []

// Replace session-specific handles with local row numbers. A parent is not a
// prerequisite; only the Team board records actual dependency edges.
function portableTasks(rows, team) {
  const numbers = new Map(rows.map((row, i) => [row.id, i + 1]))
  return rows.map((row, i) => {
    const task = { n: i + 1, title: team ? row.subject : row.title, status: row.status }
    if (team) {
      if (row.blockedBy?.length) task.after = row.blockedBy.map(id => numbers.get(id) ?? '?')
      if (row.status !== 'completed' && row.writeScopes?.length) task.scope = row.writeScopes
      if (row.status !== 'completed' && row.description) task.description = row.description
    } else {
      if (row.parent) task.parent = numbers.get(row.parent) ?? '?'
      if (row.note) task.note = row.note
    }
    return task
  })
}

export function buildContinuity({ session, events, incoming, args, projections }) {
  const inputs = events?.filter(e => e?.type === 'user/message' && e.surfaceOp?.op !== 'replace'
    && (e.seq ?? 0) >= (session.inheritedEventCount ?? 0) && e.data?.source?.kind === 'user') ?? []
  const receipt = incoming?.requestId && inputs.find(e => e.data.source.rpcId === incoming.requestId)
  const content = receipt?.data.content
  const prior = content?.length === 1 && content[0]?.type === 'text'
    && handoffRequestId(incoming.source, session.id, incoming.state, content[0].text) === incoming.requestId
    ? incoming.state : undefined
  const warnings = []
  if (!events) warnings.push('events')
  if (!prior && (incoming || inputs.some(e => isContinuation(e)))) warnings.push('upstream')
  // Match a whole message: a substring can turn “do not deploy” into “deploy”.
  // Keep event order even when a user returns to an earlier choice (A → B → A).
  const corrections = [...(prior?.corrections ?? [])]
  const quotes = new Set(strings(args.corrections))
  if (quotes.size) {
    const matched = new Set(corrections.map(item => item.text))
    for (const event of inputs) {
      const { source, content } = event.data
      if (typeof source.rpcId !== 'string' || !source.rpcId || !Number.isSafeInteger(event.seq)
        || isContinuation(event, incoming?.requestId) || !Array.isArray(content)
        || !content.every(b => b?.type === 'text' && typeof b.text === 'string')) continue
      const text = content.map(b => b.text).join('\n').trim()
      if (!quotes.has(text)) continue
      corrections.push({ text, ref: `${session.id}#${event.seq}` })
      matched.add(text)
    }
    if ([...quotes].some(text => !matched.has(text))) warnings.push('quote')
  }

  const values = {}
  try {
    const cut = projections?.getProjections?.(session, ['goal', 'agentTeam', 'timeline'])
    if (cut && 'error' in cut) warnings.push('projection')
    for (const key of ['goal', 'agentTeam', 'timeline']) {
      if (cut?.meta?.[key]?.error) warnings.push('projection')
      else values[key] = cut?.values?.[key]
    }
  } catch { warnings.push('projection') }
  const goal = values.goal?.goal
  const team = values.agentTeam
  const timeline = values.timeline
  const tree = timeline?.trees?.find(t => t.id === timeline.activeTreeId)
  if (team?.failure || timeline?.error) warnings.push('projection')
  const state = {
    root: prior?.root || args.goal?.trim() || goal?.objective,
    constraints: Array.isArray(args.constraints) ? strings(args.constraints) : strings(prior?.constraints),
    rejected: [...new Set([...strings(prior?.rejected), ...strings(args.rejected)])],
    corrections,
    team: prior?.team,
    timeline: prior?.timeline,
  }
  if (!team?.failure && team?.tasks?.length) state.team = { source: session.id, tasks: portableTasks(team.tasks, true) }
  if (!timeline?.error && tree?.tasks?.length) state.timeline = { source: session.id, tasks: portableTasks(tree.tasks, false) }
  if (state.team?.tasks?.some(task => task.after?.includes('?')) || state.timeline?.tasks?.some(task => task.parent === '?')) warnings.push('projection')
  return { state, goal, upstream: prior && incoming.path, warnings: [...new Set(warnings)] }
}

export function continuityText(info, args, en) {
  const { state, goal, upstream, warnings } = info
  const lines = []
  if (upstream) lines.push(`${en ? 'Upstream' : '上游文档'}: ${upstream}`)
  if (state.root && state.root !== args.goal) lines.push(`${en ? 'Original goal' : '根需求'}: ${state.root}`)
  if (goal?.objective) lines.push(`${en ? 'Source goal' : '原会话目标'} (${goal.phase})${[args.goal, state.root].includes(goal.objective) ? '' : `: ${goal.objective}`}`)
  for (const { ref, text } of state.corrections) {
    lines.push(`${en ? 'Correction (input, not authorization)' : '修正（输入引文，非授权）'} ${ref}: ${JSON.stringify(text)}`)
  }
  for (const text of state.constraints) {
    if (!args.decisions.includes(text)) lines.push(`${en ? 'Active constraint' : '有效约束'}: ${text}`)
  }
  for (const text of state.rejected) lines.push(`${en ? 'Rejected and why' : '已否决及原因'}: ${text}`)
  for (const key of ['team', 'timeline']) {
    const snapshot = state[key]
    if (snapshot) lines.push(`${key} (${snapshot.source}): ${JSON.stringify(snapshot.tasks)}`)
  }
  if (warnings.includes('upstream')) lines.push(en ? 'Unverified predecessor. Check the source before relying on its history.' : '上游记录未能核实，请先查证历史依据。')
  if (warnings.includes('events')) lines.push(en ? 'Session events unavailable. Verify prior instructions.' : '无法读取会话事件，请核对历史指示。')
  if (warnings.includes('quote')) lines.push(en ? 'Unmatched correction omitted. Check the original input.' : '有修正未能匹配原文，已略过，请核对原始输入。')
  if (warnings.includes('projection')) lines.push(en ? 'Task or goal snapshot incomplete. Check live state.' : '任务或目标快照不完整，请核对现场。')
  return lines.join('\n')
}

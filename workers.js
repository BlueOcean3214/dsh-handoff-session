/** Catalog diagnostics identify unreachable branches, not completed workers. */
async function listWorkers(service, rootId) {
  const rows = await service.listDescendants(rootId)
  if (!Array.isArray(rows)) throw new Error('Invalid subagent list')
  const workers = new Map()
  for (const row of rows) {
    if (row?.kind !== 'child' && row?.kind !== 'diagnostic') continue
    if (typeof row.id !== 'string' || !row.id.trim() || row.id === rootId || workers.has(row.id)) continue
    const depth = row.depth ?? 1
    const diagnostic = row.kind === 'diagnostic'
    // An external execution has no local Session: absence cannot confirm it stopped.
    const knownActivity = row.activity === 'running' || (row.activity === 'inactive' && row.mode !== 'external')
    const activity = !diagnostic && knownActivity ? row.activity : 'unknown'
    workers.set(row.id, {
      id: row.id, depth, diagnostic, activity,
      parentId: typeof row.parentId === 'string' && row.parentId ? row.parentId : depth === 1 ? rootId : undefined,
      mode: typeof row.mode === 'string' ? row.mode : 'unknown',
      label: typeof row.label === 'string' ? row.label.trim() || undefined : undefined,
      path: typeof row.path === 'string' ? row.path : undefined,
      unfinished: true, interruptRequested: false, interruptConfirmed: false,
    })
  }
  return workers
}

function excerpt(text, max) {
  const line = (text || '').replace(/\s+/g, ' ').trim()
  return line.length <= max ? line : `${line.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`
}

/** Keep direct-child detail limits separate from the complete pre-interrupt index. */
export async function collectSubagents({ service, query, logger, session, config, agent, summarizeSubagentEvents, beforeInterrupt }) {
  const report = {
    available: false, total: 0, running: 0, omitted: 0, items: [], index: [],
    interruptRequested: 0, interruptConfirmed: 0, interruptFailed: 0,
  }
  if (config.subagents === 'off' || typeof service?.listDescendants !== 'function') return report
  let workers
  try {
    workers = await listWorkers(service, session.id)
    report.available = true
  } catch (error) {
    report.error = String(error)
    logger?.warn?.(`session_handoff could not list subagents: ${error}`)
    return report
  }
  const initial = [...workers.values()]
  const children = initial.filter(item => !item.diagnostic)
  const running = children.filter(item => item.activity === 'running')
  let direct = children.filter(item => item.depth === 1)
  if (!direct.length) direct = children
  report.total = direct.length
  report.running = running.length
  report.omitted = Math.max(0, direct.length - config.subagentMaxItems)
  if (report.omitted) direct.sort((a, b) => Number(b.activity === 'running') - Number(a.activity === 'running'))
  report.items = direct.slice(0, config.subagentMaxItems)
  const detailed = new Set(report.items)

  // Share an iterator so concurrent log reads cannot reorder the catalog or retain every log.
  async function snapshot(items) {
    const queue = items.values()
    await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
      for (const item of queue) {
        const full = detailed.has(item)
        if (full) Object.assign(item, { task: '', progress: '', tools: [], turns: 0, steps: 0, lastTime: 0 })
        let summary
        if (!item.diagnostic && item.mode !== 'external' && typeof query?.readSession === 'function') {
          try {
            const log = await query.readSession(item.id)
            if (log) summary = summarizeSubagentEvents(log, config.subagentChars, item.parentId)
          } catch (error) {
            logger?.warn?.(`session_handoff could not read subagent ${item.id}: ${error}`)
          }
        }
        if (full) Object.assign(item, summary)
        item.shortTask = excerpt(summary?.task, 96)
        item.unfinished = item.activity !== 'inactive' || summary?.lastTurnReason !== 'completed' || !summary.progress?.trim()
      }
    }))
  }

  await snapshot(initial)
  report.index = initial.filter(item => item.unfinished)
  if (config.subagents === 'interrupt' && running.length) {
    const interrupt = typeof service.interrupt === 'function' ? service.interrupt.bind(service) : undefined
    if (interrupt) await beforeInterrupt?.(report)
    const authority = agent === undefined ? { kind: 'user' } : { kind: 'ancestor', agent }
    for (const item of running) {
      try {
        if (!interrupt) throw new Error('Interrupt unavailable')
        const receipt = await interrupt(item.id, authority)
        if (receipt === false || receipt?.accepted === false) throw new Error('Interrupt rejected')
        item.interruptRequested = true
        report.interruptRequested++
      } catch (error) {
        item.interruptError = String(error)
        report.interruptFailed++
        logger?.warn?.(`session_handoff could not interrupt subagent ${item.id}: ${error}`)
      }
    }
  }

  // Interrupt is fire-and-return. One observation, not a wait for the old tree to settle.
  let latest
  try {
    latest = await listWorkers(service, session.id)
  } catch (error) {
    latest = new Map()
    logger?.warn?.(`session_handoff could not recheck subagents: ${error}`)
  }
  for (const item of initial) {
    const current = latest.get(item.id)
    item.latestActivity = current?.activity ?? 'unknown'
    if (item.latestActivity !== item.activity) item.unfinished = true
    if (item.interruptRequested && item.latestActivity === 'inactive' && item.mode !== 'external') {
      item.interruptConfirmed = true
      report.interruptConfirmed++
    }
    latest.delete(item.id)
  }
  // Never interrupt a worker first seen after the checkpoint was written.
  const added = [...latest.values()]
  await snapshot(added)
  for (const item of added) item.added = true
  report.index = [...initial, ...added].filter(item => item.unfinished)
  return report
}

/** Render a self-contained checkpoint even if no detailed takeover prompts are enabled. */
export function subagentIndexText(report, config) {
  if (config.subagents === 'off' || !report?.index?.length) return ''
  const en = config.language === 'en'
  const states = en
    ? { running: 'running', inactive: 'inactive', unknown: 'activity unknown' }
    : { running: '运行中', inactive: '未运行', unknown: '运行状态未知' }
  const lines = [en
    ? 'Work not confirmed complete (ID ← parent; old IDs are references only). Activity can change; verify before reassigning:'
    : '未确认完成的任务（ID ← 父会话；旧 ID 仅供追溯）。活动可能变化，派工前先核实：']
  for (const item of report.index) {
    const status = [states[item.activity]]
    if (item.diagnostic) status.push(en ? 'branch incomplete' : '分支信息不全')
    if (item.added) status.push(en ? 'first seen after snapshot' : '快照后首次发现')
    if (item.interruptError !== undefined) status.push(en ? 'interrupt request failed' : '打断请求失败')
    if (item.interruptRequested) status.push(en ? 'interrupt requested' : '已请求打断')
    if (item.interruptConfirmed) status.push(en ? 'confirmed inactive at recheck' : '复查时确认停止')
    else if (item.latestActivity && (item.interruptRequested || item.latestActivity !== item.activity)) {
      status.push(`${en ? 'recheck: ' : '复查：'}${states[item.latestActivity]}`)
    }
    const label = excerpt(item.label || item.path, 40)
    const summary = item.shortTask || label || (en ? 'task unknown' : '任务未知')
    const task = label && label !== summary ? `${label} — ${summary}` : summary
    lines.push(`- ${item.id} ← ${item.parentId || '?'}: ${task} [${status.join(en ? '; ' : '；')}]`)
  }
  return lines.join('\n')
}

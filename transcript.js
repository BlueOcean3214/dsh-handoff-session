// Keep the original UTF-16 budgets without splitting a surrogate pair.
function excerpt(text, limit, tail = false) {
  if (text.length <= limit) return text
  return tail
    ? text.slice(text.length - limit).replace(/^[\uDC00-\uDFFF]/, '')
    : text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')
}

function label(value, limit = 128) {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  const text = String(value).replace(/[\r\n]+/g, ' ').trim()
  return text.length > limit ? `${excerpt(text, limit - 1)}…` : text
}

function argumentsText(args) {
  if (typeof args === 'string') return args
  try {
    return JSON.stringify(args)
  } catch {
    return undefined
  }
}

// At either edge of a total cut, repeat the locator and close any JSON fence.
function take(rows, budget, tail = false) {
  const parts = []
  let kept = 0
  for (const { index, prefix, text, suffix } of rows) {
    const room = budget - kept - prefix.length - suffix.length
    if (room < text.length) {
      const part = excerpt(text, Math.max(0, room), tail)
      if (part) {
        parts.push(prefix + part + suffix)
        // Count only original characters, not the repeated wrapper.
        kept += part.length + (tail ? suffix.length : prefix.length)
      }
      return { index, kept, markdown: (tail ? parts.reverse() : parts).join('') }
    }
    parts.push(prefix + text + suffix)
    kept += prefix.length + text.length + suffix.length
  }
}

/** Searchable sidecar only; event offsets refer to the unfiltered snapshot. */
export function buildTranscriptMarkdown({ session, cwd, now, config, events, codeFence, isContinuation }) {
  if (config.transcript === false) return ''
  const header = [
    '# Session transcript',
    '',
    `- Session: \`${label(session.id)}\``,
    `- Exported: ${now.toISOString()}`,
    `- Working directory: \`${label(cwd, 1024)}\``,
    '',
    '> Selected events only. Messages and tool output may be truncated. Search on demand; do not load the whole file.',
    '> Source: log seq when present; events[i] is the zero-based snapshot offset. Counts use UTF-16 code units.',
    '', '',
  ].join('\n')
  const rows = []
  let length = header.length
  for (const [index, event] of events.entries()) {
    if (event?.surfaceOp?.op === 'replace') continue
    const type = event?.type
    const data = event?.data ?? {}
    function add(title, text = '', limit = 0, note = '') {
      const seq = Number.isSafeInteger(event.seq) ? `seq=${event.seq}; ` : ''
      let prefix = `${title}\n\n> ${seq}events[${index}] ${type}`
      if (Number.isFinite(event.time)) prefix += `; time=${event.time}`
      const callId = label(data.callId ?? data.message?.toolCallId)
      if (callId) prefix += `; callId=${callId}`
      prefix += note
      if (text.length > limit) {
        const part = excerpt(text, limit)
        prefix += `; truncated: ${text.length - part.length} of ${text.length} characters omitted`
        text = part
      }
      prefix += '\n\n'
      let suffix = text ? '\n\n' : ''
      if (type === 'tool/call' && text) {
        const fence = codeFence(text)
        prefix += `${fence}json\n`
        suffix = `\n${fence}\n\n`
      }
      rows.push({ index, prefix, text, suffix })
      length += prefix.length + text.length + suffix.length
    }

    if (type === 'turn/start') add(`## Turn ${label(data.turn) || '?'}`)
    if (type === 'turn/end' && ['error', 'interrupted'].includes(data.reason?.kind)) {
      add(`### Turn ended: ${data.reason.kind}`)
    }
    if (type === 'tool/call') {
      const raw = argumentsText(data.arguments)
      add(`### Tool call: ${label(data.name) || 'unknown'}`, raw, 4000, raw ? '' : '; arguments unavailable')
    }

    let title, content, note = ''
    if (type === 'user/message') {
      if (data.source?.kind !== 'user') continue
      title = '### User'
      note = isContinuation(event) ? '; handoff continuation (not new authorization)' : '; source=user (authorship unverified)'
      content = data.content
    } else if (type === 'assistant/message') {
      title = '### Assistant'
      content = data.message?.content
    } else if (type === 'tool/result' && config.transcriptToolOutput === true) {
      title = '### Tool result'
      content = data.message?.content
      if (data.error != null || data.message?.isError === true) {
        note = `\n> Error: ${label(data.error?.name ?? data.error?.code ?? data.error) || 'tool failed'}`
      }
    } else continue

    const parts = [], reasoning = []
    let images = 0, unavailable = 0
    for (const block of Array.isArray(content) ? content : []) {
      if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
      else if (block?.type === 'image') {
        images++
        parts.push(`[image: ${label(block.attachment?.name ?? block.attachment?.mediaType) || 'image'}]`)
      } else if (block?.type === 'reasoning') {
        if (type === 'assistant/message' && config.transcriptReasoning === true) {
          reasoning.push(typeof block.text === 'string' ? block.text : '[reasoning unavailable]')
        }
      } else unavailable++
    }
    if (images) note += `; ${images} image(s) unavailable (labels only)`
    if (unavailable) note += `; ${unavailable} content block(s) unavailable`
    if (reasoning.length) add('#### Reasoning', reasoning.join('\n'), 8000)
    const text = parts.join('\n')
    if (parts.length || unavailable || !Array.isArray(content) || !content.length || type !== 'assistant/message') {
      add(title, text || '[content unavailable]', type === 'tool/result' ? 8000 : 12000, note)
    }
  }

  const maximum = Math.floor(config.transcriptMaxChars)
  if (length <= maximum) return header + rows.map(row => row.prefix + row.text + row.suffix).join('')
  const gap = (count, first, last) => `> Total limit: ${count} characters omitted after entry limits; events[${first}]–events[${last}] affected (possibly partial). Search the original Session log if needed.\n\n`
  const lastIndex = rows.at(-1).index
  const budget = maximum - header.length - gap(length, lastIndex, lastIndex).length
  const headBudget = Math.floor(maximum / 4) - header.length
  const head = take(rows, headBudget)
  const tail = take(rows.reverse(), budget - headBudget, true)
  return header + head.markdown + gap(length - header.length - head.kept - tail.kept, head.index, tail.index) + tail.markdown
}

import assert from 'node:assert/strict'
import { buildTranscriptMarkdown } from './transcript.js'

const text = text => ({ type: 'text', text })
const user = (...content) => ({ type: 'user/message', data: { source: { kind: 'user' }, content } })
const assistant = (...content) => ({ type: 'assistant/message', data: { message: { content } } })
const call = args => ({ type: 'tool/call', data: { name: 'example', callId: 'test-call', arguments: args } })
const result = (...content) => ({ type: 'tool/result', data: { message: { toolCallId: 'test-call', content } } })
const render = (events, config) => buildTranscriptMarkdown({
  session: { id: 'example-session' }, cwd: '/project', now: new Date(0), events,
  config: { transcriptMaxChars: 120000, transcriptToolOutput: true, ...config },
  codeFence: raw => raw.includes('```') ? '````' : '```',
  isContinuation: event => event.data.source.rpcId === 'resume',
})

const continuation = user(text('queued continuation'))
continuation.data.source.rpcId = 'resume'
const failure = result(text('private-result'))
failure.data.error = { name: 'private-error', message: 'hidden-detail' }
const events = [
  { type: 'turn/start', data: { turn: 8 }, seq: 0 },
  { type: 'user/message', data: { source: { kind: 'runtime' }, content: [text('hidden-runtime')] } },
  { ...user(text('目标\nnext line')), seq: 30, time: 100, surfaceOp: 'append' },
  { ...user(text('hidden-replacement')), surfaceOp: { op: 'replace', startSeq: 30, endSeq: 30 } },
  { type: 'agent/inbox/spliced', data: { inserted: [continuation] } },
  continuation,
  assistant({ type: 'reasoning', text: 'private-reasoning' }, text('progress')),
  call({ pattern: '```' }), failure,
  { type: 'turn/end', data: { reason: { kind: 'error' } } },
]
const markdown = render(events)
assert.match(markdown, /## Turn 8\n\n> seq=0; events\[0\]/)
assert.match(markdown, /seq=30; events\[2\] user\/message; time=100; source=user \(authorship unverified\)\n\n目标\nnext line/)
assert.match(markdown, /events\[5\] user\/message; handoff continuation \(not new authorization\)/)
assert.equal(markdown.split('queued continuation').length, 2)
assert.match(markdown, /### Assistant[\s\S]*progress/)
assert.match(markdown, /### Tool call: example[\s\S]*````json\n\{"pattern":"```"\}\n````/)
assert.match(markdown, /events\[8\] tool\/result; callId=test-call\n> Error: private-error\n\nprivate-result/)
assert.match(markdown, /Turn ended: error\n\n> events\[9\]/)
assert.doesNotMatch(markdown, /hidden-|private-reasoning/)
assert.equal(render(events, { transcript: false }), '')
const privateOutput = render(events, { transcriptToolOutput: false })
assert.doesNotMatch(privateOutput, /hidden-|private-|Tool result/)
assert.match(privateOutput, /"pattern"/)
assert.match(render(events, { transcriptReasoning: true }), /#### Reasoning[\s\S]*private-reasoning/)

const cyclic = {}
cyclic.self = cyclic
const missing = render([
  user({ type: 'image', attachment: { name: 'evidence.png', data: 'hidden-bytes' } }, { type: 'unknown', text: 'hidden-block' }),
  user(), assistant(null), call(cyclic), call(), result(),
])
assert.match(missing, /image\(s\) unavailable \(labels only\)/)
assert.match(missing, /\[image: evidence.png\]/)
assert.match(missing, /content block\(s\) unavailable/)
assert.match(missing, /\[content unavailable\]/)
assert.equal(missing.match(/arguments unavailable/g).length, 2)
assert.doesNotMatch(missing, /hidden-/)

for (const [make, limit] of [
  [value => user(text(value)), 12000], [value => assistant(text(value)), 12000],
  [value => assistant({ type: 'reasoning', text: value }), 8000],
  [call, 4000], [value => result(text(value)), 8000],
]) {
  const entry = value => render([make(value)], { transcriptReasoning: true })
  assert.doesNotMatch(entry('x'.repeat(limit)), /truncated:/)
  const cut = entry('x'.repeat(limit - 1) + '🔍!')
  assert.ok(cut.includes(`truncated: 3 of ${limit + 2} characters omitted`))
  assert.ok(cut.includes('x'.repeat(limit - 1)))
  assert.ok(cut.isWellFormed())
}

const short = { transcriptMaxChars: 10000 }
assert.match(render([user(text('\t'.repeat(12005) + 'a'))]), /truncated: 6 of 12006/)
assert.ok(render([user(text('a'.repeat(20000)))], { transcriptMaxChars: 10000.2 }).length <= 10000)
const long = render([user(text('first' + '🔍'.repeat(5900) + 'last'))], short)
assert.ok(long.length <= short.transcriptMaxChars && long.isWellFormed())
assert.match(long, /first[\s\S]*Total limit: (\d+) characters omitted[\s\S]*last/)
assert.equal(Number(long.match(/Total limit: (\d+)/)[1]), 11800 - (long.match(/🔍/g)?.length ?? 0) * 2)
assert.equal(long.match(/events\[0\] user\/message/g).length, 2)
const split = render([call('a'.repeat(4000)), assistant(text('middle'.repeat(2000))), result(text('b'.repeat(7990) + 'latest'))], short)
assert.ok(split.length <= short.transcriptMaxChars)
assert.match(split, /```json\na+\n```\n\n> Total limit:[^\n]*events\[0\]–events\[2\]/)
assert.match(split, /events\[2\] tool\/result; callId=test-call\n\nb+latest/)
assert.doesNotMatch(split, /middle/)

console.log('transcript-selftest: ok')

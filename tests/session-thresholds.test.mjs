import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { createSessionThresholds, isThresholdMutation, THRESHOLD_COMMAND, THRESHOLD_FIELDS,
  validateThresholdSnapshot } from '../session-thresholds.js'

const defaults = Object.freeze({ turnsWatch: 10, turnsSoft: 20, turnsUrgent: 30,
  stepsWatch: 250, stepsSoft: 500, stepsUrgent: 900,
  contextWatch: 0.4, contextSoft: 0.6, contextUrgent: 0.85, turnsEnabled: true,
  contextTokensWatch: 48000, contextTokensSoft: 100000, contextTokensUrgent: 160000, coldCacheBoost: 0.5 })
const legacy9 = Object.fromEntries(Object.entries(defaults).slice(0, 9))
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const session = id => ({ id, header: { id, cwd: 'D:/test-workspace' } })

// This fake implements the domain's actual validation and durability boundary:
// parse at open/put, read only acknowledged records, preserve raw disk across opens.
function backend() {
  const disks = new Map()
  const openNames = new Set()
  let failWrite = false
  let beforeWrite
  const specs = []
  return {
    disks, specs,
    failNextWrite() { failWrite = true },
    pauseNextWrite(callback) { beforeWrite = callback },
    async open(spec) {
      assert.ok(!openNames.has(spec.name), 'only one active domain handle')
      openNames.add(spec.name)
      specs.push(spec)
      const disk = disks.get(spec.name) ?? new Map()
      disks.set(spec.name, disk)
      const parse = spec.tables.overrides.valueSchema.parse
      const records = new Map([...disk].map(([key, value]) => [key, parse(structuredClone(value))]))
      let closed = false
      return {
        table(name) {
          assert.equal(name, 'overrides')
          return {
            get(key) { assert.equal(closed, false); return records.get(key) },
            async put(key, record) {
              assert.equal(closed, false)
              const value = parse(structuredClone(record))
              if (beforeWrite) {
                const callback = beforeWrite
                beforeWrite = undefined
                await callback()
              }
              if (failWrite) { failWrite = false; throw new Error('disk write failed') }
              disk.set(key, structuredClone(value))
              records.set(key, value)
            },
          }
        },
        async close() { closed = true; openNames.delete(spec.name) },
      }
    },
  }
}

async function fixture(ns = 'handoff-test', store = backend()) {
  const live = { values: { ...defaults }, revision: 1 }
  const warnings = []
  const ctx = {
    fiber: { entry: { options: { id: ns } } },
    logger: { warn: value => warnings.push(value) },
    storageDomain: store,
    settings: { describe: () => [{ ns, revision: live.revision }] },
  }
  const api = await createSessionThresholds(ctx, () => live.values)
  return { api, live, store, ctx, warnings }
}

test('fourteen-field snapshot validation preserves exact values and defaults only legacy shapes', () => {
  assert.equal(THRESHOLD_COMMAND, 'session-handoff-thresholds')
  assert.equal(THRESHOLD_FIELDS.length, 14)
  assert.deepEqual(validateThresholdSnapshot(defaults), defaults)
  assert.deepEqual(validateThresholdSnapshot(legacy9), defaults)
  assert.deepEqual(validateThresholdSnapshot({ ...legacy9, turnsEnabled: false }), { ...defaults, turnsEnabled: false })
  const zero = Object.fromEntries(THRESHOLD_FIELDS.map(key => [key, key === 'turnsEnabled' ? false : 0]))
  assert.deepEqual(validateThresholdSnapshot(zero), zero)
  assert.equal(validateThresholdSnapshot({ ...defaults, coldCacheBoost: 4 }).coldCacheBoost, 4)
})

test('negative zero is canonicalized for every numeric field in full and legacy snapshots', () => {
  const zeroSnapshot = Object.fromEntries(THRESHOLD_FIELDS.map(key => [key, key === 'turnsEnabled' ? true : 0]))
  const zeroLegacySnapshot = Object.fromEntries(Object.keys(legacy9).map(key => [key, 0]))
  for (const key of THRESHOLD_FIELDS.filter(key => key !== 'turnsEnabled')) {
    const full = { ...zeroSnapshot, [key]: -0 }
    const normalizedFull = validateThresholdSnapshot(full)
    assert.equal(Object.is(normalizedFull[key], -0), false, `full snapshot ${key} is canonical +0`)
    assert.equal(normalizedFull[key], 0)

    if (Object.hasOwn(legacy9, key)) {
      const normalizedLegacy = validateThresholdSnapshot({ ...zeroLegacySnapshot, [key]: -0 })
      assert.equal(Object.is(normalizedLegacy[key], -0), false, `legacy snapshot ${key} is canonical +0`)
      assert.equal(normalizedLegacy[key], 0)
    }
  }
})

test('rejects coercion, unsafe integers, ranges, extra fields, unordered tiers and half-new values', () => {
  for (const value of [null, [], {}, { ...defaults, extra: 1 }, { ...legacy9, coldCacheBoost: 1 },
    { ...legacy9, contextTokensWatch: 1 }, { ...defaults, turnsEnabled: 'false' },
    { ...defaults, turnsWatch: '10' }, { ...defaults, stepsWatch: 0.5 },
    { ...defaults, contextTokensWatch: 0.5 }, { ...defaults, turnsWatch: Number.MAX_SAFE_INTEGER + 1 },
    { ...defaults, contextUrgent: Infinity }, { ...defaults, contextWatch: -0.1 },
    { ...defaults, contextUrgent: 1.1 }, { ...defaults, coldCacheBoost: -0.1 },
    { ...defaults, coldCacheBoost: NaN }, { ...defaults, coldCacheBoost: 4.1 }]) {
    assert.throws(() => validateThresholdSnapshot(value))
  }
  for (const key of THRESHOLD_FIELDS) {
    const partial = { ...defaults }
    delete partial[key]
    assert.throws(() => validateThresholdSnapshot(partial), `${key} is required in the new shape`)
  }
  for (const metric of ['turns', 'steps', 'context', 'contextTokens']) {
    assert.throws(() => validateThresholdSnapshot({ ...defaults, [metric + 'Watch']: defaults[metric + 'Urgent'] + 0.01 }))
  }
})

test('inherits live globals until a durable full Session snapshot is set', async () => {
  const { api, live, store } = await fixture()
  try {
    const a = session('a'), b = session('b')
    const original = api.describe(a)
    assert.equal(original.version, 1)
    assert.equal(original.source, 'global')
    assert.equal(original.override, null)
    const custom = { ...defaults, contextTokensSoft: 120000, coldCacheBoost: 1.5, turnsEnabled: false }
    const saved = await api.execute({ session: a }, { action: 'set', expectedRevision: original.revision, values: custom })
    assert.equal(saved.ok, true)
    assert.equal(saved.source, 'session')
    assert.deepEqual(saved.effective, custom)
    assert.deepEqual(saved.override, custom)
    live.values = { ...defaults, turnsSoft: 25, contextTokensSoft: 140000, coldCacheBoost: 3 }
    live.revision++
    assert.deepEqual(api.thresholds(a), custom, 'Session snapshot freezes all fourteen fields')
    assert.deepEqual(api.thresholds(b), live.values)
    assert.equal(api.describe(a).revision, saved.revision, 'global edit does not invalidate a Session draft')
    assert.notEqual(api.describe(b).revision, original.revision, 'inherited drafts include live global state')
    assert.equal(store.specs[0].name, `handoff_thresholds_${digest('handoff-test').slice(0, 12)}`)
    assert.equal(store.specs[0].version, 1)
    assert.equal(store.specs[0].layout, 'per-record')
    assert.ok(store.disks.get(store.specs[0].name).has(digest(['handoff-test', 'a'])))
  } finally { await api.close() }
})

test('old nine/ten-field records reopen under their original keys and fixed migration defaults', async () => {
  for (const values of [legacy9, { ...legacy9, turnsEnabled: false }]) {
    const store = backend(), ns = 'legacy-profile', a = session('legacy-a')
    const name = `handoff_thresholds_${digest(ns).slice(0, 12)}`
    const key = digest([ns, a.id])
    store.disks.set(name, new Map([[key, { version: 1, ns, sessionId: a.id, revision: 'old-revision', values }]]))
    const { api, live } = await fixture(ns, store)
    const original = api.describe(a)
    assert.equal(original.available, true)
    assert.equal(original.source, 'session')
    assert.deepEqual(original.effective, { ...defaults, turnsEnabled: values.turnsEnabled ?? true })
    live.values = { ...defaults, contextTokensWatch: 5, contextTokensSoft: 6, contextTokensUrgent: 7, coldCacheBoost: 4 }
    live.revision++
    assert.deepEqual(api.describe(a).effective, original.effective, 'migration must not borrow edited global values')
    assert.equal(api.describe(a).revision, original.revision)
    await api.close()
    const restarted = await createSessionThresholds({
      fiber: { entry: { options: { id: ns } } }, storageDomain: store,
    }, () => live.values)
    try {
      assert.deepEqual(restarted.describe(a).effective, original.effective)
      assert.equal(restarted.describe(a).revision, original.revision)
      const diskValues = store.disks.get(name).get(key).values
      assert.equal(Object.keys(diskValues).length, Object.keys(values).length, 'read migration does not rewrite disk')
    } finally { await restarted.close() }
  }
})

test('legacy command input becomes a full durable snapshot and partial new input is rejected', async () => {
  const { api, live, store } = await fixture()
  try {
    const a = session('a')
    live.values = { ...defaults, contextTokensSoft: 140000, coldCacheBoost: 4 }
    const result = await api.execute({ session: a }, { action: 'set', expectedRevision: api.describe(a).revision, values: legacy9 })
    assert.equal(result.ok, true)
    assert.deepEqual(result.effective, defaults)
    assert.equal(Object.keys([...store.disks.values()][0].values().next().value.values).length, 14)
    const invalid = await api.execute({ session: a }, { action: 'set', expectedRevision: result.revision,
      values: { ...legacy9, turnsEnabled: false, coldCacheBoost: 2 } })
    assert.equal(invalid.code, 'invalid-input')
    assert.equal(api.describe(a).revision, result.revision)
  } finally { await api.close() }
})

test('CAS rejects stale global drafts and concurrent writes, then a tombstone prevents ABA after reopen', async () => {
  const { api, live, store, ctx } = await fixture()
  const a = session('a')
  const inherited = api.describe(a).revision
  live.values = { ...defaults, turnsSoft: 25 }
  live.revision++
  assert.equal((await api.execute({ session: a }, { action: 'set', expectedRevision: inherited, values: defaults })).code, 'conflict')
  const revision = api.describe(a).revision
  const concurrent = await Promise.all([1, 2].map(coldCacheBoost => api.execute({ session: a }, {
    action: 'set', expectedRevision: revision, values: { ...defaults, coldCacheBoost },
  })))
  assert.equal(concurrent.filter(row => row.ok).length, 1)
  assert.equal(concurrent.filter(row => row.code === 'conflict').length, 1)
  const snapshot = api.describe(a)
  const cleared = await api.execute({ session: a }, { action: 'clear', expectedRevision: snapshot.revision })
  assert.equal(cleared.ok, true)
  assert.equal(cleared.source, 'global')
  assert.deepEqual(cleared.effective, live.values)
  assert.notEqual(cleared.revision, revision, 'set/clear does not return to the absent revision')
  assert.equal([...store.disks.values()][0].values().next().value.values, null)
  await api.close()
  const reopened = await createSessionThresholds(ctx, () => live.values)
  try {
    assert.equal(reopened.describe(a).revision, cleared.revision)
    assert.equal((await reopened.execute({ session: a }, { action: 'set', expectedRevision: revision, values: defaults })).code, 'conflict')
    assert.equal((await reopened.execute({ session: a }, { action: 'clear', expectedRevision: snapshot.revision })).code, 'conflict')
  } finally { await reopened.close() }
})

test('durable publication waits for acknowledgment and a failed write leaves descriptor unchanged', async () => {
  const { api, store } = await fixture()
  try {
    const a = session('a'), before = api.describe(a)
    let acknowledge
    let entered
    const enteredWrite = new Promise(resolve => { entered = resolve })
    store.pauseNextWrite(() => { entered(); return new Promise(resolve => { acknowledge = resolve }) })
    const pending = api.execute({ session: a }, { action: 'set', expectedRevision: before.revision, values: defaults })
    await enteredWrite
    assert.equal(api.describe(a).revision, before.revision)
    acknowledge()
    const saved = await pending
    assert.equal(saved.ok, true)
    store.failNextWrite()
    const failed = await api.execute({ session: a }, { action: 'clear', expectedRevision: saved.revision })
    assert.equal(failed.code, 'persistence-failed')
    assert.match(failed.message, /disk write failed/)
    assert.equal(api.describe(a).revision, saved.revision)
    assert.deepEqual(api.describe(a).effective, saved.effective)
    assert.equal((await api.execute({ session: a }, { action: 'clear', expectedRevision: saved.revision })).ok, true,
      'write queue recovers after a persistence failure')
  } finally { await api.close() }
})

test('Session and settings namespaces are isolated and mutation never accepts a caller-selected target', async () => {
  const store = backend(), first = await fixture('first', store), second = await fixture('second', store)
  try {
    const a = session('a'), b = session('b')
    const saved = await first.api.execute({ session: a }, { action: 'set',
      expectedRevision: first.api.describe(a).revision, values: { ...defaults, turnsEnabled: false } })
    assert.equal(saved.ok, true)
    assert.equal(first.api.describe(b).source, 'global')
    assert.equal(second.api.describe(a).source, 'global')
    assert.equal((await first.api.execute({ session: a }, { action: 'describe', sessionId: 'b' })).code, 'invalid-input')
    assert.equal((await first.api.execute({}, { action: 'describe' })).code, 'invalid-session')
    assert.equal(first.api.describe({ id: 'a', header: { id: 'b' } }).code, 'invalid-session')
    for (const input of [{ action: 'unknown' }, { action: 'set', values: defaults },
      { action: 'clear', expectedRevision: saved.revision, values: defaults }]) {
      assert.equal((await first.api.execute({ session: a }, input)).code, 'invalid-input')
    }
  } finally { await first.api.close(); await second.api.close() }
})

test('missing storage/identity and closed storage fail with usable full global fallback', async () => {
  const warnings = []
  const missing = await createSessionThresholds({ logger: { warn: value => warnings.push(value) } }, () => defaults)
  assert.equal(missing.describe(session('a')).available, false)
  assert.deepEqual(missing.describe(session('a')).effective, defaults)
  assert.equal((await missing.execute({ session: session('a') }, { action: 'describe' })).ok, false)
  assert.ok(warnings.length)
  await missing.close()
  const { api } = await fixture()
  await api.close()
  assert.equal(api.describe(session('a')).available, false)
  assert.deepEqual(api.describe(session('a')).effective, defaults)
})

test('only successful set/clear command markers trigger threshold projection publication', () => {
  const data = action => ({ kind: 'success', text: JSON.stringify({ ok: true, marker: 'dsh-handoff-session/thresholds', action }) })
  assert.equal(isThresholdMutation(data('set')), true)
  assert.equal(isThresholdMutation(data('clear')), true)
  assert.equal(isThresholdMutation(data('describe')), false)
  assert.equal(isThresholdMutation({ ...data('set'), kind: 'error' }), false)
  assert.equal(isThresholdMutation({ kind: 'success', text: 'not JSON' }), false)
  assert.equal(isThresholdMutation({ kind: 'success', text: JSON.stringify({ ok: false, marker: 'dsh-handoff-session/thresholds', action: 'set' }) }), false)
  assert.equal(isThresholdMutation({ kind: 'success', text: JSON.stringify({ ok: true, marker: 'other', action: 'set' }) }), false)
})

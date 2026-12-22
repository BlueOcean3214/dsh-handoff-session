/** Durable, plugin-owned Session threshold snapshots. No Session log is a settings store. */
import { createHash, randomUUID } from 'node:crypto'

export const THRESHOLD_COMMAND = 'session-handoff-thresholds'
const LEGACY_NUMERIC_FIELDS = Object.freeze(['turns', 'steps', 'context'].flatMap(metric =>
  ['Watch', 'Soft', 'Urgent'].map(tier => metric + tier)))
const TOKEN_FIELDS = Object.freeze(['contextTokensWatch', 'contextTokensSoft', 'contextTokensUrgent'])
export const THRESHOLD_FIELDS = Object.freeze([...LEGACY_NUMERIC_FIELDS, 'turnsEnabled', ...TOKEN_FIELDS, 'coldCacheBoost'])
// Old records are frozen snapshots, not partial overrides. Always fill added
// fields from fixed migration defaults rather than the current global config.
const LEGACY_DEFAULTS = Object.freeze({ turnsEnabled: true,
  contextTokensWatch: 48000, contextTokensSoft: 100000, contextTokensUrgent: 160000, coldCacheBoost: 0.5 })
const MARKER = 'dsh-handoff-session/thresholds'
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function optionalService(ctx, name) {
  try {
    if (typeof ctx?.get === 'function') return ctx.get(name)
    return ctx?.[name]
  } catch { return undefined }
}

/** Accept full fourteen-field snapshots or exact legacy nine/ten-field shapes. */
export function validateThresholdSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('values must contain all fourteen thresholds or an exact legacy nine/ten-field snapshot')
  }
  const keys = Object.keys(value)
  const legacy = keys.length === 9 || keys.length === 10
  const allowed = legacy ? [...LEGACY_NUMERIC_FIELDS, 'turnsEnabled'] : THRESHOLD_FIELDS
  if (keys.some(key => !allowed.includes(key))
    || legacy && !LEGACY_NUMERIC_FIELDS.every(key => Object.hasOwn(value, key))
    || !legacy && (keys.length !== THRESHOLD_FIELDS.length || !THRESHOLD_FIELDS.every(key => Object.hasOwn(value, key)))) {
    throw new Error('values must contain all fourteen thresholds or an exact legacy nine/ten-field snapshot')
  }
  const result = {}
  for (const key of [...LEGACY_NUMERIC_FIELDS, ...TOKEN_FIELDS]) {
    const number = legacy && TOKEN_FIELDS.includes(key) ? LEGACY_DEFAULTS[key] : value[key]
    const ratio = key.startsWith('context') && !key.startsWith('contextTokens')
    if (typeof number !== 'number' || !Number.isFinite(number)
      || (ratio ? number < 0 || number > 1 : !Number.isSafeInteger(number) || number < 0)) {
      throw new Error(`${key} must be ${ratio ? 'a number between 0 and 1' : 'a non-negative safe integer'}`)
    }
    // Old durable records may contain -0 even though the upstream config parser
    // normally canonicalizes it. Keep every effective snapshot valid remote JSON.
    result[key] = Object.is(number, -0) ? 0 : number
  }
  if (Object.hasOwn(value, 'turnsEnabled') && typeof value.turnsEnabled !== 'boolean') {
    throw new Error('turnsEnabled must be a boolean')
  }
  result.turnsEnabled = value.turnsEnabled ?? LEGACY_DEFAULTS.turnsEnabled
  const boost = legacy ? LEGACY_DEFAULTS.coldCacheBoost : value.coldCacheBoost
  if (typeof boost !== 'number' || !Number.isFinite(boost) || boost < 0 || boost > 4) {
    throw new Error('coldCacheBoost must be a number between 0 and 4')
  }
  result.coldCacheBoost = Object.is(boost, -0) ? 0 : boost
  for (const metric of ['turns', 'steps', 'context', 'contextTokens']) {
    if (!(result[metric + 'Watch'] <= result[metric + 'Soft'] && result[metric + 'Soft'] <= result[metric + 'Urgent'])) {
      throw new Error(`${metric} thresholds must satisfy Watch <= Soft <= Urgent`)
    }
  }
  return result
}

function parseRecord(raw) {
  if (!raw || raw.version !== 1 || typeof raw.ns !== 'string' || !raw.ns
    || typeof raw.sessionId !== 'string' || !raw.sessionId
    || typeof raw.revision !== 'string' || !raw.revision || !(raw.values === null || typeof raw.values === 'object')) {
    throw new Error('invalid Session threshold record')
  }
  return { version: 1, ns: raw.ns, sessionId: raw.sessionId, revision: raw.revision,
    values: raw.values === null ? null : validateThresholdSnapshot(raw.values) }
}

/** Open the routed domain; it owns durability, validated reads and write ordering. */
export async function createSessionThresholds(ctx, getGlobal) {
  const ns = ctx.fiber?.entry?.options?.id ?? null
  let domain, table, unavailableReason
  let queue = Promise.resolve()
  let closed = false
  try {
    if (typeof ns !== 'string' || !ns) throw new Error('plugin settings namespace is unavailable')
    const storage = optionalService(ctx, 'storageDomain')
    if (typeof storage?.open !== 'function') throw new Error('DSH storageDomain service is unavailable')
    // Preserve the old domain/table/key layout so existing overrides reopen.
    domain = await storage.open({
      name: `handoff_thresholds_${digest(ns).slice(0, 12)}`,
      version: 1,
      layout: 'per-record',
      tables: { overrides: { valueSchema: { parse: parseRecord } } },
    })
    table = domain.table('overrides')
  } catch (error) {
    unavailableReason = `Session threshold storage unavailable: ${String(error)}`
    ctx.logger?.warn?.(`session-handoff: ${unavailableReason}`)
  }

  function identity(sessionOrState) {
    const sessionId = sessionOrState?.sessionId ?? sessionOrState?.id ?? sessionOrState?.header?.id
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('a current Session identity is required')
    if (sessionOrState?.header?.id !== undefined && sessionOrState.header.id !== sessionId) throw new Error('Session identity does not match its header')
    return { ns, sessionId }
  }

  function globalState() {
    const values = validateThresholdSnapshot(getGlobal())
    const settings = optionalService(ctx, 'settings')
    const descriptor = typeof settings?.describe === 'function' ? settings.describe().find(row => row.ns === ns) : undefined
    const fingerprint = digest(values)
    return { values, fingerprint, revision: typeof descriptor?.revision === 'number' ? descriptor.revision : fingerprint }
  }

  function describe(sessionOrState) {
    const global = globalState()
    let target
    try { target = identity(sessionOrState) } catch (error) {
      return { version: 1, available: false, ns, sessionId: sessionOrState?.sessionId ?? sessionOrState?.id ?? null,
        source: 'unavailable', revision: null,
        globalRevision: global.revision, effective: global.values, override: null, reason: String(error), code: 'invalid-session' }
    }
    if (unavailableReason || closed || !table) return { version: 1, available: false, ...target,
      source: 'unavailable', revision: null, globalRevision: global.revision, effective: global.values, override: null,
      reason: unavailableReason ?? 'Session threshold storage is closed', code: 'unavailable' }
    try {
      const record = table.get(digest([target.ns, target.sessionId]))
      if (record && (record.ns !== target.ns || record.sessionId !== target.sessionId)) {
        throw new Error('stored Session threshold identity mismatch')
      }
      const override = record?.values ?? null
      const revision = digest([target.ns, target.sessionId, record?.revision ?? 'absent',
        override === null ? [global.revision, global.fingerprint] : 'session'])
      return { version: 1, available: true, ...target, source: override === null ? 'global' : 'session', revision,
        globalRevision: global.revision, effective: { ...(override ?? global.values) }, override: override === null ? null : { ...override } }
    } catch (error) {
      return { version: 1, available: false, ...target, source: 'unavailable', revision: null,
        globalRevision: global.revision, effective: global.values, override: null,
        reason: `Session threshold storage read failed: ${String(error)}`, code: 'unavailable' }
    }
  }

  function failure(code, message, session) {
    let current
    try { current = describe(session) } catch { /* Keep the original operation error. */ }
    return { ...current, ok: false, code, message }
  }

  /** The receiving agent is the only target authority; a successful put publishes. */
  async function execute(agent, input) {
    const session = agent?.session
    if (!session) return failure('invalid-session', 'This operation requires the receiving agent Session.', session)
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || !['describe', 'set', 'clear'].includes(input.action)
      || Object.keys(input).some(key => !['action', 'expectedRevision', 'values'].includes(key))) {
      return failure('invalid-input', 'Expected action describe, set or clear with no target Session override.', session)
    }
    if (input.action === 'describe') {
      const current = describe(session)
      return current.available ? { ...current, ok: true, marker: MARKER, action: 'describe' }
        : failure(current.code ?? 'unavailable', current.reason, session)
    }
    let values
    try {
      if (typeof input.expectedRevision !== 'string' || !input.expectedRevision) throw new Error('expectedRevision is required')
      if (input.action === 'set') values = validateThresholdSnapshot(input.values)
      else if (input.values !== undefined) throw new Error('clear does not accept values')
    } catch (error) { return failure('invalid-input', String(error), session) }
    const operation = queue.then(async () => {
      const current = describe(session)
      if (!current.available) return failure(current.code ?? 'unavailable', current.reason, session)
      if (input.expectedRevision !== current.revision) return failure('conflict', 'Session thresholds changed; reload the current values before saving.', session)
      const record = { version: 1, ns: current.ns, sessionId: current.sessionId,
        revision: randomUUID(), values: input.action === 'set' ? values : null }
      try {
        // Retain a durable tombstone to prevent set/clear ABA after restart.
        await table.put(digest([record.ns, record.sessionId]), record)
      } catch (error) { return failure('persistence-failed', `Session threshold save failed: ${String(error)}`, session) }
      return { ...describe(session), ok: true, marker: MARKER, action: input.action }
    })
    queue = operation.then(() => undefined, () => undefined)
    return operation
  }

  return {
    describe,
    thresholds: session => describe(session).effective,
    execute,
    async close() {
      closed = true
      await queue
      await domain?.close()
    },
  }
}

export function isThresholdMutation(data) {
  if (data?.kind !== 'success' || typeof data.text !== 'string') return false
  try {
    const result = JSON.parse(data.text)
    return result.ok === true && result.marker === MARKER && ['set', 'clear'].includes(result.action)
  } catch { return false }
}

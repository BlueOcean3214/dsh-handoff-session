// Real rc.4 commands, storage-json, projection and request refresh in a temporary profile.
// The parent supplies a sanitized environment and bounds each fresh process to 90 seconds.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { createRequire } = require('node:module')
const { basename, dirname, join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { prepareProfile, makeSession, NEW_DEFAULTS, NUMERIC_FIELDS, ZERO_THRESHOLDS, EXISTING, EXISTING_EFFECTIVE, SAVED, SAVED_EFFECTIVE, OTHER, ns, wireKey, version, pkgName, readJson } = require('./settings-host.cjs')

const COMMAND = 'session-handoff-thresholds'
const SESSION_NUMERIC = {
  turnsWatch: 2, turnsSoft: 3, turnsUrgent: 4,
  stepsWatch: 10, stepsSoft: 20, stepsUrgent: 30,
  contextWatch: 0.7, contextSoft: 0.8, contextUrgent: 0.9,
}
const SESSION = { ...SESSION_NUMERIC, ...NEW_DEFAULTS, turnsEnabled: false,
  contextTokensWatch: 1000, contextTokensSoft: 2000, contextTokensUrgent: 3000, coldCacheBoost: 2 }
const SECOND = {
  turnsWatch: 2, turnsSoft: 3, turnsUrgent: 6,
  stepsWatch: 1, stepsSoft: 2, stepsUrgent: 3,
  contextWatch: 0.05, contextSoft: 0.1, contextUrgent: 0.2,
}
const SECOND_EFFECTIVE = { ...SECOND, ...NEW_DEFAULTS }
const ids = ['scope-session-a', 'scope-session-b']
const pressureBlock = assembly => assembly.contexts.find(row => row.name === 'session-handoff-pressure')?.text
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const LEGACY_GLOBAL = { ...SAVED_EFFECTIVE, contextTokensWatch: 7000, contextTokensSoft: 8000, contextTokensUrgent: 9000, coldCacheBoost: 3 }
const LEGACY_VALUES = [SESSION_NUMERIC, { ...SESSION_NUMERIC, turnsEnabled: false }]
const legacyRecordPath = (root, sessionId) => join(root, `handoff_thresholds_${digest(ns).slice(0, 12)}`, 'overrides', `${digest([ns, sessionId])}.json`)
const zeroIds = [...ids, 'negative-zero-full-session']
const legacyZero = Object.fromEntries(Object.keys(EXISTING).map(key => [key, -0]))
const ZERO_VALUES = [legacyZero, { ...legacyZero, turnsEnabled: false },
  Object.fromEntries(Object.entries(ZERO_THRESHOLDS).map(([key, value]) => [key, typeof value === 'number' ? -0 : value]))]
const ZERO_EFFECTIVE = [{ ...NEW_DEFAULTS, ...Object.fromEntries(Object.keys(EXISTING).map(key => [key, 0])) },
  { ...NEW_DEFAULTS, ...Object.fromEntries(Object.keys(EXISTING).map(key => [key, 0])), turnsEnabled: false }, ZERO_THRESHOLDS]

function negativeZeroJson(value) {
  // JSON.stringify(-0) silently emits 0. Preserve the signed literal so the
  // actual command parser / storage-json backend, not this fixture, sees -0.
  return JSON.stringify(value, (_key, entry) => typeof entry === 'number' && Object.is(entry, -0) ? '__fixture_negative_zero__' : entry)
    .replace(/"__fixture_negative_zero__"/g, '-0')
}

function seedNegativeZeroRecords(root) {
  for (const [index, sessionId] of zeroIds.entries()) {
    const path = legacyRecordPath(root, sessionId)
    fs.mkdirSync(dirname(path), { recursive: true })
    const record = { version: 1, ns, sessionId, revision: `negative-zero-${index}-revision`, values: ZERO_VALUES[index] }
    const text = negativeZeroJson({ version: 1, record }) + '\n'
    fs.writeFileSync(path, text, { flag: 'wx' })
    assert.match(text, /"turnsWatch":-0/)
    assert.equal(Object.is(readJson(path).record.values.turnsWatch, -0), true, 'fixture destroyed the negative-zero literal')
  }
}

async function verifyNegativeZeroRecords(options) {
  const { phase, agents, describe, set, snapshot, storageText, patchText, proofPath } = options
  const diskBefore = storageText(), patchBefore = patchText()
  const proof = phase.endsWith('restart') ? readJson(proofPath) : undefined
  if (proof) assert.notEqual(process.pid, proof.pid)
  const revisions = []
  for (const [index, agent] of agents.entries()) {
    const beforeRead = storageText()
    const current = await describe(agent)
    assert.equal(current.source, 'session', 'literal negative-zero record failed to load')
    assert.deepEqual(current.effective, ZERO_EFFECTIVE[index])
    assert.deepEqual(current.override, ZERO_EFFECTIVE[index])
    for (const key of NUMERIC_FIELDS) assert.equal(Object.is(current.effective[key], -0), false, `${index}:${key}: signed zero survived record parse`)
    const wire = snapshot(agent)
    assert.deepEqual(wire.sessionThresholds.effective, ZERO_EFFECTIVE[index])
    assert.deepEqual(storageText(), beforeRead, 'negative-zero canonical reads must not rewrite stored legacy records')
    if (proof) {
      assert.equal(current.revision, proof.revisions[index], 'canonical record revision was lost on restart')
    } else {
      // invoke() uses negativeZeroJson in this phase, preserving -0 in the real
      // slash-command JSON instead of normalizing it in the test process.
      const saved = await set(agent, current, ZERO_VALUES[index])
      assert.deepEqual(saved.effective, ZERO_EFFECTIVE[index])
      for (const key of NUMERIC_FIELDS) assert.equal(Object.is(saved.effective[key], -0), false)
      assert.deepEqual(snapshot(agent).sessionThresholds.effective, ZERO_EFFECTIVE[index])
      revisions.push(saved.revision)
      const record = Object.values(storageText()).map(text => JSON.parse(text).record).find(row => row.sessionId === agent.session.id)
      assert.equal(Object.keys(record.values).length, 14)
      assert.deepEqual(record.values, ZERO_EFFECTIVE[index])
    }
  }
  assert.equal(patchText(), patchBefore, 'canonical Session write changed global Config')
  if (proof) assert.deepEqual(storageText(), diskBefore, 'restart canonical reads rewrote durable records')
  else fs.writeFileSync(proofPath, JSON.stringify({ pid: process.pid, revisions }))
}

function assertSnapshot(actual, expected) {
  assert.deepEqual(actual, expected)
  return true
}

function seedLegacyRecords(root) {
  for (const [index, sessionId] of ids.entries()) {
    const path = legacyRecordPath(root, sessionId)
    fs.mkdirSync(dirname(path), { recursive: true })
    const record = { version: 1, ns, sessionId, revision: `legacy-${index}-durable-revision`, values: LEGACY_VALUES[index] }
    fs.writeFileSync(path, JSON.stringify({ version: 1, record }) + '\n', { flag: 'wx' })
    assert.equal(Object.keys(readJson(path).record.values).length, index ? 10 : 9)
  }
}

async function verifyLegacy(options) {
  const { phase, a, b, describe, set, clear, checkPresentation, rejectUnchanged,
    checkStored, storageText, patchText, proofPath, workspaces, globalView, ctx } = options
  const migrated = LEGACY_VALUES.map(values => ({ ...NEW_DEFAULTS, ...values }))
  const assertLegacy = async () => {
    await checkPresentation(a, migrated[0], 'session', 'urgent', ['urgent', 'low', 'low'])
    await checkPresentation(b, migrated[1], 'session', 'low', ['low', 'low', 'low'])
  }
  if (phase === 'legacy-save') {
    checkStored(SAVED_EFFECTIVE)
    const diskBefore = storageText(), patchBefore = patchText()
    const aBefore = await describe(a), bBefore = await describe(b)
    await assertLegacy()
    assert.deepEqual(storageText(), diskBefore, 'legacy reads must not rewrite version-one on-disk snapshots')
    assert.equal(patchText(), patchBefore)
    assert.notEqual(aBefore.effective.contextTokensSoft, SAVED_EFFECTIVE.contextTokensSoft)
    assert.notEqual(bBefore.effective.coldCacheBoost, SAVED_EFFECTIVE.coldCacheBoost)
    await ctx.settingsController.update(ns, LEGACY_GLOBAL, globalView().revision)
    await assertLegacy()
    assert.equal((await describe(a)).revision, aBefore.revision, 'global edits invalidated a frozen legacy session')
    assert.equal((await describe(b)).revision, bBefore.revision, 'global edits invalidated a frozen ten-field session')
    assert.deepEqual(storageText(), diskBefore, 'global edits mutated a legacy Session record')
    const final = await set(a, await describe(a), SESSION)
    await checkPresentation(a, SESSION, 'session', 'low', ['low', 'low', 'low'])
    const record = Object.values(storageText()).map(text => JSON.parse(text).record).find(row => row.sessionId === a.session.id)
    assert.equal(record.version, 1)
    assert.equal(Object.keys(record.values).length, 14)
    assert.deepEqual(record.values, SESSION)
    const legacyB = Object.values(storageText()).map(text => JSON.parse(text).record).find(row => row.sessionId === b.session.id)
    assert.equal(Object.keys(legacyB.values).length, 10, 'untouched legacy record was rewritten')
    fs.writeFileSync(proofPath, JSON.stringify({ ids, workspaces, pid: process.pid,
      setRevision: final.revision, oldRevision: aBefore.revision, bOldRevision: bBefore.revision }))
  } else {
    const proof = readJson(proofPath)
    assert.notEqual(process.pid, proof.pid, 'legacy restart must be a fresh process')
    assert.deepEqual(ids, proof.ids)
    assert.deepEqual(workspaces, proof.workspaces)
    checkStored(LEGACY_GLOBAL)
    const aBefore = await describe(a), bBefore = await describe(b)
    if (phase === 'legacy-restart') {
      assert.equal(aBefore.revision, proof.setRevision)
      assert.equal(bBefore.revision, proof.bOldRevision)
      await checkPresentation(a, SESSION, 'session', 'low', ['low', 'low', 'low'])
      await checkPresentation(b, migrated[1], 'session', 'low', ['low', 'low', 'low'])
      await rejectUnchanged(a, aBefore, { action: 'clear', expectedRevision: proof.oldRevision })
      const aCleared = await clear(a, aBefore), bCleared = await clear(b, bBefore)
      await checkPresentation(a, LEGACY_GLOBAL, 'global', 'urgent', ['low', 'watch', 'urgent'])
      await checkPresentation(b, LEGACY_GLOBAL, 'global', 'watch', ['low', 'watch', 'watch'])
      for (const text of Object.values(storageText())) assert.equal(JSON.parse(text).record.values, null, 'clear must retain durable tombstones')
      fs.writeFileSync(proofPath, JSON.stringify({ ...proof, pid: process.pid, aClearRevision: aCleared.revision, bClearRevision: bCleared.revision }))
    } else {
      assert.equal(aBefore.revision, proof.aClearRevision, 'legacy tombstone was lost on restart')
      assert.equal(bBefore.revision, proof.bClearRevision, 'ten-field tombstone was lost on restart')
      await checkPresentation(a, LEGACY_GLOBAL, 'global', 'urgent', ['low', 'watch', 'urgent'])
      await checkPresentation(b, LEGACY_GLOBAL, 'global', 'watch', ['low', 'watch', 'watch'])
      await rejectUnchanged(a, aBefore, { action: 'set', expectedRevision: proof.setRevision, values: SESSION })
      await rejectUnchanged(b, bBefore, { action: 'clear', expectedRevision: proof.bOldRevision })
      const saved = await set(a, aBefore, SESSION), cleared = await clear(a, saved)
      assert.notEqual(cleared.revision, aBefore.revision, 'legacy restart set/clear recreated an old tombstone')
      await rejectUnchanged(a, cleared, { action: 'clear', expectedRevision: aBefore.revision })
    }
  }
}

async function createSession(ctx, id, cwd, contextWindow) {
  return makeSession(ctx, { id, cwd, contextWindow })
}

async function main(phase) {
  assert.ok(['scope-save', 'scope-restart', 'scope-restart-cleared', 'legacy-save', 'legacy-restart', 'legacy-restart-cleared', 'negative-zero-save', 'negative-zero-restart'].includes(phase), 'run node --test tests/runtime-settings.test.mjs')
  const cwd = process.cwd(), temp = dirname(cwd), home = join(temp, 'home'), dir = join(home, 'profiles', 'integration')
  assert.match(basename(temp), /^dsh-handoff-settings-/)
  assert.equal(cwd, join(temp, 'work'))
  assert.equal(process.env.DSH_HOME, home)
  assert.equal(process.env.DSH_PROFILE_DIR, dir)
  const installAnchor = join(process.env.DSH_INSTALL_DIR, 'package.json')
  assert.equal(readJson(installAnchor).version, version)
  const storageRoot = join(dir, 'data'), proofPath = join(temp, 'scope-proof.json')
  const negativeZero = phase.startsWith('negative-zero-')
  const currentIds = negativeZero ? zeroIds : ids
  const workspaces = currentIds.map(id => join(cwd, id))
  for (const path of workspaces) fs.mkdirSync(path, { recursive: true })
  const legacy = phase.startsWith('legacy-')
  if (phase === 'scope-save' || phase === 'legacy-save' || phase === 'negative-zero-save') prepareProfile(dir, [
    'commands', 'fs', 'working-directory', 'storage', 'session-data-persisted', 'session-projection',
    'tool-registry-native',
    { id: 'storage-json', name: '@deepseek-ai/dsh-storage-json', config: { root: storageRoot } },
    { id: 'storage-domain', name: '@deepseek-ai/dsh-storage-domain', config: { backend: 'json' } },
  ], legacy ? SAVED_EFFECTIVE : EXISTING)
  if (phase === 'legacy-save') seedLegacyRecords(storageRoot)
  if (phase === 'negative-zero-save') seedNegativeZeroRecords(storageRoot)
  const req = createRequire(installAnchor)
  const app = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-app-boot')).href)
  const { isRemoteJsonValue } = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-typert-protocol')).href)
  const profile = app.loadProfileDirectory('dsh', dir, installAnchor)
  assert.deepEqual(profile.skippedBundles, [])
  assert.deepEqual(profile.layers.map(layer => layer.packageName), [pkgName])
  const profileContext = {
    name: profile.name, dir, cwd, home, installAnchor, patchPath: profile.patchPath,
    startedBundles: [pkgName], overlayPaths: [], telemetryDisabledEnv: '1',
  }
  const resolution = await app.createRuntimeResolution({ home, installAnchor, profile })
  const ctx = await app.boot('dsh', join(dir, 'cordis.yml'), app.readProfilePatches('dsh', profileContext, profile), async root => {
    root.provide('profileContext', profileContext)
    await root.plugin(app.PluginPackages, { resolution })
  })
  try {
    assert.deepEqual(ctx.storage.backend.names(), ['json'], 'must use the actual filesystem backend')
    const sessions = []
    for (const [index, id] of currentIds.entries()) {
      sessions.push(await createSession(ctx, id, workspaces[index], index ? 2000 : 1000))
    }
    const agents = sessions.map(session => ({ id: session.id, session, ctx }))
    const [a, b] = agents
    assert.ok(ctx.commands.find(a, COMMAND), 'session command was not registered in the actual Host')
    const requests = agents.map(agent => ({ agent, session: agent.session, scope: agent }))
    const original = await Promise.all(requests.map(request => ctx.systemPrompt.assemble(request)))
    const snapshot = agent => {
      const block = ctx.sessionProjections.getProjections(agent.session, [wireKey])
      // This is the same strict check used by forwarded api-session/added events.
      // JSON.stringify alone would silently hide undefined properties.
      assert.equal(isRemoteJsonValue(block), true, 'session projection must be lossless Remote JSON')
      assert.equal(Object.hasOwn(block.values[wireKey], 'cwd'), false,
        'wire view must not resurrect the removed threshold descriptor cwd')
      return block.values[wireKey]
    }
    const invoke = async (agent, request, expectedKind = 'success') => {
      const text = negativeZero ? negativeZeroJson(request) : JSON.stringify(request)
      const execution = await ctx.commands.execute(agent, `/${COMMAND} ${text}`, [], new AbortController().signal)
      assert.ok(execution, 'real command dispatcher did not resolve the request')
      assert.equal(execution.result.kind, expectedKind, execution.result.text)
      const response = JSON.parse(execution.result.text)
      assert.equal(isRemoteJsonValue(response), true, 'actual command descriptor must pass the Remote JSON guard')
      assert.equal(response.ok, expectedKind === 'success', execution.result.text)
      if (response.ok) {
        assert.equal(response.version, 1)
        assert.equal(response.available, true)
        assert.equal(response.ns, ns)
        assert.equal(response.sessionId, agent.session.id)
        assert.equal(Object.hasOwn(response, 'cwd'), false, 'session override identity must not depend on workspace cwd')
        assert.equal(typeof response.revision, 'string')
        assert.ok(response.revision.length)
        assert.ok(['number', 'string'].includes(typeof response.globalRevision))
      } else {
        assert.equal(typeof response.code, 'string')
      }
      return response
    }
    const describe = agent => invoke(agent, { action: 'describe' })
    const set = (agent, view, values, kind) => invoke(agent, { action: 'set', expectedRevision: view.revision, values }, kind)
    const clear = (agent, view, kind) => invoke(agent, { action: 'clear', expectedRevision: view.revision }, kind)
    const globalView = () => ctx.settingsController.describe().namespaces.find(row => row.ns === ns)
    const patchText = () => fs.readFileSync(profile.patchPath, 'utf8')
    const storageText = () => fs.existsSync(storageRoot) ? Object.fromEntries(fs.globSync('**/*.json', { cwd: storageRoot }).map(path => [path, fs.readFileSync(join(storageRoot, path), 'utf8')])) : {}
    const checkStored = limits => {
      const stored = app.loadProfileDirectory('dsh', dir, installAnchor).patches.find(row => row.id === ns).config
      assert.deepEqual(stored, { ...OTHER, ...limits })
    }
    const checkPresentation = async (agent, limits, source, expectedLevel, metricLevels) => {
      const index = agents.indexOf(agent)
      const view = await describe(agent), wire = snapshot(agent)
      assert.ok(wire, 'missing real session pressure projection')
      assert.equal(view.source, source)
      const effective = { ...NEW_DEFAULTS, ...limits }
      assert.deepEqual(view.effective, effective)
      assert.deepEqual(view.override, source === 'session' ? effective : null)
      const { ok, marker, action, ...descriptor } = view
      assert.deepEqual(wire.sessionThresholds, descriptor, 'projection descriptor differs from the actual command descriptor')
      assert.equal(wire.level, expectedLevel)
      for (const key of ['contextTokensWatch', 'contextTokensSoft', 'contextTokensUrgent', 'coldCacheBoost']) assert.equal(wire[key], effective[key])
      assert.equal(wire.tokenCount, 600)
      assert.equal(wire.tokenLevel, 'low')
      assert.equal(wire.cacheHit, 1)
      assert.equal(wire.effectiveRatio, wire.ratio)
      assert.deepEqual(wire.metrics.map(({ id, value, watch, soft, urgent, enabled = true, level }) => [id, value, watch, soft, urgent, enabled, level]), [
        ['turns', 34, limits.turnsWatch, limits.turnsSoft, limits.turnsUrgent, limits.turnsEnabled !== false, metricLevels[0]],
        ['steps', 4, limits.stepsWatch, limits.stepsSoft, limits.stepsUrgent, true, metricLevels[1]],
        ['context', index ? 0.3 : 0.6, limits.contextWatch, limits.contextSoft, limits.contextUrgent, true, metricLevels[2]],
      ])
      // Refresh the assembly admitted before all edits; there is no new model step or assembly.
      const block = pressureBlock(ctx.systemPrompt.refreshContext(original[index], requests[index]))
      assert.ok(block, 'missing request-admission pressure context')
      assert.match(block, new RegExp(`^level: ${expectedLevel}$`, 'm'))
      assert.match(block, /automatic handoff is disabled \(autoHandoff: false\)/)
      if (effective.turnsEnabled === false) assert.doesNotMatch(block, /^signals:.*turn /m, 'disabled turn metric leaked into pressure signals')
      for (const [tier, key] of [['watch', 'Watch'], ['recommended', 'Soft'], ['urgent', 'Urgent']]) {
        assert.ok(block.includes(`${tier} at ${effective.turnsEnabled === false ? '' : `turn>=${limits[`turns${key}`]}, `}step>=${limits[`steps${key}`]}, context>=${Math.round(limits[`context${key}`] * 100)}%`), block)
      }
      assert.equal(wire.metrics.find(row => row.id === 'context').value, 600 / (index ? 2000 : 1000))
      return view
    }
    const rejectUnchanged = async (agent, view, request) => {
      const disk = storageText(), patch = patchText()
      await invoke(agent, request, 'error')
      const current = await describe(agent)
      const comparable = ({ action, marker, ok, ...descriptor }) => descriptor
      assert.deepEqual(comparable(current), comparable(view), 'rejected mutation changed effective values or revision')
      assert.deepEqual(storageText(), disk, 'rejected mutation changed the storage record')
      assert.equal(patchText(), patch, 'session mutation changed global profile settings')
    }

    if (negativeZero) {
      await verifyNegativeZeroRecords({ phase, agents, describe, set, snapshot, storageText, patchText, proofPath })
    } else if (legacy) {
      await verifyLegacy({ phase, a, b, agents, describe, set, clear, snapshot, checkPresentation,
        rejectUnchanged, checkStored, storageText, patchText, proofPath, workspaces, globalView, ctx })
    } else if (phase === 'scope-save') {
      checkStored(EXISTING)
      const initialPatch = patchText()
      const aWindow1 = await checkPresentation(a, EXISTING, 'global', 'watch', ['watch', 'low', 'watch'])
      const aWindow2 = await describe(a)
      const bInitial = await checkPresentation(b, EXISTING, 'global', 'watch', ['watch', 'low', 'watch'])
      assert.equal(aWindow1.revision, aWindow2.revision, 'two windows of one session must see one revision')
      assert.notEqual(aWindow1.revision, bInitial.revision, 'empty records must be bound to session identity')
      const { contextUrgent, ...missingField } = SESSION
      for (const values of [
        { ...SESSION, turnsWatch: -1 }, { ...SESSION, stepsSoft: 7.5 },
        { ...SESSION_NUMERIC, contextUrgent: 1.01 }, { ...SESSION_NUMERIC, turnsWatch: 41 },
        { ...SESSION, stepsWatch: null }, missingField, { ...SESSION, foreign: 1 },
        { ...SESSION, turnsEnabled: 1 }, { ...SESSION, contextTokensWatch: -1 },
        { ...SESSION, contextTokensSoft: 2000.5 }, { ...SESSION, contextTokensSoft: 999 },
        { ...SESSION, contextTokensUrgent: Number.MAX_SAFE_INTEGER + 1 },
        { ...SESSION, coldCacheBoost: -1 }, { ...SESSION, coldCacheBoost: 4.01 },
      ]) await rejectUnchanged(a, aWindow1, { action: 'set', expectedRevision: aWindow1.revision, values })
      // Reject one write at the actual opened JSON unit, then restore it. The real
      // storage-domain must not publish failed writes into its in-memory table.
      const openedUnits = ctx.storage.backend.get('json').open
      assert.equal(openedUnits.size, 1)
      const unit = [...openedUnits.values()][0], originalPut = unit.putRecord
      let attempted = 0
      unit.putRecord = async () => { ++attempted; throw new Error('fixture: one rejected durable write') }
      try {
        const failed = await invoke(a, { action: 'set', expectedRevision: aWindow1.revision, values: SESSION }, 'error')
        assert.equal(failed.code, 'persistence-failed')
        assert.equal(attempted, 1)
        assert.deepEqual(await describe(a), aWindow1, 'failed backend write changed in-memory settings')
        assert.deepEqual(storageText(), {}, 'failed first save left a visible storage record')
        assert.equal(patchText(), initialPatch)
      } finally { unit.putRecord = originalPut }
      const aSaved = await set(a, aWindow1, SESSION)
      assert.notEqual(aSaved.revision, aWindow1.revision)
      assert.equal(patchText(), initialPatch, 'session save must not write global Config')
      await checkPresentation(a, SESSION, 'session', 'low', ['low', 'low', 'low'])
      await checkPresentation(b, EXISTING, 'global', 'watch', ['watch', 'low', 'watch'])
      // Absolute-token-only pressure must work within the same Session snapshot
      // even when the turns signal is disabled and the model's ratio is low.
      const tokenOnly = { ...SESSION, contextTokensWatch: 500, contextTokensSoft: 550, contextTokensUrgent: 580 }
      await set(a, await describe(a), tokenOnly)
      const tokenWire = snapshot(a)
      assert.equal(tokenWire.level, 'urgent')
      assert.equal(tokenWire.tokenLevel, 'urgent')
      assert.equal(tokenWire.ratioLevel, 'low')
      const tokenBlock = pressureBlock(ctx.systemPrompt.refreshContext(original[0], requests[0]))
      assert.match(tokenBlock, /^level: urgent$/m)
      assert.doesNotMatch(tokenBlock, /^signals:.*turn /m)
      await set(a, await describe(a), SESSION)
      await checkPresentation(a, SESSION, 'session', 'low', ['low', 'low', 'low'])
      const coldSession = await makeSession(ctx, { id: 'scope-cold-session', turn: 1000, steps: 1,
        contextWindow: 1000, inputTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 100 })
      const coldAgent = { id: coldSession.id, session: coldSession, ctx }
      const coldRequest = { agent: coldAgent, session: coldSession, scope: coldAgent }
      const coldOriginal = await ctx.systemPrompt.assemble(coldRequest)
      const coldLimits = { ...SESSION, contextWatch: 0.6, contextSoft: 0.7, contextUrgent: 0.8, coldCacheBoost: 0 }
      await set(coldAgent, await describe(coldAgent), coldLimits)
      let coldWire = snapshot(coldAgent)
      assert.equal(coldWire.level, 'low')
      assert.equal(coldWire.cacheHit, 0)
      assert.equal(coldWire.tokenCount, 500, 'cache-write tokens must count toward prompt pressure')
      assert.equal(coldWire.ratio, 0.5)
      assert.equal(coldWire.effectiveRatio, 0.5)
      await set(coldAgent, await describe(coldAgent), { ...coldLimits, coldCacheBoost: 1 })
      coldWire = snapshot(coldAgent)
      assert.equal(coldWire.effectiveRatio, 1)
      assert.equal(coldWire.ratioLevel, 'urgent')
      assert.equal(coldWire.tokenLevel, 'low')
      assert.equal(coldWire.level, 'urgent')
      const coldBlock = pressureBlock(ctx.systemPrompt.refreshContext(coldOriginal, coldRequest))
      assert.match(coldBlock, /^level: urgent$/m)
      assert.match(coldBlock, /cold cache 0% hit; effective context 100%/)
      assert.doesNotMatch(coldBlock, /^signals:.*turn /m)
      await checkPresentation(a, SESSION, 'session', 'low', ['low', 'low', 'low'])
      await checkPresentation(b, EXISTING, 'global', 'watch', ['watch', 'low', 'watch'])
      await clear(coldAgent, await describe(coldAgent))
      assert.equal(patchText(), initialPatch, 'session cold boost edit changed global settings')
      assert.equal([...coldSession.snapshotEvents()].filter(event => event.type === 'step/start').length, 1)
      await rejectUnchanged(a, await describe(a), { action: 'set', expectedRevision: aWindow2.revision, values: SECOND })
      await rejectUnchanged(a, await describe(a), { action: 'clear', expectedRevision: aWindow2.revision })
      await rejectUnchanged(b, bInitial, { action: 'set', expectedRevision: aSaved.revision, values: SECOND })

      const globalBefore = globalView()
      await ctx.settingsController.update(ns, SAVED, globalBefore.revision)
      checkStored(SAVED)
      await checkPresentation(a, SESSION, 'session', 'low', ['low', 'low', 'low'])
      await checkPresentation(b, SAVED_EFFECTIVE, 'global', 'watch', ['low', 'watch', 'watch'])
      const afterGlobalPatch = patchText()
      const beforeClear = await describe(a), cleared = await clear(a, beforeClear)
      assert.notEqual(cleared.revision, beforeClear.revision)
      assert.equal(patchText(), afterGlobalPatch)
      await checkPresentation(a, SAVED, 'global', 'urgent', ['low', 'watch', 'urgent'])
      await rejectUnchanged(a, cleared, { action: 'set', expectedRevision: beforeClear.revision, values: SECOND })
      const savedAgain = await set(a, cleared, SESSION)
      const clearedAgain = await clear(a, savedAgain)
      assert.notEqual(clearedAgain.revision, cleared.revision, 'clear must retain a fresh durable tombstone; ABA returned an old revision')
      await rejectUnchanged(a, clearedAgain, { action: 'set', expectedRevision: cleared.revision, values: SECOND })
      await rejectUnchanged(a, clearedAgain, { action: 'clear', expectedRevision: cleared.revision })
      const final = await set(a, clearedAgain, SECOND)
      await checkPresentation(a, SECOND_EFFECTIVE, 'session', 'urgent', ['urgent', 'urgent', 'urgent'])
      await rejectUnchanged(a, final, { action: 'clear', expectedRevision: clearedAgain.revision })
      await checkPresentation(b, SAVED_EFFECTIVE, 'global', 'watch', ['low', 'watch', 'watch'])
      assert.ok(Object.values(storageText()).some(text => {
        const record = JSON.parse(text).record
        return record?.sessionId === a.session.id && !Object.hasOwn(record, 'cwd')
          && assertSnapshot(record.values, SECOND_EFFECTIVE) && typeof record.revision === 'string'
      }), 'successful session save was not written to storage-json')
      fs.writeFileSync(proofPath, JSON.stringify({ ids, workspaces, setRevision: final.revision, staleRevision: clearedAgain.revision, pid: process.pid }))
    } else {
      const proof = readJson(proofPath)
      assert.notEqual(process.pid, proof.pid, 'restart must use a fresh OS process')
      assert.deepEqual(ids, proof.ids)
      assert.deepEqual(workspaces, proof.workspaces)
      checkStored(SAVED)
      const before = await describe(a)
      if (phase === 'scope-restart') {
        assert.equal(before.revision, proof.setRevision, 'fresh process did not reload the same durable record')
        await checkPresentation(a, SECOND_EFFECTIVE, 'session', 'urgent', ['urgent', 'urgent', 'urgent'])
        await checkPresentation(b, SAVED_EFFECTIVE, 'global', 'watch', ['low', 'watch', 'watch'])
        await rejectUnchanged(a, before, { action: 'clear', expectedRevision: proof.staleRevision })
        const profileBefore = patchText(), cleared = await clear(a, before)
        assert.notEqual(cleared.revision, before.revision)
        assert.equal(patchText(), profileBefore)
        await checkPresentation(a, SAVED, 'global', 'urgent', ['low', 'watch', 'urgent'])
        await rejectUnchanged(a, cleared, { action: 'set', expectedRevision: proof.setRevision, values: SESSION })
        fs.writeFileSync(proofPath, JSON.stringify({ ...proof, clearRevision: cleared.revision, pid: process.pid }))
      } else {
        assert.equal(before.revision, proof.clearRevision, 'restart lost the durable clear tombstone')
        await checkPresentation(a, SAVED, 'global', 'urgent', ['low', 'watch', 'urgent'])
        await checkPresentation(b, SAVED_EFFECTIVE, 'global', 'watch', ['low', 'watch', 'watch'])
        await rejectUnchanged(a, before, { action: 'set', expectedRevision: proof.setRevision, values: SESSION })
        const saved = await set(a, before, SESSION), cleared = await clear(a, saved)
        assert.notEqual(cleared.revision, before.revision, 'restart set/clear must not recreate the earlier empty revision')
        await rejectUnchanged(a, cleared, { action: 'clear', expectedRevision: before.revision })
        await checkPresentation(a, SAVED, 'global', 'urgent', ['low', 'watch', 'urgent'])
      }
    }
    for (const session of sessions) {
      assert.equal([...session.snapshotEvents()].filter(event => event.type === 'step/start').length, 4, 'settings refresh unexpectedly required another model step')
      assert.ok([...session.snapshotEvents()].some(event => event.type === 'command/done'), 'real command lifecycle was not recorded')
    }
  } finally {
    await ctx.fiber.dispose()
  }
  console.log(`verified ${phase} on ${version}`)
}

main(process.argv[2]).catch(error => {
  console.error(error)
  process.exitCode = 1
})

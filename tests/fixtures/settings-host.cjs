// Invoked in an isolated child by runtime-settings.test.mjs, never against a user's profile.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createRequire } = require('node:module')
const { basename, dirname, join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')

const EXISTING = {
  turnsWatch: 8, turnsSoft: 80, turnsUrgent: 120,
  stepsWatch: 160, stepsSoft: 2400, stepsUrgent: 4800,
  contextWatch: 0.30, contextSoft: 0.70, contextUrgent: 0.92,
}
// Fixed compatibility defaults, intentionally independent of edited global values.
const NEW_DEFAULTS = {
  turnsEnabled: true,
  contextTokensWatch: 48000, contextTokensSoft: 100000, contextTokensUrgent: 160000,
  coldCacheBoost: 0.5,
}
const EXISTING_EFFECTIVE = { ...EXISTING, ...NEW_DEFAULTS }
const NUMERIC_FIELDS = Object.keys(EXISTING_EFFECTIVE).filter(key => key !== 'turnsEnabled')
const ZERO_THRESHOLDS = Object.fromEntries(Object.keys(EXISTING_EFFECTIVE).map(key => [key, key === 'turnsEnabled' ? true : 0]))
const SAVED = {
  turnsWatch: 10, turnsSoft: 25, turnsUrgent: 55,
  stepsWatch: 2, stepsSoft: 5, stepsUrgent: 8,
  contextWatch: 0.20, contextSoft: 0.35, contextUrgent: 0.50,
  turnsEnabled: false,
  contextTokensWatch: 1000, contextTokensSoft: 2000, contextTokensUrgent: 3000,
  coldCacheBoost: 1.5,
}
const SAVED_EFFECTIVE = { ...SAVED, turnsEnabled: false }
const OTHER = {
  language: 'en', handoffDir: 'custom-handoff-dir', handoffPrompt: 'custom {turn}',
  autoHandoff: false, autoOpenNewSession: false, concludeTurn: false, transcript: false,
  transcriptMaxChars: 10000, transcriptReasoning: true, transcriptToolOutput: false,
  subagents: 'keep', subagentTakeover: false, subagentMaxItems: 3, subagentChars: 750,
}
const ns = 'session-handoff'
const wireKey = 'sessionHandoffPressure'
const version = '0.3.0-rc.4'
const pkgName = 'dsh-handoff-session'
const readJson = (path) => JSON.parse(fs.readFileSync(path, 'utf8'))
const writeJson = (path, value) => fs.writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
const documentState = ({ revision, value, user }) => ({ revision, value, user })

function prepareProfile(dir, extraServices = [], values = EXISTING) {
  const repo = resolve(__dirname, '../..')
  const manifest = readJson(join(repo, 'package.json'))
  assert.equal(manifest.name, pkgName)
  const dest = join(dir, 'node_modules', pkgName)
  // Use only files declared for distribution; no node_modules copy, global install, or registry access.
  for (const relative of ['package.json', ...fs.globSync(manifest.files, { cwd: repo })]) {
    const from = join(repo, relative), to = join(dest, relative)
    if (!fs.statSync(from).isFile()) continue
    fs.mkdirSync(dirname(to), { recursive: true })
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
  }
  writeJson(join(dir, 'package.json'), {
    name: 'dsh-handoff-integration', private: true,
    dependencies: { [pkgName]: manifest.version }, dsh: { profile: { bundles: [pkgName] } },
  })
  writeJson(join(dir, 'cordis.patch.yml'), [{ id: ns, name: pkgName, config: { ...OTHER, ...values } }])
  const services = [
    'system-prompt', 'tools', 'tool-registry-native',
    { id: 'session', name: '@deepseek-ai/dsh-session-store' },
    'session-data-persisted', 'session-projection',
    'config-editor', 'settings', 'api-settings-controller',
  ]
  writeJson(join(dir, 'cordis.yml'), [...new Set([...services, ...extraServices])].map(service =>
    typeof service === 'string' ? { id: service, name: `@deepseek-ai/dsh-${service}` } : service))
}

async function makeSession(ctx, options = {}) {
  const { id = 'settings-test', cwd = process.cwd(), turn = 34, steps = 4,
    contextWindow = 1000, inputTokens = 0, cacheReadTokens = 600, cacheWriteTokens = 0 } = options
  const data = await ctx.sessionData.create(id, { cwd })
  const session = ctx.sessions.prepare(data, { mode: 'create' })
  ctx.sessions.enter(session)
  ctx.sessions.announce(session)
  session.append('turn/start', { turn })
  for (let step = 1; step <= steps; ++step) session.append('step/start', { turn, step })
  session.append('request/context', { contextWindow })
  session.append('assistant/message', {
    turn, step: steps, stream: [],
    message: { id: `${id}-message`, role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'none' }, content: [] },
    usage: { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens: 1,
      totalTokens: inputTokens + cacheReadTokens + cacheWriteTokens + 1 },
  }, { surfaceOp: 'append' })
  return session
}

function assertPresentation(wire, assembly, limits, expectedLevel, metricLevels) {
  assert.ok(wire, 'no client-visible pressure projection in the mounted loader tree')
  assert.equal(wire.settingsNs, ns)
  assert.equal(wire.handoffPrompt, OTHER.handoffPrompt)
  assert.equal(wire.autoOpenNewSession, OTHER.autoOpenNewSession)
  assert.equal(wire.tokenCount, 600)
  assert.equal(wire.cacheHit, 1)
  assert.equal(wire.effectiveRatio, wire.ratio)
  for (const key of ['contextTokensWatch', 'contextTokensSoft', 'contextTokensUrgent', 'coldCacheBoost']) {
    assert.equal(wire[key], limits[key], `projection did not use ${key}`)
  }
  assert.equal(wire.level, expectedLevel)
  assert.deepEqual(wire.metrics.map(({ id, value, watch, soft, urgent, enabled = true, level }) => [id, value, watch, soft, urgent, enabled, level]), [
    ['turns', 34, limits.turnsWatch, limits.turnsSoft, limits.turnsUrgent, limits.turnsEnabled !== false, metricLevels[0]],
    ['steps', 4, limits.stepsWatch, limits.stepsSoft, limits.stepsUrgent, true, metricLevels[1]],
    ['context', 0.6, limits.contextWatch, limits.contextSoft, limits.contextUrgent, true, metricLevels[2]],
  ])
  const block = assembly.contexts.find(entry => entry.name === 'session-handoff-pressure')?.text
  assert.ok(block, 'no pressure block at request admission')
  assert.match(block, new RegExp(`^level: ${expectedLevel}$`, 'm'))
  assert.match(block, /automatic handoff is disabled \(autoHandoff: false\)/)
  if (limits.turnsEnabled === false) assert.doesNotMatch(block, /^signals:.*turn /m, 'disabled turn metric leaked into pressure signals')
  for (const [tier, key] of [['watch', 'Watch'], ['recommended', 'Soft'], ['urgent', 'Urgent']]) {
    assert.ok(block.includes(`${tier} at ${limits.turnsEnabled === false ? '' : `turn>=${limits[`turns${key}`]}, `}step>=${limits[`steps${key}`]}, context>=${Math.round(limits[`context${key}`] * 100)}%`), block)
  }
  if (limits.turnsEnabled === false) assert.match(block, /turn signal: disabled; turn count is informational only/)
}

async function verifyPressure(ctx, isRemoteJsonValue) {
  const controller = ctx.settingsController
  const describe = () => controller.describe().namespaces.find(row => row.ns === ns)
  const limits = { ...EXISTING_EFFECTIVE, turnsEnabled: false, stepsWatch: 3, stepsSoft: 5, stepsUrgent: 8 }
  await controller.update(ns, limits, describe().revision)
  const cases = [
    { id: 'tokens-watch', contextWindow: 1000000, cacheReadTokens: 60000, level: 'watch', tokenLevel: 'watch', ratioLevel: 'low' },
    { id: 'tokens-soft', contextWindow: 1000000, cacheReadTokens: 120000, level: 'recommended', tokenLevel: 'recommended', ratioLevel: 'low' },
    { id: 'tokens-urgent', contextWindow: 1000000, cacheReadTokens: 180000, level: 'urgent', tokenLevel: 'urgent', ratioLevel: 'low' },
    { id: 'warm-ratio', contextWindow: 1000, cacheReadTokens: 500, level: 'watch', tokenLevel: 'low', ratioLevel: 'watch' },
    { id: 'cold-ratio', contextWindow: 1000, inputTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 100,
      level: 'recommended', tokenLevel: 'low', ratioLevel: 'recommended' },
    { id: 'disabled-turns-steps', contextWindow: 1000000, cacheReadTokens: 1, steps: 4,
      level: 'watch', tokenLevel: 'low', ratioLevel: 'low' },
    { id: 'disabled-turns-only', contextWindow: 1000000, cacheReadTokens: 1,
      level: 'low', tokenLevel: 'low', ratioLevel: 'low' },
  ]
  let cold
  for (const row of cases) {
    const session = await makeSession(ctx, { turn: 1000, steps: 1, ...row })
    const agent = { id: session.id, session, ctx }
    const request = { agent, session, scope: agent }
    const assembly = await ctx.systemPrompt.assemble(request)
    const projection = ctx.sessionProjections.getProjections(session, [wireKey])
    assert.equal(isRemoteJsonValue(projection), true, `${row.id}: actual Remote JSON check failed`)
    const wire = projection.values[wireKey]
    const block = assembly.contexts.find(entry => entry.name === 'session-handoff-pressure')?.text
    const prompt = JSON.stringify(assembly)
    assert.equal(wire.level, row.level, row.id)
    assert.equal(wire.tokenLevel, row.tokenLevel, row.id)
    assert.equal(wire.ratioLevel, row.ratioLevel, row.id)
    const tokens = (row.inputTokens ?? 0) + row.cacheReadTokens + (row.cacheWriteTokens ?? 0)
    assert.equal(wire.tokenCount, tokens)
    assert.equal(wire.lastInputTokens, tokens)
    assert.equal(wire.ratio, tokens / row.contextWindow)
    assert.equal(wire.cacheHit, row.cacheReadTokens / tokens)
    assert.equal(wire.effectiveRatio, wire.ratio * (1 + limits.coldCacheBoost * (1 - wire.cacheHit)))
    assert.equal(wire.metrics.find(metric => metric.id === 'turns').enabled, false)
    assert.equal(wire.metrics.find(metric => metric.id === 'turns').level, 'low', 'disabled turns must not raise pressure')
    assert.match(block, new RegExp(`^level: ${row.level}$`, 'm'))
    assert.match(block, /automatic handoff is disabled \(autoHandoff: false\)/)
    assert.doesNotMatch(block, /^signals:.*turn /m)
    assert.match(prompt, /Automatic handoff is currently disabled/)
    assert.equal([...session.snapshotEvents()].filter(event => event.type === 'step/start').length, row.steps ?? 1)
    if (row.id === 'cold-ratio') {
      assert.equal(wire.effectiveRatio, 0.75)
      assert.match(block, /cold cache 0% hit; effective context 75%/)
      cold = { session, request, assembly }
    }
  }
  assert.ok(cold)
  await controller.update(ns, { coldCacheBoost: 0 }, describe().revision)
  const projection = ctx.sessionProjections.getProjections(cold.session, [wireKey])
  assert.equal(isRemoteJsonValue(projection), true)
  assert.equal(projection.values[wireKey].effectiveRatio, 0.5)
  assert.equal(projection.values[wireKey].level, 'watch')
  const refreshed = ctx.systemPrompt.refreshContext(cold.assembly, cold.request)
  const block = refreshed.contexts.find(entry => entry.name === 'session-handoff-pressure')?.text
  assert.match(block, /^level: watch$/m, 'saved cold boost must affect the next admitted request without a new event')
  assert.doesNotMatch(block, /cold cache/)

  // Model-facing percentages must not erase the fractional values saved by
  // the editor; use native settings, Session usage, projection and refresh.
  await controller.update(ns, { contextWatch: 0.50125, contextSoft: 0.6025,
    contextUrgent: 0.85675, coldCacheBoost: 0.5 }, describe().revision)
  const precise = await makeSession(ctx, { id: 'precise-ratio', turn: 1, steps: 1,
    contextWindow: 10000, cacheReadTokens: 6025 })
  const preciseAgent = { id: precise.id, session: precise, ctx }
  const preciseRequest = { agent: preciseAgent, session: precise, scope: preciseAgent }
  const preciseAssembly = await ctx.systemPrompt.assemble(preciseRequest)
  const preciseWire = ctx.sessionProjections.getProjections(precise, [wireKey])
  assert.equal(isRemoteJsonValue(preciseWire), true)
  assert.equal(preciseWire.values[wireKey].ratio, 0.6025)
  assert.equal(preciseWire.values[wireKey].level, 'recommended')
  const preciseBlock = preciseAssembly.contexts.find(entry => entry.name === 'session-handoff-pressure')?.text
  assert.match(preciseBlock, /context="60\.25%"/)
  assert.match(preciseBlock, /signals: context 60\.25% /)
  for (const percent of ['50.125%', '60.25%', '85.675%']) {
    assert.ok(preciseBlock.includes(`context>=${percent}`), preciseBlock)
  }
  assert.match(preciseBlock, /automatic handoff is disabled/)
}

async function verifyNegativeZero(ctx, isRemoteJsonValue, patchPath) {
  const controller = ctx.settingsController
  const describe = () => controller.describe().namespaces.find(row => row.ns === ns)
  const initial = describe(), original = fs.readFileSync(patchPath, 'utf8')
  assert.deepEqual(initial.value, ZERO_THRESHOLDS)
  assert.equal(NUMERIC_FIELDS.length, 13)
  const session = await makeSession(ctx)
  const projection = () => ctx.sessionProjections.getProjections(session, [wireKey])
  assert.equal(isRemoteJsonValue(projection()), true, 'positive-zero baseline must pass actual Remote guard')
  for (const key of NUMERIC_FIELDS) {
    // A zero baseline makes -0 the only invalid part, including Soft/Urgent.
    await assert.rejects(controller.update(ns, { [key]: -0 }, initial.revision), { code: 'settings/rejected' })
    assert.deepEqual(documentState(describe()), documentState(initial), `${key}: rejected -0 changed Config`)
    assert.equal(fs.readFileSync(patchPath, 'utf8'), original, `${key}: rejected -0 changed the profile`)
    const wire = projection()
    assert.equal(isRemoteJsonValue(wire), true, `${key}: actual projection contains an invalid Remote number`)
    for (const value of Object.values(wire.values[wireKey].sessionThresholds.effective)) {
      if (typeof value === 'number') assert.equal(Object.is(value, -0), false)
    }
  }
}

async function main(phase) {
  assert.ok(['save', 'restart', 'pressure', 'negative-zero'].includes(phase), 'run node --test tests/runtime-settings.test.mjs')
  const cwd = process.cwd(), temp = dirname(cwd), home = join(temp, 'home'), dir = join(home, 'profiles', 'integration')
  assert.match(basename(temp), /^dsh-handoff-settings-/)
  assert.equal(cwd, join(temp, 'work'))
  assert.equal(process.env.DSH_HOME, home)
  assert.equal(process.env.DSH_PROFILE_DIR, dir)
  const installAnchor = join(process.env.DSH_INSTALL_DIR, 'package.json')
  assert.equal(readJson(installAnchor).version, version, 'integration requires the specified DSH release')
  const req = createRequire(installAnchor)
  const app = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-app-boot')).href)
  const { isRemoteJsonValue } = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-typert-protocol')).href)
  if (phase === 'save' || phase === 'pressure') prepareProfile(dir)
  if (phase === 'negative-zero') prepareProfile(dir, [], ZERO_THRESHOLDS)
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
    if (phase === 'negative-zero') {
      await verifyNegativeZero(ctx, isRemoteJsonValue, profile.patchPath)
      console.log(`verified ${phase} on ${version}`)
      return
    }
    if (phase === 'pressure') {
      await verifyPressure(ctx, isRemoteJsonValue)
      console.log(`verified ${phase} on ${version}`)
      return
    }
    const controller = ctx.settingsController
    const describe = () => {
      const page = controller.describe()
      assert.equal(page.writable, true)
      const found = page.namespaces.filter(row => row.ns === ns)
      assert.equal(found.length, 1, 'expected one writable namespace from the actual bundle entry')
      return found[0]
    }
    const checkStored = (limits, legacy = false) => {
      const persisted = app.loadProfileDirectory('dsh', dir, installAnchor).patches.find(row => row.id === ns).config
      assert.deepEqual(persisted, { ...OTHER, ...(legacy ? EXISTING : limits) })
    }
    const a = describe(), b = describe()
    const limits = phase === 'save' ? EXISTING_EFFECTIVE : SAVED_EFFECTIVE
    const { refs, uid } = a.schema
    const fields = refs[uid].dict
    assert.deepEqual(Object.keys(fields).sort(), Object.keys(EXISTING_EFFECTIVE).sort())
    assert.equal(Object.keys(fields).length, 14)
    // rc.4 strips the volatile marker from the client-facing form. Verify both sides.
    const entry = ctx.configEditor.entries().find(row => row.options.id === ns)
    for (const [key, ref] of Object.entries(fields)) {
      assert.equal(entry.fiber.runtime.Config.dict[key].meta.volatile, true)
      assert.equal(refs[ref].type, key === 'turnsEnabled' ? 'boolean' : 'number')
    }
    assert.equal(a.applies, 'live')
    assert.deepEqual(a.value, limits)
    assert.deepEqual(a.user, phase === 'save' ? EXISTING : SAVED_EFFECTIVE,
      'legacy nine-field profile stays unchanged on disk but gets all fixed compatibility defaults')
    checkStored(limits, phase === 'save')
    const session = await makeSession(ctx)
    const agent = { id: session.id, session, ctx }
    const request = { agent, session, scope: agent }
    const snapshot = () => {
      const block = ctx.sessionProjections.getProjections(session, [wireKey])
      assert.equal(isRemoteJsonValue(block), true,
        'global-only projection must pass the actual Remote lossless JSON guard')
      return block.values[wireKey]
    }
    const before = await ctx.systemPrompt.assemble(request), beforeWire = snapshot()
    const target = beforeWire?.settingsNs
    assert.equal(target, ns, 'the panel must address the namespace supplied by the Host projection')
    if (phase === 'save') {
      assert.equal(a.revision, b.revision)
      const raw = () => fs.readFileSync(profile.patchPath, 'utf8')
      const original = raw()
      for (const patch of [
        { turnsWatch: EXISTING.turnsSoft + 1 }, { stepsSoft: EXISTING.stepsSoft + 0.5 },
        { contextUrgent: 1.01 }, { turnsEnabled: 1 }, { contextTokensWatch: -1 },
        { contextTokensSoft: 100000.5 }, { contextTokensSoft: 1 },
        { contextTokensUrgent: Number.MAX_SAFE_INTEGER + 1 }, { coldCacheBoost: -0.01 },
        { coldCacheBoost: 4.01 }, { coldCacheBoost: '1' },
      ]) {
        await assert.rejects(controller.update(target, patch, a.revision), { code: 'settings/rejected' })
        assert.equal(raw(), original, 'invalid edit changed the profile file')
        assert.deepEqual(documentState(describe()), documentState(a), 'invalid edit changed the active values or revision')
      }
      const patch = Object.fromEntries(Object.entries(SAVED).filter(([key, value]) => value !== a.value[key]))
      const saved = await controller.update(target, patch, a.revision)
      assert.ok(saved.revision > a.revision)
      assert.deepEqual(saved.value, SAVED_EFFECTIVE)
      assert.deepEqual(saved.user, SAVED_EFFECTIVE)
      const afterSave = raw()
      await assert.rejects(controller.update(target, { turnsSoft: 40 }, b.revision), { code: 'settings/conflict' })
      assert.equal(raw(), afterSave, 'stale second window changed the profile file')
      assert.deepEqual(documentState(describe()), documentState(saved))
      checkStored(SAVED_EFFECTIVE)
      // This is the actual request admission refresh on an assembly accepted before the save.
      // Keep the same Session/events so only the settings edit can change the level.
      assertPresentation(beforeWire, before, limits, 'watch', ['watch', 'low', 'watch'])
      assertPresentation(snapshot(), ctx.systemPrompt.refreshContext(before, request), SAVED_EFFECTIVE, 'urgent', ['low', 'watch', 'urgent'])
    } else {
      assertPresentation(beforeWire, before, SAVED_EFFECTIVE, 'urgent', ['low', 'watch', 'urgent'])
    }
  } finally {
    await ctx.fiber.dispose()
  }
  console.log(`verified ${phase} on ${version}`)
}

module.exports = { prepareProfile, makeSession, NEW_DEFAULTS, NUMERIC_FIELDS, ZERO_THRESHOLDS, EXISTING, EXISTING_EFFECTIVE, SAVED, SAVED_EFFECTIVE, OTHER, ns, wireKey, version, pkgName, readJson, writeJson }

if (require.main === module) main(process.argv[2]).catch(error => {
  console.error(error)
  process.exitCode = 1
})

/**
 * Session Handoff — Client half.
 *
 * A compact status strip in the composer dock. It reads the host-owned
 * `sessionHandoffPressure` projection (wired by index.js) and explains, in
 * plain language, whether this conversation is still healthy or should hand
 * off. The primary action puts a handoff request into the composer and sends
 * it, so the model can decide the exact checkpoint itself.
 *
 * Session metrics come from the projection. Threshold edits use optional
 * Remote settings and scoped commands; manual handoff uses InputActions.
 */

window.__ModuleLoader__.load({
  id: 'dsh-handoff-session',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // DSH's Cordis context proxy throws on any service read that was not
    // declared in `inject`; optional chaining cannot catch that. `ctx.get`
    // is the supported side-channel for optional services.
    const serviceOf = (ctx, name) => {
      try {
        if (typeof ctx.get === 'function') return ctx.get(name)
      } catch {}
      try {
        return ctx[name]
      } catch {
        return undefined
      }
    }

    const PROJECTION_KEY = 'sessionHandoffPressure'

    const DICT = {
      zh: {
        title: '会话交接',
        subtitle: '长会话的健康检查',
        health: '健康',
        watch: '留意',
        recommended: '建议交接',
        urgent: '尽快交接',
        healthDesc: '会话还年轻，继续干活就好。',
        watchDesc: '上下文开始变长，留一个干净的检查点。',
        recommendedDesc: '现在适合在下一个检查点交接，避免后半程开始漏细节。',
        urgentDesc: '上下文已经很重，建议尽快收尾当前动作并交接。',
        context: '上下文',
        turns: '轮数',
        steps: '步数',
        mode: '下个会话模式',
        modeInherit: '继承当前模式',
        modeHint: '新会话用这个模式启动',
        modeBroken: '（不可用）',
        modeDefault: '默认',
        modePrompt: '下个会话模式：{name}（agentPreset: "{id}"）。请在调用 session_handoff 时把 agentPreset 设为 "{id}"。',
        model: '下个会话模型',
        modelInherit: '继承当前模型',
        modelHint: '新会话用这个模型启动',
        modelNone: '暂无可用模型',
        modelPrompt: '下个会话模型：{model}。请在调用 session_handoff 时把 model 设为 "{model}"。',
        threshold: '建议阈值',
        step1: '写入交接文档',
        step2: '开启新会话',
        step3: '自动继续工作',
        later: '稍后',
        now: '现在交接',
        early: '提前交接',
        handoff: '交接中…',
        done: '已交接',
        doneDesc: '本会话已完成交接，新会话已就绪。',
        openNew: '打开新会话',
        autoOpened: '已自动切换到新会话',
        sent: '已发送交接指令',
        noData: '等待会话数据…',
        open: '查看',
        close: '关闭',
        aria: '会话交接状态',
        note: '点击后会发送一条交接指令；模型会先判断当前是否处于可安全停下的检查点。',
        unavailable: '当前会话不可输入，无法发起交接。',
        handoffPrompt: '当前会话压力等级：{level}（上下文 {pct}，{turn} 轮，{step} 步）。请现在执行会话交接：先判断当前是否处于可安全停下的检查点；如果是，就写一份完整交接文档并调用 session_handoff 开启新会话；如果不是，请说明还差哪一步，完成后再交接。',
        promptTitle: '交接提示词',
        promptEdit: '编辑',
        promptCollapse: '收起',
        promptHint: '可用占位符：{level} 当前等级、{pct} 上下文占比、{turn} 轮数、{step} 步数。留空则用默认文案。',
        promptSourceDefault: '当前使用内置默认文案，点「编辑」可以改。',
        promptSourceCustom: '当前使用你自定义的文案（只保存在这台设备）。',
        promptSourceConfig: '当前使用插件配置里的文案，点「编辑」可在这台设备上覆盖。',
        promptSave: '保存',
        promptReset: '恢复默认',
        turnsEnabled: '启用轮数压力信号',
        turnsDisabled: '仅显示；不参与压力等级',
        thresholdTitle: '阈值设置',
        thresholdWatch: '观察',
        thresholdSoft: '建议',
        thresholdUrgent: '紧急',
        thresholdAdvanced: '高级设置',
        thresholdScope: '编辑范围',
        thresholdScopeSession: '仅本会话',
        thresholdScopeGlobal: '全局',
        thresholdScopeHint: '切换范围只切换编辑对象；各范围的草稿会保留，保存后才生效。',
        thresholdSessionUnavailable: '本会话阈值暂不可用。下方显示全局设置。',
        thresholdSessionNoPermission: '没有本会话的阈值命令权限。下方显示全局设置。',
        thresholdSessionStorageUnavailable: '本会话阈值存储不可用',
        thresholdGlobalUnavailable: '当前没有全局设置读取权限。',
        thresholdSessionHint: '覆盖仅绑定当前会话 ID；后续全局更改不会影响它，交接或分叉出的新会话不会自动继承，需在新会话重新设置。',
        thresholdGlobalHint: '全局保存会影响所有跟随全局的会话。',
        thresholdSourceSession: '本会话当前使用：本会话覆盖。',
        thresholdSourceGlobal: '本会话当前使用：跟随全局。',
        thresholdGlobalCovered: '本会话仍使用自己的覆盖值；全局保存不会改变本会话的压力状态。',
        thresholdRestore: '恢复跟随全局…',
        thresholdRestoreCancel: '取消恢复',
        thresholdRestorePending: '待保存：移除本会话覆盖并跟随最新全局值。保存前仍使用当前阈值；取消可保留原草稿。',
        thresholdRestoreSave: '保存：跟随全局',
        thresholdRestored: '已恢复跟随全局。',
        thresholdOtherDraft: '另一范围有未保存草稿。切换回去可继续编辑。',
        thresholdSave: '保存阈值',
        thresholdSaving: '正在保存…',
        thresholdSaved: '阈值已保存',
        thresholdLoading: '正在读取阈值…',
        thresholdReload: '重新载入',
        thresholdDiscard: '放弃草稿并重新载入',
        thresholdReadonly: '此配置为只读。',
        thresholdUnavailable: '无法读取阈值设置。',
        thresholdStale: '配置已在别处更改。草稿已保留，请重新载入后再保存。',
        thresholdConflict: '未保存：配置已更改。草稿已保留，请重新载入。',
        thresholdReloadFailed: '重新载入失败，草稿已保留。',
        thresholdAdvancedError: '高级设置中有无效的阈值。',
        thresholdFailed: '保存失败，草稿已保留。',
        thresholdCountError: '请输入非负安全整数。',
        thresholdPercentError: '请输入 0 到 100 之间的有限百分数。',
        thresholdPrecisionError: '无法准确保存此数值，请减少有效数字或调整数值。',
        thresholdOrderError: '观察 ≤ 建议 ≤ 紧急',
        contextTokens: '上下文 tokens',
        contextRaw: '原始占比',
        contextEffective: '有效占比（含冷缓存放大）',
        contextTokenSignal: 'token 压力',
        cacheHit: '上次请求缓存命中',
        coldCacheBoost: '冷缓存放大系数',
        coldCacheHint: '有效占比 = 原始占比 × (1 + 系数 × (1 − 缓存命中率))；上下文等级取有效占比与 token 压力中的较高值。',
        thresholdBoostError: '请输入 0 到 4 之间的有限数值。',
      },
      en: {
        title: 'Session handoff',
        subtitle: 'A health check for long conversations',
        health: 'Healthy',
        watch: 'Watch',
        recommended: 'Handoff recommended',
        urgent: 'Handoff soon',
        healthDesc: 'This conversation is still young. Keep working.',
        watchDesc: 'Context is growing. Keep the next clean checkpoint in mind.',
        recommendedDesc: 'A good moment to hand off at the next checkpoint, before details start slipping.',
        urgentDesc: 'Context is heavy. Wrap up the current atomic step and hand off soon.',
        context: 'Context',
        turns: 'Turns',
        steps: 'Steps',
        mode: 'Next session mode',
        modeInherit: 'Inherit current mode',
        modeHint: 'The fresh session starts with this mode',
        modeBroken: ' (unavailable)',
        modeDefault: 'default',
        modePrompt: 'Next session mode: {name} (agentPreset: "{id}"). When calling session_handoff, set agentPreset to "{id}".',
        model: 'Next session model',
        modelInherit: 'Inherit current model',
        modelHint: 'The fresh session starts with this model',
        modelNone: 'No models available',
        modelPrompt: 'Next session model: {model}. When calling session_handoff, set model to "{model}".',
        threshold: 'Suggested at',
        step1: 'Write the handoff',
        step2: 'Open a fresh session',
        step3: 'Continue automatically',
        later: 'Later',
        now: 'Hand off now',
        early: 'Hand off early',
        handoff: 'Handing off…',
        done: 'Handed off',
        doneDesc: 'This conversation handed off and the new session is ready.',
        openNew: 'Open new session',
        autoOpened: 'Switched to the new session',
        sent: 'Handoff request sent',
        noData: 'Waiting for session data…',
        open: 'Details',
        close: 'Close',
        aria: 'Session handoff status',
        note: 'Clicking sends a handoff request. The model first checks whether this is a safe checkpoint.',
        unavailable: 'This session cannot accept input right now.',
        handoffPrompt: 'Current session pressure: {level} (context {pct}, {turn} turns, {step} steps). Please perform the session handoff now: first decide whether this is a safe checkpoint. If it is, write a complete handoff and call session_handoff to open a fresh session. If not, state exactly what remains, finish it, then hand off.',
        promptTitle: 'Handoff instruction',
        promptEdit: 'Edit',
        promptCollapse: 'Close',
        promptHint: 'Placeholders: {level}, {pct}, {turn}, {step}. Leave it empty to use the built-in wording.',
        promptSourceDefault: 'Using the built-in wording. Edit it to make the request your own.',
        promptSourceCustom: 'Using your custom wording (saved on this device only).',
        promptSourceConfig: 'Using the wording from the plugin config. Edit it to override on this device.',
        promptSave: 'Save',
        promptReset: 'Reset',
        turnsEnabled: 'Use turns as a pressure signal',
        turnsDisabled: 'Display only; excluded from pressure level',
        thresholdTitle: 'Threshold settings',
        thresholdWatch: 'Watch',
        thresholdSoft: 'Recommended',
        thresholdUrgent: 'Urgent',
        thresholdAdvanced: 'Advanced',
        thresholdScope: 'Edit scope',
        thresholdScopeSession: 'This session only',
        thresholdScopeGlobal: 'Global',
        thresholdScopeHint: 'Switching scope only changes what you edit. Each scope keeps its draft until you save.',
        thresholdSessionUnavailable: 'Session thresholds are unavailable. Global settings are shown below.',
        thresholdSessionNoPermission: 'No permission to run threshold commands for this session. Global settings are shown below.',
        thresholdSessionStorageUnavailable: 'Session threshold storage is unavailable',
        thresholdGlobalUnavailable: 'Global settings cannot be read here.',
        thresholdSessionHint: 'The override is bound only to this Session ID and is unaffected by later global changes. Handoff and forked Sessions do not inherit it; set thresholds again in the new Session.',
        thresholdGlobalHint: 'Global saves affect every session that follows global settings.',
        thresholdSourceSession: 'This session currently uses: session override.',
        thresholdSourceGlobal: 'This session currently uses: global settings.',
        thresholdGlobalCovered: 'This session still uses its override. A global save will not change its pressure status.',
        thresholdRestore: 'Follow global settings…',
        thresholdRestoreCancel: 'Cancel restore',
        thresholdRestorePending: 'Pending save: remove this session’s override and follow the latest global settings. Current thresholds remain active until saved; cancel keeps your draft.',
        thresholdRestoreSave: 'Save: follow global',
        thresholdRestored: 'This session now follows global settings.',
        thresholdOtherDraft: 'The other scope has an unsaved draft. Switch back to continue editing.',
        thresholdSave: 'Save thresholds',
        thresholdSaving: 'Saving…',
        thresholdSaved: 'Thresholds saved.',
        thresholdLoading: 'Loading thresholds…',
        thresholdReload: 'Reload',
        thresholdDiscard: 'Discard draft and reload',
        thresholdReadonly: 'These settings are read-only.',
        thresholdUnavailable: 'Threshold settings are unavailable.',
        thresholdStale: 'Settings changed elsewhere. Your draft is kept; reload before saving.',
        thresholdConflict: 'Not saved: settings changed. Your draft is kept; reload to continue.',
        thresholdReloadFailed: 'Reload failed. Your draft is kept.',
        thresholdAdvancedError: 'Check the invalid values in Advanced.',
        thresholdFailed: 'Save failed. Your draft is kept.',
        thresholdCountError: 'Enter a non-negative safe integer.',
        thresholdPercentError: 'Enter a finite percentage from 0 to 100.',
        thresholdPrecisionError: 'This value cannot be stored exactly. Use fewer digits or a different value.',
        thresholdOrderError: 'Watch ≤ recommended ≤ urgent',
        contextTokens: 'Context tokens',
        contextRaw: 'Raw ratio',
        contextEffective: 'Effective ratio (cold-cache boost)',
        contextTokenSignal: 'Token pressure',
        cacheHit: 'Last request cache hit',
        coldCacheBoost: 'Cold-cache boost coefficient',
        coldCacheHint: 'Effective ratio = raw ratio × (1 + coefficient × (1 − cache hit)); context pressure uses the higher of effective-ratio and token pressure.',
        thresholdBoostError: 'Enter a finite value from 0 to 4.',
      },
    }

    // Level colors must stay readable on both themes. Do not use
    // --dsw-alias-brand-primary here: in the DSH palette it maps to
    // neutral-bluish-1000 (near black), so the "watch" dot rendered black.
    // --dsw-static-blue-500 is a raw palette color and is re-declared per theme.
    const LEVEL_COLOR = {
      low: 'var(--dsw-alias-state-success-primary, #16a34a)',
      watch: 'var(--dsw-static-blue-500, #3b82f6)',
      recommended: 'var(--dsw-alias-state-warn-primary, #d97706)',
      urgent: 'var(--dsw-alias-state-error-primary, #dc2626)',
    }

    const LEVEL_RANK = { low: 0, watch: 1, recommended: 2, urgent: 3 }

    // Module-level so returning to the old Session does not bounce the user
    // into the new one again (the component remounts when the view changes).
    const autoOpenedSessions = new Set()

    // The customised "hand off now" instruction is a Client-side preference, so
    // it lives in this browser rather than in the Host config. A Host config
    // value (`handoffPrompt`) still acts as the default every device starts
    // from; saving an empty editor clears the local override.
    const PROMPT_STORAGE_KEY = 'dsh-handoff-session.handoffPrompt'
    const PROMPT_MAX_CHARS = 4000

    function readStoredPrompt() {
      try {
        const api = globalThis.localStorage
        if (api === undefined || api === null) return ''
        const value = api.getItem(PROMPT_STORAGE_KEY)
        return typeof value === 'string' ? value : ''
      } catch {
        return ''
      }
    }

    function writeStoredPrompt(value) {
      try {
        const api = globalThis.localStorage
        if (api === undefined || api === null) return
        if (value === '') api.removeItem(PROMPT_STORAGE_KEY)
        else api.setItem(PROMPT_STORAGE_KEY, value)
      } catch {
        // A refused storage write must not break the button; the current
        // React state still carries the wording for this Session.
      }
    }

    function levelOf(value, watch, soft, urgent) {
      if (value >= urgent) return 'urgent'
      if (value >= soft) return 'recommended'
      if (value >= watch) return 'watch'
      return 'low'
    }

    function pct(value) {
      return `${Math.round(value * 100)}%`
    }

    const METRICS = ['turns', 'steps', 'context']
    const THRESHOLD_GROUPS = [...METRICS, 'contextTokens']
    const TIERS = ['Watch', 'Soft', 'Urgent']
    // Only newly added fields are defaulted on legacy GLOBAL snapshots. A
    // version-1 session descriptor must supply the complete effective contract.
    const LEGACY_ADDITIONS = { contextTokensWatch: 48000, contextTokensSoft: 100000, contextTokensUrgent: 160000, coldCacheBoost: 0.5 }
    // Compare confirmations across global/session IO in this page without
    // interpreting opaque Session revisions or depending on wall-clock ticks.
    let thresholdConfirmation = 0

    // Shift the shortest decimal representation, so 0.29 is shown as 29,
    // not 28.999999999999996. Do not round fractional percentage thresholds.
    function shiftDecimal(value, places) {
      const [mantissa, exponent = '0'] = String(value).split('e')
      return Number(`${mantissa}e${Number(exponent) + places}`)
    }

    // Compare decimal text without silently rounding it to a nearby JS number.
    // Leading or trailing zeros and exponent notation do not change the value.
    function decimalKey(text) {
      const [coefficient, exponent = '0'] = text.toLowerCase().split('e')
      const [whole, fraction = ''] = coefficient.split('.')
      const digits = (whole + fraction).replace(/^0+/, '')
      if (!digits) return '0'
      const significant = digits.replace(/0+$/, '')
      return `${significant}e${Number(exponent) - fraction.length + digits.length - significant.length}`
    }

    function thresholdText(id, value) {
      return String(id === 'context' ? shiftDecimal(value, 2) : value)
    }

    // A form always starts from a resolved namespace view, never localStorage,
    // the provider's raw user layer, or hard-coded plugin defaults.
    function thresholdRow(row, ns, legacy = true) {
      if (row?.ns !== ns || !Number.isSafeInteger(row.revision) || row.revision < 0) throw new Error('invalid settings revision')
      const values = {}
      for (const id of THRESHOLD_GROUPS) {
        for (const tier of TIERS) {
          const key = id + tier
          const n = row.value?.[key] === undefined && legacy ? LEGACY_ADDITIONS[key] : row.value?.[key]
          if (!(id === 'context' ? Number.isFinite(n) && n >= 0 && n <= 1 : Number.isSafeInteger(n) && n >= 0)) {
            throw new Error(`invalid threshold: ${key}`)
          }
          values[key] = n
        }
        if (values[id + 'Watch'] > values[id + 'Soft'] || values[id + 'Soft'] > values[id + 'Urgent']) throw new Error(`invalid threshold order: ${id}`)
      }
      const turnsEnabled = row.value?.turnsEnabled
      if (typeof turnsEnabled !== 'boolean' && !(legacy && turnsEnabled === undefined)) throw new Error('invalid threshold: turnsEnabled')
      values.turnsEnabled = turnsEnabled ?? true
      const boost = row.value?.coldCacheBoost === undefined && legacy ? LEGACY_ADDITIONS.coldCacheBoost : row.value?.coldCacheBoost
      if (!Number.isFinite(boost) || boost < 0 || boost > 4) throw new Error('invalid threshold: coldCacheBoost')
      values.coldCacheBoost = boost
      return { revision: row.revision, values }
    }

    const sessionTarget = (ns, sessionId) => JSON.stringify([ns, sessionId])

    function sessionThresholdRow(descriptor, target) {
      const [ns, sessionId] = JSON.parse(target)
      if (descriptor?.version !== 1 || descriptor.available !== true || descriptor.ns !== ns || descriptor.sessionId !== sessionId ||
          !['global', 'session'].includes(descriptor.source) || typeof descriptor.revision !== 'string' || !descriptor.revision) {
        throw new Error(typeof descriptor?.reason === 'string' ? descriptor.reason : 'session thresholds unavailable')
      }
      const row = thresholdRow({ ns, revision: 0, value: descriptor.effective }, ns, false)
      return { ...row, ns: target, settingsNs: ns, sessionId, source: descriptor.source, revision: descriptor.revision,
        globalRevision: descriptor.globalRevision }
    }

    function thresholdForm(base, edits) {
      const errors = {}, patch = {}, fields = {}
      if (!base) return { fields, errors, patch }
      for (const id of THRESHOLD_GROUPS) {
        const percent = id === 'context'
        const values = {}
        for (const tier of TIERS) {
          const key = id + tier
          const original = base.values[key]
          const text = fields[key] = edits[key] ?? thresholdText(id, original)
          if (edits[key] === undefined) {
            values[tier] = original
            continue
          }
          const input = text.trim()
          const n = Number(input)
          const valid = percent
            ? /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input) && Number.isFinite(n) && n <= 100
            : /^\d+$/.test(input) && Number.isSafeInteger(n)
          if (!valid) {
            errors[key] = percent ? 'thresholdPercentError' : 'thresholdCountError'
            continue
          }
          const stored = percent ? shiftDecimal(n, -2) : n
          if (percent && decimalKey(input) !== decimalKey(thresholdText(id, stored))) {
            errors[key] = 'thresholdPrecisionError'
            continue
          }
          values[tier] = stored
          if (stored !== original) patch[key] = stored
        }
        for (const [lower, upper] of [['Watch', 'Soft'], ['Soft', 'Urgent']]) {
          if (values[lower] > values[upper]) {
            errors[id + lower] = errors[id + upper] = 'thresholdOrderError'
          }
        }
      }
      fields.turnsEnabled = edits.turnsEnabled ?? base.values.turnsEnabled
      if (fields.turnsEnabled !== base.values.turnsEnabled) patch.turnsEnabled = fields.turnsEnabled
      fields.coldCacheBoost = edits.coldCacheBoost ?? String(base.values.coldCacheBoost)
      if (edits.coldCacheBoost !== undefined) {
        const input = fields.coldCacheBoost.trim(), n = Number(input)
        if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input) || !Number.isFinite(n) || n < 0 || n > 4) errors.coldCacheBoost = 'thresholdBoostError'
        else if (decimalKey(input) !== decimalKey(String(n))) errors.coldCacheBoost = 'thresholdPrecisionError'
        else if (n !== base.values.coldCacheBoost) patch.coldCacheBoost = n
      }
      return { fields, errors, patch }
    }

    function withThresholds(view, row) {
      if (!row || !Array.isArray(view?.metrics) || !view.metrics.length) return view
      const ratio = Math.max(0, Number(view.ratio) || 0)
      const tokenCount = Math.max(0, Number(view.tokenCount ?? view.lastInputTokens) || 0)
      const cacheHit = tokenCount > 0 ? Math.max(0, Math.min(1, Number(view.cacheHit ?? 1) || 0)) : 1
      const effectiveRatio = ratio * (1 + row.values.coldCacheBoost * (1 - cacheHit))
      const ratioLevel = levelOf(effectiveRatio, row.values.contextWatch, row.values.contextSoft, row.values.contextUrgent)
      const tokenLevel = levelOf(tokenCount, row.values.contextTokensWatch, row.values.contextTokensSoft, row.values.contextTokensUrgent)
      const contextLevel = LEVEL_RANK[ratioLevel] >= LEVEL_RANK[tokenLevel] ? ratioLevel : tokenLevel
      let level = 'low'
      const metrics = view.metrics.map((metric) => {
        const id = metric.id
        if (!METRICS.includes(id)) return metric
        const watch = row.values[id + 'Watch'], soft = row.values[id + 'Soft'], urgent = row.values[id + 'Urgent']
        const current = id === 'context' ? contextLevel : levelOf(metric.value, watch, soft, urgent)
        const enabled = id !== 'turns' || row.values.turnsEnabled !== false
        if (enabled && LEVEL_RANK[current] > LEVEL_RANK[level]) level = current
        return { ...metric, value: id === 'context' ? ratio : metric.value, watch, soft, urgent, enabled, level: enabled ? current : 'low' }
      })
      return { ...view, metrics, level, ratio, effectiveRatio, tokenCount, cacheHit, ratioLevel, tokenLevel,
        contextTokensWatch: row.values.contextTokensWatch, contextTokensSoft: row.values.contextTokensSoft,
        contextTokensUrgent: row.values.contextTokensUrgent, coldCacheBoost: row.values.coldCacheBoost }
    }

    // Keep ordinary readings compact, but never round across a displayed tier.
    function metricPercent(value, metric) {
      const exact = shiftDecimal(value, 2)
      const short = Number(exact.toFixed(3))
      const ratio = shiftDecimal(short, -2)
      const crosses = [metric.watch, metric.soft, metric.urgent].some(n => Number.isFinite(n) && (value >= n) !== (ratio >= n))
      return `${crosses ? exact : short}%`
    }

    function metricValue(id, metric, view) {
      const value = Number(metric.value ?? (id === 'context' ? view.ratio : 0)) || 0
      const soft = Number(metric.soft) || 0
      return {
        value,
        display: id === 'context' ? metricPercent(value, metric) : String(value),
        soft,
        urgent: Number.isFinite(metric.urgent) ? metric.urgent : 1,
        softDisplay: thresholdText(id, soft) + (id === 'context' ? '%' : ''),
      }
    }

    function levelLabel(t, level) {
      if (level === 'urgent') return t('urgent')
      if (level === 'recommended') return t('recommended')
      if (level === 'watch') return t('watch')
      return t('health')
    }

    function levelDesc(t, level) {
      if (level === 'urgent') return t('urgentDesc')
      if (level === 'recommended') return t('recommendedDesc')
      if (level === 'watch') return t('watchDesc')
      return t('healthDesc')
    }

    function MetricBar({ id, metric, view, t }) {
      const info = metricValue(id, metric, view)
      const scale = n => info.urgent === 0 ? 1 : Math.max(0, Math.min(1, n / info.urgent))
      const tokenScale = value => view.contextTokensUrgent === 0 ? 1 : Math.max(0, Math.min(1, value / (view.contextTokensUrgent || 1)))
      const ratioProgress = scale(Number(view.effectiveRatio ?? info.value)), tokenProgress = tokenScale(Number(view.tokenCount) || 0)
      const tokenDominates = id === 'context' && (LEVEL_RANK[view.tokenLevel] > LEVEL_RANK[view.ratioLevel] ||
        view.tokenLevel === view.ratioLevel && tokenProgress > ratioProgress)
      // Match the marker to the pressure signal that drives the context level;
      // token Soft must not appear below a ratio-only Soft marker.
      const ratio = id === 'context' ? tokenDominates ? tokenProgress : ratioProgress : scale(info.value)
      const softRatio = tokenDominates ? tokenScale(Number(view.contextTokensSoft) || 0) : scale(info.soft)
      const markerDisplay = tokenDominates ? `${view.contextTokensSoft} tokens` : info.softDisplay
      const color = metric.enabled === false ? 'var(--dsw-alias-label-secondary, #64748b)' : LEVEL_COLOR[metric.level] ?? LEVEL_COLOR.low
      const label = id === 'turns' ? t('turns') : id === 'steps' ? t('steps') : t('context')
      return h(
        'div',
        { className: 'dsh-handoff-metric' },
        h(
          'div',
          { className: 'dsh-handoff-metric-head' },
          h('span', { className: 'dsh-handoff-metric-label' }, label,
            id === 'turns' && metric.enabled === false ? h('small', { className: 'dsh-handoff-metric-disabled' }, ` · ${t('turnsDisabled')}`) : null),
          h(
            'span',
            { className: 'dsh-handoff-metric-value' },
            h('strong', null, info.display),
            h('span', { className: 'dsh-handoff-metric-soft' }, ` / ${info.softDisplay}`),
          ),
        ),
        h(
          'div',
          { className: 'dsh-handoff-track' },
          h('span', {
            className: 'dsh-handoff-fill',
            style: { width: `${Math.round(ratio * 100)}%`, background: color },
          }),
          h('span', {
            className: 'dsh-handoff-marker',
            style: { left: `${Math.round(softRatio * 100)}%` },
            title: `${t('threshold')} ${markerDisplay}`,
          }),
        ),
        id === 'context' && h('div', { className: 'dsh-handoff-context-detail' },
          h('span', null, `${t('contextRaw')}: ${metricPercent(Number(view.ratio) || 0, metric)}`),
          h('span', null, `${t('contextEffective')}: ${metricPercent(Number(view.effectiveRatio ?? view.ratio) || 0, metric)} · ${levelLabel(t, view.ratioLevel ?? metric.level)}`),
          h('span', { style: { color: LEVEL_COLOR[view.tokenLevel] ?? color } }, `${t('contextTokens')}: ${Number(view.tokenCount ?? view.lastInputTokens) || 0} / ${view.contextTokensSoft ?? LEGACY_ADDITIONS.contextTokensSoft} · ${t('contextTokenSignal')}: ${levelLabel(t, view.tokenLevel ?? 'low')}`),
          h('span', null, `${t('cacheHit')}: ${pct(Number(view.cacheHit ?? 1))} · ${t('coldCacheBoost')}: ${view.coldCacheBoost ?? LEGACY_ADDITIONS.coldCacheBoost}`),
        ),
      )
    }

    // One live view per namespace per page. All mounted strips see a write
    // answer immediately; another browser sees the forwarded Host invalidation.
    function createThresholdAccess(ctx) {
      const latest = new Map(), listeners = new Map()
      let epoch = 0 // revisions are comparable only within one Host connection
      const controller = () => serviceOf(ctx, 'remote.settings') ?? serviceOf(ctx, 'remote')?.settings
      let offChange
      function refresh(ns) {
        if (listeners.has(ns)) void read(ns).catch(() => {})
      }
      function watchChanges() {
        if (!offChange) {
          try { offChange = serviceOf(ctx, 'remote')?.$on?.('settings/document-updated', refresh) } catch {}
        }
      }
      function unwrap(result) {
        if (result?.ok === true) return result.value
        throw result?.error ?? new Error('settings unavailable')
      }
      function accept(ns, row, writable, started) {
        if (started !== epoch) throw new Error('connection reset')
        const prev = latest.get(ns)
        if (prev && prev.revision > row.revision) return prev // late describe before a newer write
        const next = { ...row, ns, writable, epoch, confirmedOrder: ++thresholdConfirmation }
        latest.set(ns, next)
        for (const listener of listeners.get(ns) ?? []) listener(next)
        return next
      }
      async function read(ns) {
        watchChanges() // optional Remote services may have mounted since plugin startup
        const started = epoch, api = controller()
        const document = unwrap(await api?.describe?.())
        const row = thresholdRow(document.namespaces?.find(entry => entry.ns === ns), ns)
        return accept(ns, row, document.writable === true && typeof api.update === 'function', started)
      }
      async function update(ns, patch, revision) {
        const started = epoch
        const row = thresholdRow(unwrap(await controller().update(ns, patch, revision)), ns)
        return accept(ns, row, latest.get(ns)?.writable === true, started)
      }
      function subscribe(ns, listener) {
        const set = listeners.get(ns) ?? new Set()
        listeners.set(ns, set)
        set.add(listener)
        return () => {
          set.delete(listener)
          if (!set.size) listeners.delete(ns)
        }
      }
      ctx.effect(() => {
        watchChanges()
        let offReset
        try {
          offReset = ctx.on?.('connection/reset', () => {
            epoch++
            offChange?.(); offChange = undefined; watchChanges()
            latest.clear()
            for (const [ns, set] of listeners) {
              for (const listener of set) listener(null)
              refresh(ns)
            }
          })
        } catch {}
        return () => { offChange?.(); offReset?.() }
      }, 'session-handoff threshold invalidations')
      return { cached: ns => latest.get(ns), connectionEpoch: () => epoch, read, update, subscribe }
    }

    // Session revisions are opaque CAS tokens. Order replies by request and
    // connection generation, never by comparing token strings.
    function createSessionThresholdAccess(ctx) {
      const latest = new Map(), listeners = new Map(), requests = new Map()
      let epoch = 0, offChange
      const controller = () => serviceOf(ctx, 'remote.commands') ?? serviceOf(ctx, 'remote')?.commands
      function state(target) {
        if (!requests.has(target)) requests.set(target, { generation: 0, seq: 0, accepted: 0 })
        return requests.get(target)
      }
      function accept(target, row, started) {
        if (started !== epoch) throw new Error('connection reset')
        const prev = latest.get(target)
        const unchanged = prev?.epoch === epoch && prev.revision === row.revision && prev.globalRevision === row.globalRevision
        const next = { ...row, writable: typeof controller()?.execute === 'function', epoch,
          confirmedOrder: unchanged ? prev.confirmedOrder : ++thresholdConfirmation }
        latest.set(target, next)
        for (const listener of listeners.get(target) ?? []) listener(next)
        return next
      }
      function refresh(target) {
        if (listeners.has(target)) {
          const pending = state(target)
          pending.generation++ // invalidate reads started before the observed projection/event
          pending.refresh = read(target).catch(() => null)
        }
      }
      function watchChanges() {
        if (offChange) return
        try {
          offChange = serviceOf(ctx, 'remote')?.$on?.('settings/document-updated', ns => {
            for (const target of listeners.keys()) if (JSON.parse(target)[0] === ns) refresh(target)
          })
        } catch {}
      }
      async function invoke(target, payload) {
        const [, sessionId] = JSON.parse(target)
        const response = await controller()?.execute?.(sessionId, `/session-handoff-thresholds ${JSON.stringify(payload)}`, [])
        if (response?.ok !== true) throw response?.error ?? new Error('session thresholds unavailable')
        const reply = response.value
        let data
        try { data = JSON.parse(reply?.result?.text) } catch { throw new Error('session thresholds unavailable') }
        if (reply.result.kind !== 'success' || data?.ok !== true) {
          const error = new Error(typeof data?.message === 'string' ? safeDiagnostic(data.message) : 'session thresholds unavailable')
          error.code = `session-thresholds/${data?.code ?? 'unavailable'}`
          throw error
        }
        return sessionThresholdRow(data, target)
      }
      async function read(target) {
        watchChanges()
        const started = epoch, pending = state(target), generation = pending.generation, seq = ++pending.seq
        const row = await invoke(target, { action: 'describe' })
        if (started !== epoch) throw new Error('connection reset')
        if (generation !== pending.generation || seq < pending.accepted) {
          if (latest.has(target)) return latest.get(target)
          throw new Error('superseded threshold response')
        }
        pending.accepted = seq
        return accept(target, row, started)
      }
      async function write(target, payload) {
        const started = epoch, pending = state(target)
        const generation = ++pending.generation, seq = ++pending.seq
        pending.refresh = null
        const row = await invoke(target, payload)
        if (started !== epoch) throw new Error('connection reset')
        if (generation !== pending.generation || seq < pending.accepted) {
          // command/done can refresh the projection before the write reply.
          // Reuse that read only if it confirms this exact committed revision;
          // never publish a late reply over a different edit or a new connection.
          const observed = pending.generation
          const confirmed = observed === generation ? latest.get(target) : await pending.refresh
          const current = latest.get(target)
          if (started === epoch && observed === pending.generation &&
              confirmed?.revision === row.revision && current?.revision === row.revision) return current
          const error = new Error('superseded threshold write; reload before saving')
          error.code = 'session-thresholds/conflict'
          throw error
        }
        pending.accepted = seq
        return accept(target, row, started)
      }
      function subscribe(target, listener) {
        const set = listeners.get(target) ?? new Set()
        listeners.set(target, set); set.add(listener)
        return () => { set.delete(listener); if (!set.size) listeners.delete(target) }
      }
      ctx.effect(() => {
        watchChanges()
        let offReset
        try {
          offReset = ctx.on?.('connection/reset', () => {
            epoch++; latest.clear(); requests.clear()
            offChange?.(); offChange = undefined; watchChanges()
            for (const [target, set] of listeners) {
              for (const listener of set) listener(null)
              refresh(target)
            }
          })
        } catch {}
        return () => { offChange?.(); offReset?.() }
      }, 'session-handoff session threshold invalidations')
      return { cached: target => latest.get(target), read, refresh, subscribe,
        update: (target, patch, revision, base) => write(target, { action: 'set', expectedRevision: revision, values: { ...base.values, ...patch } }),
        clear: (target, revision) => write(target, { action: 'clear', expectedRevision: revision }),
      }
    }

    const cleanEditor = (base = null) => ({ base, edits: {}, note: '', detail: '', loading: false, saving: false })
    const sameVersion = (a, b) => !!a && !!b && a.epoch === b.epoch && a.revision === b.revision
    const errorDetail = e => typeof e?.message === 'string' ? e.message.replace(/\s+/g, ' ').trim().slice(0, 240) : ''
    // Host diagnostics are useful for storage failures, but must not leak a
    // machine-specific absolute path or control characters into the UI.
    function safeDiagnostic(value) {
      const backslash = String.fromCharCode(92)
      let text = ''
      for (const character of String(value ?? '')) {
        const code = character.charCodeAt(0)
        text += code < 32 || code === 127 ? ' ' : character
      }
      const drivePath = text.search(/[A-Z]:[/\\]/i)
      const slashPath = text.indexOf('/')
      const backslashPath = text.indexOf(backslash)
      const starts = [drivePath, slashPath, backslashPath].filter(index => index >= 0)
      if (starts.length) text = text.slice(0, Math.min(...starts)) + '[path]'
      while (text.includes('  ')) text = text.replace('  ', ' ')
      return text.trim().slice(0, 180)
    }

    function useThresholdEditor(io, ns, open, canUpdate) {
      const [live, setLive] = React.useState(null)
      // Keep drafts by target: changing scope or session never rebases a draft
      // or lets the previous target's controls write into the new session.
      const [editors, setEditors] = React.useState(new Map())
      const actions = React.useRef(null)
      const editor = editors.get(ns) ?? null
      const hasDraft = value => !!value && (value.clear || Object.keys(value.edits).length !== 0)
      function setEditor(update) {
        setEditors(previous => {
          const old = previous.get(ns) ?? null
          const next = typeof update === 'function' ? update(old) : update
          if (next === old) return previous
          return new Map(previous).set(ns, next)
        })
      }
      React.useEffect(() => {
        setLive(io.cached(ns) ?? null)
        setEditor(old => old?.loading || old?.saving ? { ...old, loading: false, saving: false } : old)
        if (!ns) return undefined
        let alive = true, reading = false, saving = false, generation = 0
        const off = io.subscribe(ns, (next) => {
          setLive(next)
          if (!next) {
            // A connection reset invalidates every old CAS token. Preserve all
            // edits and pending clear operations until a successful reload.
            generation++; reading = saving = false
            setEditor(old => hasDraft(old)
              ? { ...old, loading: false, saving: false, note: '', detail: '' } : cleanEditor())
          } else {
            setEditor(old => old && !old.loading && !old.saving && !hasDraft(old)
              ? { ...cleanEditor(next), note: sameVersion(old.base, next) ? old.note : '' } : old)
          }
        })
        async function reload(discard = false) {
          if (reading || saving) return
          const started = generation
          reading = true
          // Keep an existing draft until the replacement read succeeds.
          setEditor(old => ({ ...(old ?? cleanEditor()), loading: true }))
          try {
            const next = await io.read(ns)
            if (alive && started === generation) setEditor(old => !discard && hasDraft(old)
              ? { ...old, loading: false } : cleanEditor(next))
          } catch (error) {
            if (alive && started === generation) setEditor(old => ({ ...old, loading: false,
              note: old.base ? 'thresholdReloadFailed' : 'thresholdUnavailable', detail: errorDetail(error) }))
          } finally { if (started === generation) reading = false }
        }
        async function save(base, patch, clear) {
          const current = io.cached(ns)
          if (saving || reading || !current?.writable || !sameVersion(base, current)) return
          const started = generation
          saving = true
          setEditor(old => ({ ...old, saving: true, note: '', detail: '' }))
          try {
            const next = clear ? await io.clear(ns, base.revision) : await io.update(ns, patch, base.revision, base)
            if (alive && started === generation) setEditor({ ...cleanEditor(next), note: clear ? 'thresholdRestored' : 'thresholdSaved' })
          } catch (error) {
            if (!alive || started !== generation) return
            const note = typeof error?.code === 'string' && error.code.endsWith('/conflict') ? 'thresholdConflict' : 'thresholdFailed'
            setEditor(old => ({ ...old, saving: false, note, conflict: note === 'thresholdConflict', detail: errorDetail(error) }))
            if (note === 'thresholdConflict') void io.read(ns).catch(() => {})
          } finally { if (started === generation) saving = false }
        }
        actions.current = { ns, reload, save }
        return () => { alive = false; actions.current = null; off() }
      }, [io, ns])
      // Collapsing the editor or popover never discards the original version
      // of an edited form. Only a successful explicit Reload may replace it.
      React.useEffect(() => {
        if (open && actions.current?.ns === ns) void actions.current.reload()
      }, [io, ns, open])
      const base = editor?.base?.ns === ns ? editor.base : null
      const edits = editor?.edits ?? {}
      const form = thresholdForm(base, edits)
      const dirty = !!hasDraft(editor)
      function change(key, value) {
        setEditor(old => {
          if (!old?.base || old.saving || old.loading || old.clear) return old
          const next = { ...old.edits, [key]: value }
          const id = THRESHOLD_GROUPS.find(id => TIERS.some(tier => key === id + tier))
          if (key === 'turnsEnabled' ? value === old.base.values.turnsEnabled : value === thresholdText(id, old.base.values[key])) delete next[key]
          const latest = io.cached(ns)
          if (!Object.keys(next).length && latest && (!old.conflict || !sameVersion(old.base, latest))) return cleanEditor(latest)
          return { ...old, edits: next, note: old.note === 'thresholdConflict' ? old.note : '', detail: '' }
        })
      }
      const confirmed = live?.ns === ns ? live : null
      const stale = dirty && (editor.conflict || !sameVersion(base, confirmed))
      const writable = canUpdate && confirmed?.writable === true
      const canSave = !!base && writable && !stale && (editor?.clear || !Object.keys(form.errors).length && !!Object.keys(form.patch).length)
      return {
        ...editor, ...form, base, live: confirmed, dirty, change, writable, stale, canSave,
        restore: () => setEditor(old => old?.base && !old.saving && !old.loading
          ? { ...old, clear: !old.clear, note: '', detail: '' } : old),
        reload: () => actions.current?.ns === ns && actions.current.reload(true),
        save: () => canSave && actions.current?.ns === ns && actions.current.save(base, form.patch, editor?.clear === true),
      }
    }

    function ThresholdEditor({ state, t }) {
      const [advanced, setAdvanced] = React.useState(false)
      const groupId = React.useId()
      const busy = state.saving || state.loading
      const disabled = busy || !state.writable || state.clear
      function field(id, tier) {
        const key = id + tier, error = state.errors[key]
        const tierName = t('threshold' + tier)
        const label = `${t(id)} · ${tierName}${id === 'context' ? ' (%)' : ''}`
        return h('label', { key, className: 'dsh-handoff-threshold-field' },
          h('span', null, tierName),
          h('input', {
            type: 'text', inputMode: id === 'context' ? 'decimal' : 'numeric',
            name: key, value: state.fields[key], disabled, 'aria-label': label,
            'aria-invalid': Boolean(error), 'aria-describedby': error ? `${groupId}-${key}` : undefined,
            onChange: event => state.change(key, event.target.value),
          }),
          error && h('small', { id: `${groupId}-${key}`, className: 'dsh-handoff-field-error' }, t(error)),
        )
      }
      const notice = state.saving ? 'thresholdSaving' : state.loading ? 'thresholdLoading' :
        state.note || (state.stale ? 'thresholdStale' : !state.base ? 'thresholdUnavailable' : !state.writable ? 'thresholdReadonly' : '')
      const hiddenErrors = !state.clear && !advanced && Object.keys(state.errors).some(key =>
        THRESHOLD_GROUPS.some(id => key === id + 'Watch' || key === id + 'Urgent'))
      return h('div', { className: 'dsh-handoff-threshold-editor' },
        state.base && h('button', { type: 'button', className: 'dsh-handoff-link', 'aria-expanded': advanced,
          onClick: () => setAdvanced(!advanced) }, t('thresholdAdvanced')),
        state.base && h('label', { className: 'dsh-handoff-turns-toggle' },
          h('input', { type: 'checkbox', name: 'turnsEnabled', checked: state.fields.turnsEnabled,
            disabled, onChange: event => state.change('turnsEnabled', event.target.checked) }),
          t('turnsEnabled')),
        state.base && h('div', { className: 'dsh-handoff-threshold-groups' }, ...THRESHOLD_GROUPS.map(id =>
          h('fieldset', { key: id }, h('legend', null, t(id) + (id === 'context' ? ' (%)' : '')),
            ...(advanced ? TIERS : ['Soft']).map(tier => field(id, tier))),
        )),
        state.base && h('label', { className: 'dsh-handoff-threshold-field' },
          h('span', null, t('coldCacheBoost')),
          h('input', { type: 'text', inputMode: 'decimal', name: 'coldCacheBoost', value: state.fields.coldCacheBoost, disabled,
            'aria-label': t('coldCacheBoost'), 'aria-invalid': Boolean(state.errors.coldCacheBoost),
            'aria-describedby': state.errors.coldCacheBoost ? `${groupId}-coldCacheBoost` : undefined,
            onChange: event => state.change('coldCacheBoost', event.target.value) }),
          state.errors.coldCacheBoost && h('small', { id: `${groupId}-coldCacheBoost`, className: 'dsh-handoff-field-error' }, t(state.errors.coldCacheBoost))),
        state.base && h('p', { className: 'dsh-handoff-threshold-note' }, t('coldCacheHint')),
        hiddenErrors && h('p', { className: 'dsh-handoff-field-error' }, t('thresholdAdvancedError')),
        state.clear && h('p', { className: 'dsh-handoff-threshold-note' }, t('thresholdRestorePending')),
        notice && h('p', { className: 'dsh-handoff-threshold-note', role: 'status' },
          t(notice), !busy && state.detail ? ` ${state.detail}` : ''),
        state.canRestore && h('button', { type: 'button', className: 'dsh-handoff-link dsh-handoff-threshold-restore',
          disabled: busy || state.stale && !state.clear, onClick: state.restore },
          t(state.clear ? 'thresholdRestoreCancel' : 'thresholdRestore')),
        h('div', { className: 'dsh-handoff-prompt-actions dsh-handoff-threshold-actions' },
          h('button', { type: 'button', className: 'dsh-handoff-link', disabled: busy, onClick: state.reload },
            t(state.dirty ? 'thresholdDiscard' : 'thresholdReload')),
          state.base && state.writable && h('button', { type: 'button', className: 'dsh-handoff-button dsh-handoff-button-secondary',
            disabled: busy || !state.canSave,
            onClick: state.save }, t(state.clear ? 'thresholdRestoreSave' : 'thresholdSave')),
        ),
      )
    }

    function HandoffStrip(props) {
      const { useProjection, inputActions, sessionId, t, getUiWorkspace, getSessions, thresholdAccess, sessionThresholdAccess } = props
      const rawProjection = useProjection(PROJECTION_KEY)
      // A reused dock can render with the previous session's projection before
      // its subscription catches up. Do not expose those controls or pressures.
      const projection = rawProjection?.sessionId !== undefined && rawProjection.sessionId !== sessionId ? null : rawProjection
      const [open, setOpen] = React.useState(false)
      const [sent, setSent] = React.useState(false)
      const [preset, setPreset] = React.useState('')
      const [model, setModel] = React.useState('')
      const [editing, setEditing] = React.useState(false)
      const [draftPrompt, setDraftPrompt] = React.useState('')
      const [customPrompt, setCustomPrompt] = React.useState(readStoredPrompt())
      const [settingsOpen, setSettingsOpen] = React.useState(false)
      const [scopeSelection, setScopeSelection] = React.useState(() => ({ sessionId, scope: 'session' }))
      // A dock may be reused for another Session. Default that target back to
      // session-only synchronously, before rendering or saving in the new one.
      const thresholdScope = scopeSelection.sessionId === sessionId ? scopeSelection.scope : 'session'
      React.useEffect(() => setScopeSelection({ sessionId, scope: 'session' }), [sessionId])
      const rootRef = React.useRef(null)
      const triggerRef = React.useRef(null), dialogRef = React.useRef(null), promptEditRef = React.useRef(null)
      const closePopover = React.useCallback(() => {
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
      }, [])
      const settingsNs = typeof projection?.settingsNs === 'string' ? projection.settingsNs : ''
      const canRead = props.useRemoteAccess?.('settings/describe') ?? true
      const canUpdate = props.useRemoteAccess?.('settings/update') ?? true
      const scoped = projection != null && Object.prototype.hasOwnProperty.call(projection, 'sessionThresholds')
      const descriptor = projection?.sessionThresholds
      // Retain a well-formed target even when its storage descriptor is unavailable,
      // so the editor can show the Host's diagnostic rather than hiding the scope.
      const sessionNs = scoped && descriptor?.version === 1 && descriptor.sessionId === sessionId &&
        descriptor.ns === settingsNs ? sessionTarget(settingsNs, sessionId) : ''
      const canSession = props.useAccess?.('commands/execute') === true
      const projectedSnapshots = React.useRef(new Map())
      const latestProjected = React.useRef(new Map())
      const projectionEpoch = thresholdAccess.connectionEpoch()
      const observedEpoch = React.useRef(projectionEpoch)
      if (observedEpoch.current !== projectionEpoch) {
        projectedSnapshots.current.clear(); latestProjected.current.clear()
        observedEpoch.current = projectionEpoch
      }
      const projectionVersion = sessionNs ? JSON.stringify([sessionNs, descriptor?.revision, projectionEpoch]) : ''
      if (!projectedSnapshots.current.has(projectionVersion)) {
        let row = null
        if (sessionNs) {
          try { row = { ...sessionThresholdRow(descriptor, sessionNs), epoch: projectionEpoch, confirmedOrder: ++thresholdConfirmation } } catch {}
        }
        // A new projection revision is authoritative too. An older cached
        // global/session read must not overwrite it while a refresh is pending.
        // Unchanged projections retain their order so write answers win at once.
        projectedSnapshots.current.set(projectionVersion, row)
        if (projectedSnapshots.current.size > 512) projectedSnapshots.current.delete(projectedSnapshots.current.keys().next().value)
        const prev = latestProjected.current.get(sessionNs)
        const olderGlobal = prev && Number.isSafeInteger(prev.globalRevision) && Number.isSafeInteger(row?.globalRevision) && row.globalRevision < prev.globalRevision
        if (row && !olderGlobal) latestProjected.current.set(sessionNs, row)
      }
      // Session scope is available only when this Session's command permission
      // is granted. Otherwise keep global settings usable and avoid a dead-end.
      const scope = scoped && canSession && sessionNs ? (canRead ? thresholdScope : 'session') : 'global'
      const globalThresholds = useThresholdEditor(thresholdAccess, canRead ? settingsNs : '', open && settingsOpen && scope === 'global', canUpdate)
      const sessionThresholds = useThresholdEditor(sessionThresholdAccess, canSession ? sessionNs : '', open && settingsOpen && scope === 'session', canSession)
      const thresholds = scope === 'session' ? sessionThresholds : globalThresholds
      const otherDraft = scope === 'session' ? globalThresholds.dirty : sessionThresholds.dirty
      React.useEffect(() => {
        // Projection revisions invalidate another window's opaque CAS token.
        // A read preserves drafts, including a staged clear.
        if (sessionNs && canSession && sessionThresholdAccess.cached(sessionNs)) sessionThresholdAccess.refresh(sessionNs)
      }, [sessionNs, canSession, sessionThresholdAccess, descriptor?.revision])
      const projectedThresholds = latestProjected.current.get(sessionNs)
      const cachedSession = sessionThresholds.live
      const cachedIsOlderGlobal = cachedSession && projectedThresholds && cachedSession.epoch === projectedThresholds.epoch &&
        Number.isSafeInteger(cachedSession.globalRevision) && Number.isSafeInteger(projectedThresholds.globalRevision) && cachedSession.globalRevision < projectedThresholds.globalRevision
      const sessionLive = cachedSession && !cachedIsOlderGlobal && (!projectedThresholds || cachedSession.epoch > projectedThresholds.epoch ||
        cachedSession.epoch === projectedThresholds.epoch && cachedSession.confirmedOrder >= projectedThresholds.confirmedOrder)
        ? cachedSession : projectedThresholds
      const source = sessionLive?.source ?? descriptor?.source
      const editorState = { ...thresholds, canRestore: scope === 'session' && source === 'session' && thresholds.writable }
      React.useEffect(() => {
        if (open) dialogRef.current?.focus({ preventScroll: true })
        else setSettingsOpen(false)
      }, [open])
      const globalLive = globalThresholds.live
      // Global settings revisions are numeric within one connection. The
      // Session descriptor's CAS revision is opaque; use its explicit global
      // revision instead so late older describes/projections cannot win simply
      // because they arrived last. Older Hosts without that field use observed
      // confirmations, but unchanged/previously seen projections retain order.
      const globalIsNewer = globalLive && (!sessionLive ? true : globalLive.epoch !== sessionLive.epoch
        ? globalLive.epoch > sessionLive.epoch
        : Number.isSafeInteger(sessionLive.globalRevision) && Number.isSafeInteger(globalLive.revision) && sessionLive.globalRevision !== globalLive.revision
          ? globalLive.revision > sessionLive.globalRevision
          : (globalLive.confirmedOrder ?? 0) >= (sessionLive.confirmedOrder ?? 0))
      const activeThresholds = sessionLive?.source === 'session' && (!globalLive || sessionLive.epoch >= globalLive.epoch)
        ? sessionLive : globalIsNewer ? globalLive : sessionLive
      const view = withThresholds(projection, activeThresholds)

      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          // Escape inside the prompt editor cancels the edit only; the panel
          // stays open so a half-typed wording is not lost by accident.
          if (editing === true) {
            setEditing(false)
            promptEditRef.current?.focus({ preventScroll: true })
            return
          }
          closePopover()
        }
        const onDown = (event) => {
          if (rootRef.current !== null && !rootRef.current.contains(event.target)) setOpen(false)
        }
        document.addEventListener('keydown', onKey)
        document.addEventListener('mousedown', onDown)
        return () => {
          document.removeEventListener('keydown', onKey)
          document.removeEventListener('mousedown', onDown)
        }
      }, [closePopover, editing, open])

      React.useEffect(() => {
        const id = view?.newSessionId
        if (typeof id !== 'string' || id === '') return undefined
        if (view?.autoOpenNewSession === false) return undefined
        const api = getUiWorkspace?.()
        if (typeof api?.openSession !== 'function') return undefined
        const key = `${String(sessionId)}:${id}`
        if (autoOpenedSessions.has(key)) return undefined
        // Do not add the key until the navigation actually fires: a re-render
        // during these 350 ms must not burn the one-shot guard.
        // Deliberately no cleanup — the navigation is still wanted if the strip
        // unmounts while the old turn is concluding.
        setTimeout(() => {
          if (autoOpenedSessions.has(key)) return
          try {
            api.openSession(id)
            autoOpenedSessions.add(key)
          } catch {
            // The new Session may not be in the Client's list yet; refresh once
            // and retry. openSession is synchronous, so a throw here means the
            // navigation was refused rather than merely slow.
            Promise.resolve(getSessions?.()?.refresh?.())
              .then(() => {
                if (autoOpenedSessions.has(key)) return
                api.openSession(id)
                autoOpenedSessions.add(key)
              })
              .catch(() => {})
          }
        }, 350)
        return undefined
      }, [getSessions, getUiWorkspace, sessionId, view?.newSessionId, view?.autoOpenNewSession])

      React.useEffect(() => {
        if (!sent || view?.handoffPending === true || view?.handoffSucceeded === true) return undefined
        const timer = setTimeout(() => setSent(false), 8000)
        return () => clearTimeout(timer)
      }, [sent, view?.handoffPending, view?.handoffSucceeded])

      const level = view?.level ?? 'low'
      const ratio = Number(view?.ratio) || 0
      const contextMetric = Array.isArray(view?.metrics) && view.metrics.find(metric => metric.id === 'context')
      const contextPercent = contextMetric ? metricPercent(ratio, contextMetric) : pct(ratio)
      const contextSummary = `${contextPercent} · ${t('contextTokens')} ${Number(view?.tokenCount ?? view?.lastInputTokens) || 0} · ${levelLabel(t, level)}`
      const turn = Number(view?.turn) || 0
      const step = Number(view?.step) || 0
      const presets = Array.isArray(view?.presets)
        ? view.presets.filter((row) => row !== null && typeof row === 'object' && typeof row.id === 'string' && row.id !== '')
        : []
      const models = Array.isArray(view?.models)
        ? view.models.filter((row) => row !== null && typeof row === 'object' && typeof row.id === 'string' && row.id !== '')
        : []
      const succeeded = view?.handoffSucceeded === true
      const pending = view?.handoffPending === true || sent
      const accent = succeeded ? LEVEL_COLOR.low : LEVEL_COLOR[level] ?? LEVEL_COLOR.low
      const canOpen = succeeded && typeof view?.newSessionId === 'string' && view.newSessionId !== ''
      const statusLabel = succeeded ? t('done') : pending ? t('handoff') : levelLabel(t, level)
      // The pip mirrors the popover dot so the collapsed strip carries the same
      // signal without needing a word: green = healthy, blue = watch,
      // amber = recommended, red = urgent.
      const pipLevel = succeeded ? 'done' : pending ? 'pending' : level
      const pipColor = succeeded
        ? LEVEL_COLOR.low
        : pending
          ? LEVEL_COLOR.recommended
          : LEVEL_COLOR[level] ?? LEVEL_COLOR.low

      // Prompt resolution order: this device's saved edit, then the Host config
      // (`handoffPrompt` on the projection), then the built-in wording.
      const configuredPrompt = typeof view?.handoffPrompt === 'string' ? view.handoffPrompt.trim() : ''
      const builtinPrompt = t('handoffPrompt')
      const defaultPrompt = configuredPrompt !== '' ? configuredPrompt : builtinPrompt
      const activePrompt = customPrompt.trim() !== '' ? customPrompt : defaultPrompt
      const promptSource = customPrompt.trim() !== ''
        ? t('promptSourceCustom')
        : configuredPrompt !== ''
          ? t('promptSourceConfig')
          : t('promptSourceDefault')

      const beginEditPrompt = React.useCallback(() => {
        setDraftPrompt(activePrompt)
        setEditing(true)
      }, [activePrompt])

      const savePrompt = React.useCallback(() => {
        const next = draftPrompt.trim().slice(0, PROMPT_MAX_CHARS)
        setCustomPrompt(next)
        writeStoredPrompt(next)
        setEditing(false)
      }, [draftPrompt])

      const resetPrompt = React.useCallback(() => {
        setCustomPrompt('')
        writeStoredPrompt('')
        setDraftPrompt(defaultPrompt)
      }, [defaultPrompt])

      const requestHandoff = React.useCallback(() => {
        if (inputActions === undefined || succeeded) return
        let prompt = activePrompt
          .replaceAll('{pct}', contextPercent)
          .replaceAll('{turn}', String(turn))
          .replaceAll('{step}', String(step))
          .replaceAll('{level}', levelLabel(t, level))
        const chosen = presets.find((row) => row.id === preset)
        if (chosen !== undefined && chosen.broken !== true) {
          prompt += `\n\n${t('modePrompt').replace('{name}', chosen.name ?? chosen.id).replaceAll('{id}', chosen.id)}`
        }
        const chosenModel = models.find((row) => row.id === model)
        if (chosenModel !== undefined) {
          prompt += `\n\n${t('modelPrompt').replaceAll('{model}', chosenModel.id)}`
        }
        inputActions.setDraft(prompt)
        inputActions.submit()
        setSent(true)
        setOpen(false)
      }, [activePrompt, contextPercent, inputActions, level, model, models, preset, presets, step, succeeded, t, turn])

      const openNewSession = React.useCallback(() => {
        const id = view?.newSessionId
        if (typeof id !== 'string' || id === '') return
        const api = getUiWorkspace?.()
        if (typeof api?.openSession !== 'function') return
        try {
          api.openSession(id)
        } catch {
          Promise.resolve(getSessions?.()?.refresh?.())
            .then(() => api.openSession(id))
            .catch(() => {})
        }
      }, [getSessions, getUiWorkspace, view?.newSessionId])

      if (view === undefined || view === null) {
        return h(
          'div',
          { className: 'dsh-handoff-root', 'data-session-id': sessionId },
          h('style', { key: 'dsh-handoff-styles' }, styles),
          h(
            'div',
            { className: 'dsh-handoff-bar dsh-handoff-bar-muted', title: t('noData') },
            h('span', { className: 'dsh-handoff-pip dsh-handoff-pip-muted', 'aria-hidden': 'true' }),
            h('span', { className: 'dsh-handoff-title' }, t('title')),
          ),
        )
      }

      return h(
        'div',
        { className: 'dsh-handoff-root', 'data-session-id': sessionId, ref: rootRef },
        h('style', { key: 'dsh-handoff-styles' }, styles),
        open &&
          h(
            'div',
            {
              className: 'dsh-handoff-pop',
              role: 'dialog', ref: dialogRef, tabIndex: -1,
              'aria-label': t('aria'),
              style: { '--handoff-accent': accent },
            },
            h(
              'div',
              { className: 'dsh-handoff-pop-head' },
              h(
                'div',
                { className: 'dsh-handoff-pop-title' },
                h('strong', null, t('title')),
                h('span', null, t('subtitle')),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-handoff-icon-button',
                  'aria-label': t('close'),
                  onClick: closePopover,
                },
                '×',
              ),
            ),
            h(
              'div',
              { className: 'dsh-handoff-status', style: { background: `color-mix(in srgb, ${accent} 9%, transparent)`, borderColor: `color-mix(in srgb, ${accent} 22%, transparent)` } },
              h('span', { className: 'dsh-handoff-dot', style: { background: accent } }),
              h(
                'div',
                { className: 'dsh-handoff-status-copy' },
                h('strong', { style: { color: accent } }, statusLabel),
                h('p', null, succeeded ? t('doneDesc') : levelDesc(t, level)),
              ),
            ),
            h(
              'div',
              { className: 'dsh-handoff-metrics' },
              ...(Array.isArray(view.metrics) ? view.metrics : []).map((metric) =>
                h(MetricBar, { key: metric.id, id: metric.id, metric, view, t }),
              ),
            ),
            settingsNs && (canRead || scoped && canSession && sessionNs) && h('section', { className: 'dsh-handoff-thresholds' },
              h('button', { type: 'button', className: 'dsh-handoff-threshold-toggle', 'aria-expanded': settingsOpen,
                onClick: () => setSettingsOpen(!settingsOpen) }, t('thresholdTitle')),
              settingsOpen && scoped && sessionNs && h('div', { className: 'dsh-handoff-threshold-scope-controls' },
                canSession && h('label', { className: 'dsh-handoff-threshold-scope' }, t('thresholdScope'),
                  h('select', { name: 'thresholdScope', value: scope, onChange: event => setScopeSelection({ sessionId, scope: event.target.value }) },
                    h('option', { value: 'session' }, t('thresholdScopeSession')),
                    canRead && h('option', { value: 'global' }, t('thresholdScopeGlobal')))),
                canSession && canRead && h('p', { className: 'dsh-handoff-threshold-note' }, t('thresholdScopeHint')),
                !canRead && h('p', { className: 'dsh-handoff-threshold-note', role: 'status' }, t('thresholdGlobalUnavailable')),
                h('p', { className: 'dsh-handoff-threshold-source' },
                  source === 'session' ? t('thresholdSourceSession') : source === 'global' ? t('thresholdSourceGlobal') : t('thresholdUnavailable')),
                h('p', { className: 'dsh-handoff-threshold-note' }, t(scope === 'session' ? 'thresholdSessionHint' : 'thresholdGlobalHint')),
                scope === 'global' && source === 'session' && h('p', { className: 'dsh-handoff-threshold-note' }, t('thresholdGlobalCovered')),
                otherDraft && h('p', { className: 'dsh-handoff-threshold-note', role: 'status' }, t('thresholdOtherDraft')),
              ),
              settingsOpen && scoped && !canSession && h('p', { className: 'dsh-handoff-threshold-note', role: 'status' }, t('thresholdSessionNoPermission')),
              settingsOpen && scoped && canSession && !sessionNs && h('p', { className: 'dsh-handoff-threshold-note', role: 'status' }, t('thresholdSessionUnavailable')),
              settingsOpen && scoped && canSession && sessionNs && descriptor?.available !== true && h('p', { className: 'dsh-handoff-threshold-note', role: 'status' },
                `${t('thresholdSessionStorageUnavailable')}${safeDiagnostic(descriptor?.reason || sessionThresholds.detail) ? `: ${safeDiagnostic(descriptor?.reason || sessionThresholds.detail)}` : ''}`),
              settingsOpen && h(ThresholdEditor, { state: editorState, t }),
            ),
            presets.length > 0 &&
              h(
                'div',
                { className: 'dsh-handoff-mode' },
                h(
                  'label',
                  { className: 'dsh-handoff-mode-label' },
                  t('mode'),
                  h(
                    'select',
                    {
                      className: 'dsh-handoff-mode-select',
                      value: preset,
                      onChange: (event) => setPreset(event.target.value),
                    },
                    h('option', { value: '' }, t('modeInherit')),
                    ...presets.map((row) =>
                      h(
                        'option',
                        { key: row.id, value: row.id, disabled: row.broken === true },
                        `${row.name ?? row.id}${row.isDefault === true ? ` · ${t('modeDefault')}` : ''}${row.broken === true ? t('modeBroken') : ''}`,
                      ),
                    ),
                  ),
                ),
                h('span', { className: 'dsh-handoff-mode-hint' }, t('modeHint')),
              ),
            models.length > 0 &&
              h(
                'div',
                { className: 'dsh-handoff-mode' },
                h(
                  'label',
                  { className: 'dsh-handoff-mode-label' },
                  t('model'),
                  h(
                    'select',
                    {
                      className: 'dsh-handoff-mode-select',
                      value: model,
                      onChange: (event) => setModel(event.target.value),
                    },
                    h('option', { value: '' }, t('modelInherit')),
                    ...models.map((row) =>
                      h(
                        'option',
                        { key: row.id, value: row.id },
                        `${row.providerName ?? row.provider} · ${row.name ?? row.model}`,
                      ),
                    ),
                  ),
                ),
                h('span', { className: 'dsh-handoff-mode-hint' }, t('modelHint')),
              ),
            h(
              'div',
              { className: 'dsh-handoff-prompt' },
              h(
                'div',
                { className: 'dsh-handoff-prompt-head' },
                h('strong', null, t('promptTitle')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-handoff-link',
                    ref: promptEditRef, onClick: editing ? () => setEditing(false) : beginEditPrompt,
                  },
                  editing ? t('promptCollapse') : t('promptEdit'),
                ),
              ),
              editing
                ? h(
                    'div',
                    { className: 'dsh-handoff-prompt-editor' },
                    h('textarea', {
                      className: 'dsh-handoff-prompt-input',
                      value: draftPrompt,
                      rows: 6,
                      maxLength: PROMPT_MAX_CHARS,
                      placeholder: defaultPrompt,
                      'aria-label': t('promptTitle'),
                      onChange: (event) => setDraftPrompt(event.target.value),
                    }),
                    h('p', { className: 'dsh-handoff-prompt-hint' }, t('promptHint')),
                    h(
                      'div',
                      { className: 'dsh-handoff-prompt-actions' },
                      h(
                        'button',
                        { type: 'button', className: 'dsh-handoff-link', onClick: resetPrompt },
                        t('promptReset'),
                      ),
                      h(
                        'button',
                        { type: 'button', className: 'dsh-handoff-button dsh-handoff-button-secondary', onClick: savePrompt },
                        t('promptSave'),
                      ),
                    ),
                  )
                : h('p', { className: 'dsh-handoff-prompt-current' }, promptSource),
            ),
            h(
              'div',
              { className: 'dsh-handoff-flow' },
              h('span', null, t('step1')),
              h('span', { className: 'dsh-handoff-arrow' }, '→'),
              h('span', null, t('step2')),
              h('span', { className: 'dsh-handoff-arrow' }, '→'),
              h('span', null, t('step3')),
            ),
            h(
              'div',
              { className: 'dsh-handoff-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-handoff-button dsh-handoff-button-secondary',
                  onClick: closePopover,
                },
                t('later'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-handoff-button dsh-handoff-button-primary',
                  style: { background: accent },
                  onClick: canOpen ? openNewSession : requestHandoff,
                  disabled: canOpen ? false : inputActions === undefined || succeeded || pending,
                  title: inputActions === undefined ? t('unavailable') : undefined,
                },
                canOpen ? t('openNew') : succeeded ? t('done') : pending ? t('handoff') : level === 'low' ? t('early') : t('now'),
              ),
            ),
            h('p', { className: 'dsh-handoff-note' }, t('note')),
          ),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-handoff-bar', ref: triggerRef,
            'aria-haspopup': canOpen ? undefined : 'dialog',
            'data-level': succeeded ? 'done' : pending ? 'pending' : level,
            'aria-expanded': open ? 'true' : 'false',
            'aria-label': canOpen
              ? t('openNew')
              : `${t('title')} · ${t('context')} ${contextSummary} · ${t('turns')} ${turn} · ${t('steps')} ${step}`,
            title: canOpen
              ? `${t('openNew')} · ${view.newSessionId}`
              : `${levelLabel(t, level)} · ${t('context')} ${contextSummary} · ${t('turns')} ${turn} · ${t('steps')} ${step}`,
            style: { color: accent },
            onClick: canOpen ? openNewSession : () => setOpen((value) => !value),
          },
          (() => {
            const ringRadius = 5
            const ringLength = 2 * Math.PI * ringRadius
            const ringRatio = Math.max(0, Math.min(1, Number(view?.ratio) || 0))
            return h(
              'svg',
              {
                className: 'dsh-handoff-ring',
                width: 14,
                height: 14,
                viewBox: '0 0 14 14',
                'data-level': pipLevel,
                'aria-hidden': 'true',
              },
              h('circle', {
                cx: 7,
                cy: 7,
                r: ringRadius,
                fill: 'none',
                stroke: 'var(--dsw-alias-bg-layer-2, rgba(0,0,0,.12))',
                strokeWidth: 2,
              }),
              h('circle', {
                cx: 7,
                cy: 7,
                r: ringRadius,
                fill: 'none',
                stroke: pipColor,
                strokeWidth: 2,
                strokeLinecap: 'round',
                strokeDasharray: `${Math.round(ringRatio * ringLength * 100) / 100} ${ringLength}`,
                transform: 'rotate(-90 7 7)',
              }),
            )
          })(),
          h('span', { className: 'dsh-handoff-title' }, canOpen ? t('openNew') : t('title')),
          !canOpen && h('span', { className: 'dsh-handoff-pct' }, `${contextPercent}${view?.tokenLevel && LEVEL_RANK[view.tokenLevel] > LEVEL_RANK[view.ratioLevel ?? 'low'] ? ` · ${Number(view.tokenCount) || 0} tokens` : ''}`),
        ),
      )
    }

    const styles = `      .dsh-handoff-root {
        position: relative;
        display: inline-flex;
        align-items: center;
        margin-left: auto;
        width: auto;
        min-height: 0;
        font-family: inherit;
        color: var(--dsw-alias-label-primary, #1a1a1a);
      }
      .dsh-handoff-bar {
        display: inline-flex;
        align-items: center;
        width: auto;
        min-height: 18px;
        margin: 0;
        padding: 0 4px;
        border: 0;
        border-radius: 5px;
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
      }
      .dsh-handoff-bar:hover {
        background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.05));
      }
      .dsh-handoff-bar:focus-visible {
        outline: 2px solid var(--dsw-static-blue-500, #2563eb);
        outline-offset: 1px;
      }
      .dsh-handoff-bar-muted { cursor: default; opacity: .55; }
      .dsh-handoff-title {
        font-size: 12px;
        font-weight: 500;
        line-height: 18px;
        white-space: nowrap;
      }
      .dsh-handoff-pip {
        display: inline-block;
        flex: 0 0 auto;
        width: 6px;
        height: 6px;
        margin-right: 6px;
        border-radius: 999px;
        background: var(--dsw-alias-state-success-primary, #16a34a);
      }
      .dsh-handoff-ring {
        flex: 0 0 auto;
        margin-right: 5px;
      }
      .dsh-handoff-ring[data-level="recommended"],
      .dsh-handoff-ring[data-level="urgent"],
      .dsh-handoff-ring[data-level="pending"] {
        animation: dsh-handoff-pulse 1.8s ease-in-out infinite;
      }
      .dsh-handoff-pct {
        margin-left: 5px;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.55));
        font-size: 10px;
        line-height: 18px;
        font-variant-numeric: tabular-nums;
      }
      .dsh-handoff-pip[data-level="recommended"],
      .dsh-handoff-pip[data-level="urgent"],
      .dsh-handoff-pip[data-level="pending"] {
        animation: dsh-handoff-pulse 1.8s ease-in-out infinite;
      }
      @keyframes dsh-handoff-pulse {
        0%, 100% { opacity: 1; }
        50% { opacity: .55; }
      }
      @media (prefers-reduced-motion: reduce) {
        .dsh-handoff-pip,
        .dsh-handoff-ring { animation: none !important; }
      }
      .dsh-handoff-pip-muted { background: var(--dsw-alias-label-tertiary, rgba(0,0,0,.28)); }
      .dsh-handoff-pop {
        box-sizing: border-box;
        position: absolute;
        right: 0;
        bottom: calc(100% + 6px);
        left: auto;
        width: min(360px, calc(100vw - 24px));
        z-index: 40;
        max-height: min(62vh, 560px);
        overflow: auto;
        padding: 14px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12));
        border-radius: 12px;
        background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-base, #fff));
        box-shadow: 0 12px 32px rgba(0, 0, 0, .18);
      }
      .dsh-handoff-pop-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 10px;
      }
      .dsh-handoff-pop-title { display: flex; flex-direction: column; gap: 2px; }
      .dsh-handoff-pop-title strong { font-size: 13px; }
      .dsh-handoff-pop-title span {
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.55));
        font-size: 11px;
      }
      .dsh-handoff-icon-button {
        width: 24px;
        height: 24px;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.55));
        font-size: 18px;
        line-height: 1;
        cursor: pointer;
      }
      .dsh-handoff-icon-button:hover { background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.05)); }
      .dsh-handoff-status {
        display: flex;
        align-items: flex-start;
        gap: 9px;
        padding: 9px 10px;
        border: 1px solid;
        border-radius: 9px;
        margin-bottom: 12px;
      }
      .dsh-handoff-dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        margin-top: 4px;
        flex: 0 0 auto;
      }
      .dsh-handoff-status-copy { display: flex; flex-direction: column; gap: 3px; }
      .dsh-handoff-status-copy strong { font-size: 12px; }
      .dsh-handoff-status-copy p {
        margin: 0;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
        font-size: 11px;
        line-height: 1.5;
      }
      .dsh-handoff-metrics { display: flex; flex-direction: column; gap: 9px; margin-bottom: 12px; }
      .dsh-handoff-mode {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 12px;
        font-size: 11px;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
      }
      .dsh-handoff-mode-label { display: inline-flex; align-items: center; gap: 6px; }
      .dsh-handoff-mode-select {
        min-height: 26px;
        max-width: 190px;
        padding: 0 6px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.14));
        border-radius: 7px;
        background: var(--dsw-alias-bg-layer-1, #fff);
        color: var(--dsw-alias-label-primary, #1a1a1a);
        font: inherit;
        font-size: 11px;
    }
      .dsh-handoff-mode-hint { font-size: 10px; opacity: .75; }
      .dsh-handoff-metric-head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        margin-bottom: 4px;
        font-size: 11px;
      }
      .dsh-handoff-metric-label { color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65)); }
      .dsh-handoff-metric-value strong { font-size: 11px; }
      .dsh-handoff-metric-soft { color: var(--dsw-alias-label-secondary, rgba(0,0,0,.45)); }
      .dsh-handoff-context-detail { display: grid; gap: 3px; margin-top: 5px; font-size: 10px; line-height: 1.4; color: var(--dsw-alias-label-secondary, #666); overflow-wrap: anywhere; }
      .dsh-handoff-track {
        position: relative;
        height: 5px;
        border-radius: 999px;
        background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.08));
        overflow: hidden;
      }
      .dsh-handoff-fill {
        position: absolute;
        left: 0;
        top: 0;
        bottom: 0;
        border-radius: 999px;
        transition: width .18s ease, background .18s ease;
      }
      .dsh-handoff-marker {
        position: absolute;
        top: -2px;
        bottom: -2px;
        width: 1px;
        background: var(--dsw-alias-label-secondary, rgba(0,0,0,.35));
        opacity: .6;
      }
      .dsh-handoff-thresholds {
        border-block: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.12));
        padding: 9px 0;
        margin-bottom: 12px;
        font-size: 11px;
      }
      .dsh-handoff-threshold-toggle {
        display: flex; align-items: center; gap: 6px; width: 100%; min-height: 26px;
        padding: 0; border: 0; background: transparent; color: inherit;
        font: inherit; font-weight: 600; text-align: start; cursor: pointer;
      }
      .dsh-handoff-threshold-toggle::before { content: '▸'; }
      .dsh-handoff-threshold-toggle[aria-expanded="true"]::before { content: '▾'; }
      .dsh-handoff-root button:focus-visible,
      .dsh-handoff-root select:focus-visible { outline: 2px solid var(--dsw-static-blue-500, #2563eb); outline-offset: 1px; }
      .dsh-handoff-threshold-editor { padding-top: 5px; }
      .dsh-handoff-threshold-scope { display: flex; align-items: center; gap: 8px; margin: 5px 0; }
      .dsh-handoff-threshold-scope select {
        min-height: 28px; min-width: 0; max-width: 100%; padding: 3px 6px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.18)); border-radius: 5px;
        font: inherit; color: inherit; background: var(--dsw-alias-bg-layer-1, #fff);
      }
      .dsh-handoff-threshold-scope select:focus-visible { outline: 2px solid var(--dsw-static-blue-500, #2563eb); }
      .dsh-handoff-threshold-source { margin: 6px 0; font-weight: 600; line-height: 1.5; }
      .dsh-handoff-threshold-restore { margin: 3px 0 8px; text-align: start; }
      .dsh-handoff-threshold-actions { flex-wrap: wrap; }
      .dsh-handoff-threshold-groups {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 6px;
        margin: 7px 0;
      }
      .dsh-handoff-threshold-groups fieldset { min-width: 0; margin: 0; border: 0; padding: 0; }
      .dsh-handoff-threshold-groups legend { padding: 0; font-weight: 600; }
      .dsh-handoff-threshold-field { display: grid; gap: 3px; margin-top: 4px; overflow-wrap: anywhere; }
      .dsh-handoff-threshold-field > span, .dsh-handoff-threshold-note { color: var(--dsw-alias-label-secondary, #666); }
      .dsh-handoff-threshold-field input {
        box-sizing: border-box;
        width: 100%;
        min-width: 0;
        min-height: 26px;
        padding: 3px 5px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.18));
        border-radius: 5px;
        font: inherit;
        color: inherit;
        background: var(--dsw-alias-bg-layer-1, #fff);
      }
      .dsh-handoff-threshold-field input:focus-visible { outline: 2px solid var(--dsw-static-blue-500, #2563eb); }
      .dsh-handoff-threshold-field input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary, #b91c1c); }
      .dsh-handoff-field-error { color: var(--dsw-alias-state-error-primary, #b91c1c); line-height: 1.4; }
      .dsh-handoff-threshold-note { margin: 6px 0; line-height: 1.5; overflow-wrap: anywhere; }
      .dsh-handoff-prompt {
        margin-bottom: 10px;
        padding: 9px 10px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.1));
        border-radius: 9px;
      }
      .dsh-handoff-prompt-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .dsh-handoff-prompt-head strong { font-size: 11px; }
      .dsh-handoff-link {
        padding: 0 2px;
        border: 0;
        background: transparent;
        color: var(--dsw-static-blue-500, #2563eb);
        font: inherit;
        font-size: 11px;
        cursor: pointer;
      }
      .dsh-handoff-link:hover { text-decoration: underline; }
      .dsh-handoff-prompt-current {
        margin: 4px 0 0;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.6));
        font-size: 10px;
        line-height: 1.5;
      }
      .dsh-handoff-prompt-editor { display: flex; flex-direction: column; gap: 6px; margin-top: 7px; }
      .dsh-handoff-prompt-input {
        width: 100%;
        box-sizing: border-box;
        min-height: 84px;
        max-height: 200px;
        padding: 7px 8px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.16));
        border-radius: 7px;
        background: var(--dsw-alias-bg-layer-1, #fff);
        color: var(--dsw-alias-label-primary, #1a1a1a);
        font: inherit;
        font-size: 11px;
        line-height: 1.5;
        resize: vertical;
      }
      .dsh-handoff-prompt-input:focus-visible {
        outline: 2px solid var(--dsw-static-blue-500, #2563eb);
        outline-offset: 1px;
      }
      .dsh-handoff-prompt-hint {
        margin: 0;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.55));
        font-size: 10px;
        line-height: 1.5;
      }
      .dsh-handoff-prompt-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .dsh-handoff-flow {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 5px;
        margin-bottom: 12px;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
        font-size: 11px;
      }      .dsh-handoff-arrow { opacity: .5; }
      .dsh-handoff-actions { display: flex; justify-content: flex-end; gap: 8px; }
      .dsh-handoff-button {
        min-height: 30px;
        padding: 0 12px;
        border-radius: 8px;
        font: inherit;
        font-size: 12px;
        cursor: pointer;
      }
      .dsh-handoff-button:disabled { opacity: .5; cursor: default; }
      .dsh-handoff-button-secondary {
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.12));
        background: transparent;
        color: var(--dsw-alias-label-primary, #1a1a1a);
      }
      .dsh-handoff-button-secondary:hover { background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.04)); }
      .dsh-handoff-button-primary {
        border: 1px solid transparent;
        color: #fff;
      }
      .dsh-handoff-button-primary:hover { filter: brightness(1.05); }
      .dsh-handoff-note {
        margin: 9px 0 0;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.5));
        font-size: 10px;
        line-height: 1.5;
      }
    `

    return {
      // Only the slot registry is required. locale, uiWorkspace and sessions are
      // read defensively so a newer Web shell that renames one cannot stop the
      // strip from mounting.
      inject: ['slots'],
      apply(ctx) {
        const thresholdAccess = createThresholdAccess(ctx)
        const sessionThresholdAccess = createSessionThresholdAccess(ctx)
        const locale = serviceOf(ctx, 'locale')
        const translate = locale?.bind?.('session-handoff')
        const t = (key) => {
          if (typeof translate === 'function') {
            try {
              const value = translate(key)
              if (typeof value === 'string' && value !== '') return value
            } catch {}
          }
          return DICT.zh[key] ?? key
        }

        ctx.effect(() => {
          const disposers = []
          try {
            disposers.push(locale.register('session-handoff', 'zh', DICT.zh))
            disposers.push(locale.register('session-handoff', 'en', DICT.en))
          } catch (error) {
            ctx.logger?.warn?.(`session-handoff ui: locale registration skipped: ${String(error)}`)
          }
          return () => {
            for (const dispose of disposers.reverse()) {
              try {
                dispose?.()
              } catch {}
            }
          }
        }, 'session-handoff ui strings')

        try {
          ctx.slots.inject('conversation.composer.dock', () =>
            ctx.slots.register(
              {
                name: 'conversation.composer.dock',
                id: 'session-handoff',
                order: 2,
              },
              (props) =>
                h(HandoffStrip, {
                  ...props,
                  t,
                  thresholdAccess,
                  sessionThresholdAccess,
                  getUiWorkspace: () => serviceOf(ctx, 'uiWorkspace'),
                  getSessions: () => serviceOf(ctx, 'sessions'),
                }),
            ),
          )
        } catch (error) {
          ctx.logger?.warn?.(`session-handoff ui: composer dock unavailable (${String(error)}); the strip stays hidden`)
        }
      },
    }
  },
})

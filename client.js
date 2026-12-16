/**
 * Session Handoff — Client half.
 *
 * A compact status strip in the composer dock. It reads the host-owned
 * `sessionHandoffPressure` projection (wired by index.js) and explains, in
 * plain language, whether this conversation is still healthy or should hand
 * off. The primary action puts a handoff request into the composer and sends
 * it, so the model can decide the exact checkpoint itself.
 *
 * No host RPC: the projection is the read path, and InputActions is the write
 * path. That keeps this half usable from an ordinary bundle.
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

    // Cordis only exposes what this bundle declares in its own `inject` list, so
    // `ctx.remote` exists here because 'remote', 'remote.models' and
    // 'remote.settings' are declared below. The read is still guarded: a Web shell
    // that has not grown one of those namespaces must degrade to the honest
    // fallback notes instead of failing the whole client entry.
    const remoteOf = (ctx, name) => {
      try {
        return ctx.remote[name]
      } catch {
        return undefined
      }
    }

    const PROJECTION_KEY = 'sessionHandoffPressure'

    // The settings namespace is the profile ENTRY id, not the npm package name:
    // the Host keys its settings rows by the id the profile row carries.
    const SETTINGS_NS = 'session-handoff'

    // Calls made through `ctx.remote.*` answer with a RemoteResult:
    // `{ ok: true, value }` or `{ ok: false, error: { code, message } }`
    // (dsh-typert-protocol: every generated Remote method resolves to this).
    // The host-side lane and older builds return the payload directly, so a
    // value without an `ok` flag passes through untouched.
    function unwrapRemote(value) {
      if (value === null || typeof value !== 'object' || !('ok' in value)) return value
      if (value.ok === false) {
        const failure = value.error
        const code = typeof failure?.code === 'string' ? failure.code : ''
        const reason = typeof failure === 'string'
          ? failure
          : String(failure?.message ?? failure ?? 'the host refused the call')
        const error = new Error(code !== '' ? `${code}: ${reason}` : reason)
        // RemoteFailure is discriminated by its stable `code`, so keep it on the
        // thrown error instead of burying it inside the message text.
        if (code !== '') error.code = code
        throw error
      }
      return value.value
    }

    /** Unwrap a `describe()` answer: a bare array, or `{ namespaces: [...] }`. */
    function settingsRow(listed, ns = SETTINGS_NS) {
      const rows = Array.isArray(listed) ? listed : Array.isArray(listed?.namespaces) ? listed.namespaces : []
      return rows.find((row) => row !== null && typeof row === 'object' && row.ns === ns)
    }

    function isConflict(error) {
      return error?.code === 'settings/conflict'
        || /settings\/conflict/i.test(String(error?.message ?? error))
    }

    /**
     * Write `autoHandoff` into the profile through the Host settings service, the
     * same row the settings UI edits. `mutate` is the precise lane; `update` is the
     * older merge lane. A stale revision (someone else saved first) is retried once
     * against a freshly read revision - anything else is left for the caller to show.
     * Resolves with the fresh namespace view the write itself returned (the host
     * hands it back on success); it may be undefined on the pass-through lane.
     */
    async function saveAutoHandoff(settings, value, revision) {
      const write = async (expected) => {
        if (typeof settings.mutate === 'function') {
          return unwrapRemote(await settings.mutate(SETTINGS_NS, [{ op: 'set', path: ['autoHandoff'], value }], expected))
        }
        if (typeof settings.update === 'function') {
          return unwrapRemote(await settings.update(SETTINGS_NS, { autoHandoff: value }, expected))
        }
        throw new Error('this DSH build exposes no settings write API')
      }
      try {
        return await write(revision)
      } catch (error) {
        if (!isConflict(error) || typeof settings.describe !== 'function') throw error
        const row = settingsRow(unwrapRemote(await settings.describe()))
        return await write(typeof row?.revision === 'number' ? row.revision : undefined)
      }
    }

    /** ModelCatalog groups into picker rows: `group.id`/`model.id` plus a readable label. */
    function catalogRows(catalog) {
      const seen = new Set()
      const rows = []
      for (const group of Array.isArray(catalog?.groups) ? catalog.groups : []) {
        const provider = typeof group?.id === 'string' ? group.id.trim() : ''
        if (provider === '') continue
        const groupName = typeof group?.name === 'string' && group.name.trim() !== '' ? group.name.trim() : provider
        for (const entry of Array.isArray(group?.models) ? group.models : []) {
          const model = typeof entry?.id === 'string' ? entry.id.trim() : ''
          if (model === '') continue
          const key = `${provider}/${model}`
          if (seen.has(key)) continue
          seen.add(key)
          const modelName = typeof entry?.name === 'string' && entry.name.trim() !== '' ? entry.name.trim() : model
          rows.push({ provider, model, label: `${groupName} · ${modelName}` })
        }
      }
      return rows
    }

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
        modelInherit: '继承当前默认',
        modelHint: '新会话用这个模型启动',
        modelPrompt: '下个会话模型：{label}（provider: "{provider}", model: "{model}"）。请在调用 session_handoff 时把 model 设为 {"provider": "{provider}", "model": "{model}"}。',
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
        autoTitle: '自动交接',
        autoOnState: '开',
        autoOffState: '关',
        autoHint: '开关写进 DSH 的设置，和设置面板改的是同一项。',
        autoFromSettings: '当前值读自 DSH 设置，改完立刻影响模型的交接策略。',
        autoFromVolatile: '当前值来自插件配置，模型每次装配提示词都会重新读取。',
        autoFromConfig: '读不到设置服务，这里显示的是插件配置里的值；改配置文件要等插件重载才影响模型行为。',
        autoSaving: '保存中…',
        autoFailed: '保存失败：{reason}',
        autoNoService: '这个 DSH 版本没有向插件开放设置读写，只能改配置文件。',
        autoNoRow: 'DSH 设置里还没有这个插件的配置项，请先改配置文件。',
        autoRevision: '（设置修订号 {rev}）',
        autoUnconfirmed: '写入被接受了，但 DSH 设置读回的还是旧值：宿主没有取到这次修改，开关按宿主确认的值显示。',
        autoUnreadable: '写入被接受了，但读不回 DSH 设置当前的值，无法确认宿主是否已经生效。',
        modelFromCatalog: '清单来自 DSH 当前可用的模型。',
        modelFromFallback: '读不到模型清单，这里只能列内置的备用模型。',
        modelEmpty: '读不到任何模型，新会话只能继承当前默认模型。',
        modelProblems: '这些供应商没读到：{list}',
        modelFailed: '模型清单读取失败：{reason}',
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
        modelInherit: 'Inherit current default',
        modelHint: 'The fresh session starts with this model',
        modelPrompt: 'Next session model: {label} (provider: "{provider}", model: "{model}"). When calling session_handoff, set model to {"provider": "{provider}", "model": "{model}"}.',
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
        autoTitle: 'Auto handoff',
        autoOnState: 'On',
        autoOffState: 'Off',
        autoHint: 'The switch writes the DSH setting - the same row the settings panel edits.',
        autoFromSettings: 'Read from the DSH settings; the change reaches the model policy at once.',
        autoFromVolatile: 'Read from the plugin config, re-read every time the prompt is assembled.',
        autoFromConfig: 'No settings service: this shows the plugin config value; editing the config file only takes effect after the plugin reloads.',
        autoSaving: 'Saving…',
        autoFailed: 'Save failed: {reason}',
        autoNoService: 'This DSH build does not let plugins write settings; edit the config file instead.',
        autoNoRow: 'The DSH settings do not carry this plugin yet; edit the config file instead.',
        autoRevision: ' (settings revision {rev})',
        autoUnconfirmed: 'The write was accepted, but the DSH settings still report the old value: the host did not pick up this change, so the switch shows what the host confirms.',
        autoUnreadable: 'The write was accepted, but the current value could not be read back from the DSH settings, so it is unknown whether the host applied it.',
        modelFromCatalog: 'Listed from the models DSH can use right now.',
        modelFromFallback: 'The model catalog was unreachable; only the built-in fallback pair is listed.',
        modelEmpty: 'No model could be read; the fresh session can only inherit the current default.',
        modelProblems: 'Unreachable providers: {list}',
        modelFailed: 'Could not read the model list: {reason}',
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

    function metricValue(id, metric, view) {
      if (id === 'context') {
        return {
          value: Number(view.ratio) || 0,
          display: pct(Number(view.ratio) || 0),
          soft: Number(metric.soft) || 0,
          urgent: Number(metric.urgent) || 1,
          softDisplay: pct(Number(metric.soft) || 0),
        }
      }
      return {
        value: Number(metric.value) || 0,
        display: String(Math.round(Number(metric.value) || 0)),
        soft: Number(metric.soft) || 0,
        urgent: Number(metric.urgent) || 1,
        softDisplay: String(Math.round(Number(metric.soft) || 0)),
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
      const ratio = Math.max(0, Math.min(1, info.value / (info.urgent || 1)))
      const softRatio = Math.max(0, Math.min(1, info.soft / (info.urgent || 1)))
      const color = LEVEL_COLOR[metric.level] ?? LEVEL_COLOR.low
      const label = id === 'turns' ? t('turns') : id === 'steps' ? t('steps') : t('context')
      return h(
        'div',
        { className: 'dsh-handoff-metric' },
        h(
          'div',
          { className: 'dsh-handoff-metric-head' },
          h('span', { className: 'dsh-handoff-metric-label' }, label),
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
            title: `${t('threshold')} ${info.softDisplay}`,
          }),
        ),
      )
    }

    function HandoffStrip(props) {
      const { useProjection, inputActions, sessionId, t, getUiWorkspace, getSessions, getSettings, getModels } = props
      const view = useProjection(PROJECTION_KEY)
      const [open, setOpen] = React.useState(false)
      const [sent, setSent] = React.useState(false)
      const [preset, setPreset] = React.useState('')
      const [modelId, setModelId] = React.useState('')
      const [editing, setEditing] = React.useState(false)
      const [draftPrompt, setDraftPrompt] = React.useState('')
      const [customPrompt, setCustomPrompt] = React.useState(readStoredPrompt())
      // `{ value, revision, error, busy }` read straight from the Host settings
      // service; null until the first read lands, so the projection value is the
      // display fallback and a failed read is stated instead of guessed away.
      const [autoState, setAutoState] = React.useState(null)
      // `{ rows, problems, error }` read from the Host model catalog on this
      // device; null until the first read lands, then the projection roster is
      // the fallback so the picker is never empty for no reason.
      const [modelState, setModelState] = React.useState(null)
      const rootRef = React.useRef(null)

      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          // Escape inside the prompt editor cancels the edit only; the panel
          // stays open so a half-typed wording is not lost by accident.
          if (editing === true) {
            setEditing(false)
            return
          }
          setOpen(false)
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
      }, [editing, open])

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
      const turn = Number(view?.turn) || 0
      const step = Number(view?.step) || 0
      const presets = Array.isArray(view?.presets)
        ? view.presets.filter((row) => row !== null && typeof row === 'object' && typeof row.id === 'string' && row.id !== '')
        : []
      const models = Array.isArray(view?.models)
        ? view.models.filter((row) => row !== null && typeof row === 'object' && typeof row.provider === 'string' && typeof row.model === 'string')
        : []
      // The catalog read on this device wins over the roster the Host projected,
      // because it is the newer answer to the same question.
      const catalogList = Array.isArray(modelState?.rows) ? modelState.rows : []
      const pickerRows = catalogList.length > 0 ? catalogList : models
      const modelNote = pickerRows.length === 0
        ? t('modelEmpty')
        : catalogList.length > 0
          ? t('modelFromCatalog')
          : t('modelFromFallback')
      const modelProblems = (
        Array.isArray(modelState?.problems) && modelState.problems.length > 0
          ? modelState.problems
          : (Array.isArray(view?.modelFailures) ? view.modelFailures : []).map((row) => String(row?.provider ?? '?'))
      )
        .filter((text) => text !== '' && text !== 'unknown')
        .join('、')
      // The note names where the list came from, lists the providers that failed,
      // and - when the catalog call itself was refused - quotes the host's own
      // reason instead of quietly showing a shorter list.
      const modelHintParts = [modelNote]
      if (modelProblems.length > 0) modelHintParts.push(t('modelProblems').replace('{list}', modelProblems))
      if (typeof modelState?.error === 'string' && modelState.error !== '') {
        modelHintParts.push(t('modelFailed').replace('{reason}', modelState.error))
      }
      const modelHintText = modelHintParts.join(' ')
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

      // Auto-handoff is a real setting: the panel reads the row the settings page
      // edits and writes it back. `view.autoHandoff` (which already carries the
      // Host's live value) is only the fallback while no read has landed.
      // While a write is in flight the panel shows the value it asked for, so a
      // click is never invisible; as soon as the re-read lands the host's own answer
      // wins - including the case where it did NOT change, which is then said out
      // loud instead of leaving a stale label up.
      const autoFromSettings = typeof autoState?.value === 'boolean'
      const autoPending = typeof autoState?.pending === 'boolean' ? autoState.pending : undefined
      const autoBusy = autoState?.busy === true
      const autoOn = autoPending !== undefined
        ? autoPending
        : autoFromSettings ? autoState.value : view?.autoHandoff !== false
      const autoError = autoState?.error === undefined || autoState.error === null ? '' : String(autoState.error)
      const autoUnconfirmed = autoState?.unconfirmed === 'old' || autoState?.unconfirmed === 'unknown'
      const autoRevision = typeof autoState?.revision === 'number' ? t('autoRevision').replace('{rev}', String(autoState.revision)) : ''
      let autoNote = autoBusy
        ? t('autoSaving')
        : autoError !== ''
          ? autoError
          : autoState?.unconfirmed === 'old'
            ? t('autoUnconfirmed')
            : autoState?.unconfirmed === 'unknown'
              ? t('autoUnreadable')
              : autoFromSettings
                ? t('autoFromSettings')
                : view?.autoHandoffSource === 'volatile'
                  ? t('autoFromVolatile')
                  : t('autoFromConfig')
      if (autoRevision !== '' && !autoBusy && autoError === '' && (autoFromSettings || autoUnconfirmed)) {
        autoNote += autoRevision
      }

      const readAutoState = React.useCallback(async (expected) => {
        const settings = getSettings?.()
        if (settings === undefined || typeof settings.describe !== 'function') {
          setAutoState({ value: null, revision: undefined, error: t('autoNoService'), busy: false, pending: undefined })
          return
        }
        try {
          const row = settingsRow(unwrapRemote(await settings.describe()))
          // `remote.settings` answers with a RemoteResult; a bare host-side list
          // still passes through unwrapRemote untouched.
          const value = typeof row?.value?.autoHandoff === 'boolean' ? row.value.autoHandoff : null
          const revision = typeof row?.revision === 'number' ? row.revision : undefined
          if (value === null && expected !== undefined) {
            // The write came back without an error but the settings document will
            // not say what it holds now: report it as unconfirmed, do not claim it.
            setAutoState({ value: null, revision, error: undefined, busy: false, pending: undefined, unconfirmed: 'unknown' })
            return
          }
          setAutoState({
            value,
            revision,
            error: value === null ? t('autoNoRow') : undefined,
            busy: false,
            pending: undefined,
            unconfirmed: value !== null && expected !== undefined && value !== expected ? 'old' : undefined,
          })
        } catch (error) {
          setAutoState({
            value: null,
            revision: undefined,
            error: expected === undefined
              ? t('autoFailed').replace('{reason}', String(error))
              : `${t('autoUnreadable')} - ${String(error)}`,
            busy: false,
            pending: undefined,
            unconfirmed: expected === undefined ? undefined : 'unknown',
          })
        }
      }, [getSettings, t])

      const readModelList = React.useCallback(async () => {
        const modelsApi = getModels?.()
        if (modelsApi === undefined || typeof modelsApi.catalog !== 'function') {
          setModelState({ rows: [], problems: [], error: undefined })
          return
        }
        try {
          const catalog = unwrapRemote(await modelsApi.catalog())
          const rows = catalogRows(catalog)
          const problems = (Array.isArray(catalog?.failures) ? catalog.failures : [])
            .map((row) => String(row?.id ?? row?.provider ?? ''))
            .filter((text) => text !== '')
          setModelState({ rows, problems, error: undefined })
        } catch (error) {
          setModelState({ rows: [], problems: [], error: String(error) })
        }
      }, [getModels, t])

      // Reading only when the popover opens keeps the strip chatty-free: nobody
      // needs a catalog poll for a panel that is closed. Coming back to the window
      // re-reads, so a value changed elsewhere - or one the host applied late -
      // shows up without a timer spinning in the background.
      React.useEffect(() => {
        if (!open) return undefined
        void readAutoState()
        void readModelList()
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const onFocus = () => {
          void readAutoState()
          void readModelList()
        }
        window.addEventListener('focus', onFocus)
        return () => {
          if (typeof window.removeEventListener === 'function') window.removeEventListener('focus', onFocus)
        }
      }, [open, readAutoState, readModelList])

      const toggleAutoHandoff = React.useCallback(() => {
        const settings = getSettings?.()
        if (settings === undefined || (typeof settings.mutate !== 'function' && typeof settings.update !== 'function')) {
          setAutoState((prev) => ({ ...(prev ?? {}), error: t('autoNoService'), pending: undefined }))
          return
        }
        const next = !autoOn
        // Optimistic: the label and aria state flip the moment the user clicks, so
        // the click is never invisible. `readAutoState(next)` below replaces it with
        // what the host actually holds.
        setAutoState((prev) => ({ ...(prev ?? {}), pending: next, busy: true, error: undefined, unconfirmed: undefined }))
        saveAutoHandoff(settings, next, autoState?.revision)
          .then((written) => {
            // Strongest signal first: the fresh namespace view the write itself
            // returned. If the host's own answer already carries the requested
            // value, it is confirmed - no second describe() round needed.
            if (typeof written?.value?.autoHandoff === 'boolean') {
              setAutoState({
                value: written.value.autoHandoff,
                revision: typeof written.revision === 'number' ? written.revision : undefined,
                error: undefined,
                busy: false,
                pending: undefined,
                unconfirmed: written.value.autoHandoff === next ? undefined : 'old',
              })
              return undefined
            }
            return readAutoState(next)
          })
          .catch((error) => {
            // Rejected: drop the optimistic value so the display returns to the last
            // state the host confirmed, and show the host's reason.
            setAutoState((prev) => ({
              ...(prev ?? {}),
              busy: false,
              pending: undefined,
              error: t('autoFailed').replace('{reason}', String(error)),
            }))
          })
      }, [autoOn, autoState?.revision, getSettings, readAutoState, t])

      const requestHandoff = React.useCallback(() => {
        if (inputActions === undefined || succeeded) return
        let prompt = activePrompt
          .replaceAll('{pct}', pct(ratio))
          .replaceAll('{turn}', String(turn))
          .replaceAll('{step}', String(step))
          .replaceAll('{level}', levelLabel(t, level))
        const chosen = presets.find((row) => row.id === preset)
        if (chosen !== undefined && chosen.broken !== true) {
          prompt += `\n\n${t('modePrompt').replace('{name}', chosen.name ?? chosen.id).replaceAll('{id}', chosen.id)}`
        }
        const chosenModel = pickerRows.find((row) => `${row.provider}/${row.model}` === modelId)
        if (chosenModel !== undefined) {
          prompt += `\n\n${t('modelPrompt')
            .replace('{label}', chosenModel.label ?? `${chosenModel.provider}/${chosenModel.model}`)
            .replaceAll('{provider}', chosenModel.provider)
            .replaceAll('{model}', chosenModel.model)}`
        }
        inputActions.setDraft(prompt)
        inputActions.submit()
        setSent(true)
        setOpen(false)
      }, [activePrompt, inputActions, level, modelId, pickerRows, preset, presets, ratio, step, succeeded, t, turn])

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
              role: 'dialog',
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
                  onClick: () => setOpen(false),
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
                    value: modelId,
                    disabled: pickerRows.length === 0,
                    onChange: (event) => setModelId(event.target.value),
                  },
                  h('option', { value: '' }, t('modelInherit')),
                  ...pickerRows.map((row) =>
                    h(
                      'option',
                      { key: `${row.provider}/${row.model}`, value: `${row.provider}/${row.model}` },
                      row.label ?? `${row.provider}/${row.model}`,
                    ),
                  ),
                ),
              ),
              h('span', { className: 'dsh-handoff-mode-hint' }, modelHintText),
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
                    onClick: editing ? () => setEditing(false) : beginEditPrompt,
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
              { className: 'dsh-handoff-mode' },
              h(
                'label',
                { className: 'dsh-handoff-mode-label' },
                t('autoTitle'),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-handoff-auto-toggle',
                    role: 'switch',
                    'aria-checked': autoOn ? 'true' : 'false',
                    disabled: autoBusy,
                    onClick: toggleAutoHandoff,
                  },
                  autoOn ? t('autoOnState') : t('autoOffState'),
                ),
              ),
              h('span', { className: 'dsh-handoff-mode-hint' }, autoNote),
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
                  onClick: () => setOpen(false),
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
            className: 'dsh-handoff-bar',
            'data-level': succeeded ? 'done' : pending ? 'pending' : level,
            'aria-expanded': open ? 'true' : 'false',
            'aria-label': canOpen
              ? t('openNew')
              : `${t('title')} · ${t('context')} ${pct(ratio)} · ${t('turns')} ${turn} · ${t('steps')} ${step}`,
            title: canOpen
              ? `${t('openNew')} · ${view.newSessionId}`
              : `${levelLabel(t, level)} · ${t('context')} ${pct(ratio)} · ${t('turns')} ${turn} · ${t('steps')} ${step}`,
            style: { color: accent },
            onClick: canOpen ? openNewSession : () => setOpen((value) => !value),
          },
          h('span', {
            className: 'dsh-handoff-pip',
            'data-level': pipLevel,
            'aria-hidden': 'true',
            style: { background: pipColor },
          }),
          h('span', { className: 'dsh-handoff-title' }, canOpen ? t('openNew') : t('title')),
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
        .dsh-handoff-pip { animation: none !important; }
      }
      .dsh-handoff-pip-muted { background: var(--dsw-alias-label-tertiary, rgba(0,0,0,.28)); }
      .dsh-handoff-pop {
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
      .dsh-handoff-auto-toggle {
        margin-left: 6px;
        padding: 1px 8px;
        border: 1px solid var(--dsw-alias-separator-default, rgba(0,0,0,.14));
        border-radius: 999px;
        background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.05));
        color: var(--dsw-alias-label-primary, #1a1a1a);
        font: inherit;
        font-weight: 600;
        cursor: pointer;
      }
      .dsh-handoff-auto-toggle:hover { background: var(--dsw-alias-bg-layer-3, rgba(0,0,0,.09)); }
      .dsh-handoff-auto-toggle:focus-visible {
        outline: 2px solid var(--dsw-static-blue-500, #2563eb);
        outline-offset: 1px;
      }
      .dsh-handoff-auto-toggle:disabled { opacity: .6; cursor: default; }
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
      // Cordis gives a bundle only what its own `inject` list declares, and that
      // rule covers the generated `remote.*` namespaces too: without 'remote',
      // 'remote.models' and 'remote.settings' here, `ctx.remote` never exists in
      // this scope, the catalog read and the autoHandoff write both die at the
      // context proxy, and the panel can only ever show the fallback note.
      // locale, uiWorkspace and sessions stay undeclared on purpose - they are
      // read defensively so a renamed service cannot stop the strip from mounting.
      inject: ['slots', 'remote', 'remote.models', 'remote.settings'],
      apply(ctx) {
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
                getUiWorkspace: () => serviceOf(ctx, 'uiWorkspace'),
                getSessions: () => serviceOf(ctx, 'sessions'),
                // Both go through the declared `remote` namespace; a shell that has
                // not grown one of them still renders the panel with honest notes.
                getSettings: () => remoteOf(ctx, 'settings'),
                getModels: () => remoteOf(ctx, 'models'),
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

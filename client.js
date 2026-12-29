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

    const PROJECTION_KEY = 'sessionHandoffPressure'
    const SETTINGS_SLOT_KEY = 'dsh-handoff-session#session-handoff'
    // ConfigForms namespaces are the Host entry's row id (the row's options.id),
    // not the plugin-manager slot key above. The settings row itself calls
    // configForms.get(row.rowId), which is 'session-handoff' for this bundle.
    const SETTINGS_NAMESPACE = 'session-handoff'

    const DICT = {
      zh: {
        title: '会话交接',
        health: '健康',
        watch: '留意',
        recommended: '建议交接',
        urgent: '尽快交接',
        healthDesc: '会话还年轻，继续干活就好。',
        watchDesc: '上下文开始变长，留一个干净的检查点。',
        recommendedDesc: '现在适合在下一个检查点交接，避免后半程开始漏细节。',
        urgentDesc: '上下文已经很重，建议尽快收尾当前动作并交接。',
        context: '上下文',
        token: 'Token',
        effectiveContext: '有效上下文',
        tokenThresholds: 'Token 阈值：留意 {watch} · 建议 {soft} · 尽快 {urgent}',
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
        thresholdEdit: '点击修改建议交接阈值',
        thresholdSaved: '阈值已保存，下一次评估生效。',
        thresholdEditHint: '点击带虚线的数值即可修改 · Enter 保存 · Esc 取消',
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
        moreOptions: '更多选项',
        thresholdsTitle: '交接阈值',
        settingsSummary: '轮数、步数、上下文、token 与冷缓存健康交接阈值',
        settingsHint: '任一指标到阈值时，面板提示等级随之变化。保存后无需重载插件，下一次评估生效。',
        settingsGroupTurns: '轮数',
        settingsGroupSteps: '步数',
        settingsGroupContext: '上下文占比',
        settingsGroupContextTokens: '上下文 token 数',
        settingsGroupCold: '冷缓存加成',
        settingsWatch: '留意',
        settingsRecommended: '建议交接',
        settingsUrgent: '尽快交接',
        settingsUnitTurns: '轮',
        settingsUnitSteps: '步',
        settingsUnitPercent: '%',
        settingsUnitTokens: 'token',
        settingsColdHint: '0 关闭；越大，缓存命中率低时越早提醒（0–4）。',
        settingsSave: '保存',
        settingsSaving: '保存中…',
        settingsReset: '恢复默认',
        settingsResetting: '恢复中…',
        settingsSaved: '已保存，下一次评估生效。',
        settingsSaveRejected: '保存被拒绝，请检查数值或刷新后重试。',
        settingsSaveFailed: '保存失败，请重试。',
        settingsResetDone: '已恢复默认阈值。',
        settingsResetRejected: '恢复默认被拒绝，请刷新后重试。',
        settingsResetFailed: '恢复默认失败，请重试。',
        settingsLoading: '正在读取阈值…',
        settingsUnavailable: '当前无法读取插件配置。',
        settingsReadOnly: '当前配置只读，无法修改。',
        settingsErrorNumber: '请填写「{field}」的数值。',
        settingsErrorInteger: '「{field}」必须是整数。',
        settingsErrorRange: '「{field}」需在 {min}–{max} 之间。',
        settingsErrorOrder: '「{group}」需满足 留意 ≤ 建议交接 ≤ 尽快交接。',
      },
      en: {
        title: 'Session handoff',
        health: 'Healthy',
        watch: 'Watch',
        recommended: 'Handoff recommended',
        urgent: 'Handoff soon',
        healthDesc: 'This conversation is still young. Keep working.',
        watchDesc: 'Context is growing. Keep the next clean checkpoint in mind.',
        recommendedDesc: 'A good moment to hand off at the next checkpoint, before details start slipping.',
        urgentDesc: 'Context is heavy. Wrap up the current atomic step and hand off soon.',
        context: 'Context',
        token: 'Token',
        effectiveContext: 'Effective context',
        tokenThresholds: 'Token thresholds: watch {watch} · recommended {soft} · urgent {urgent}',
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
        thresholdEdit: 'Click to edit the recommended threshold',
        thresholdSaved: 'Threshold saved. Applies on the next evaluation.',
        thresholdEditHint: 'Click a dashed value to edit · Enter saves · Esc cancels',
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
        moreOptions: 'More options',
        thresholdsTitle: 'Handoff thresholds',
        settingsSummary: 'Health thresholds for turns, steps, context, tokens and cold-cache boost',
        settingsHint: 'Higher levels update when an indicator crosses its threshold. Saving applies on the next evaluation without reloading the plugin.',
        settingsGroupTurns: 'Turns',
        settingsGroupSteps: 'Steps',
        settingsGroupContext: 'Context ratio',
        settingsGroupContextTokens: 'Context tokens',
        settingsGroupCold: 'Cold-cache boost',
        settingsWatch: 'Watch',
        settingsRecommended: 'Recommended',
        settingsUrgent: 'Urgent',
        settingsUnitTurns: 'turns',
        settingsUnitSteps: 'steps',
        settingsUnitPercent: '%',
        settingsUnitTokens: 'tokens',
        settingsColdHint: '0 disables; higher values warn earlier when cache hits are low (0–4).',
        settingsSave: 'Save',
        settingsSaving: 'Saving…',
        settingsReset: 'Reset to defaults',
        settingsResetting: 'Resetting…',
        settingsSaved: 'Saved. Applies on the next evaluation.',
        settingsSaveRejected: 'Save was refused. Check the values or refresh and try again.',
        settingsSaveFailed: 'Save failed. Try again.',
        settingsResetDone: 'Thresholds reset to defaults.',
        settingsResetRejected: 'Reset was refused. Refresh and try again.',
        settingsResetFailed: 'Reset failed. Try again.',
        settingsLoading: 'Loading thresholds…',
        settingsUnavailable: 'Plugin configuration is unavailable.',
        settingsReadOnly: 'This configuration is read-only.',
        settingsErrorNumber: 'Enter a number for “{field}”.',
        settingsErrorInteger: '“{field}” must be an integer.',
        settingsErrorRange: '“{field}” must be between {min} and {max}.',
        settingsErrorOrder: '“{group}” must satisfy Watch ≤ Recommended ≤ Urgent.',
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

    // Host projection options (profile config) remain optional display controls.
    function normalizePercentMode(value) {
      return value === 'always' || value === 'never' ? value : 'auto'
    }

    // Threshold form shown by the Plugin Manager in the row config slot. The
    // package's Config export supplies the namespace (`session-handoff`); this
    // client half only renders the fields and sends profile patch operations.
    const SETTINGS_GROUPS = [
      {
        id: 'turns',
        labelKey: 'settingsGroupTurns',
        unitKey: 'settingsUnitTurns',
        fields: [
          { key: 'turnsWatch', labelKey: 'settingsWatch', min: 0, max: 1000000, step: 1, integer: true },
          { key: 'turnsSoft', labelKey: 'settingsRecommended', min: 0, max: 1000000, step: 1, integer: true },
          { key: 'turnsUrgent', labelKey: 'settingsUrgent', min: 0, max: 1000000, step: 1, integer: true },
        ],
      },
      {
        id: 'steps',
        labelKey: 'settingsGroupSteps',
        unitKey: 'settingsUnitSteps',
        fields: [
          { key: 'stepsWatch', labelKey: 'settingsWatch', min: 0, max: 1000000000, step: 1, integer: true },
          { key: 'stepsSoft', labelKey: 'settingsRecommended', min: 0, max: 1000000000, step: 1, integer: true },
          { key: 'stepsUrgent', labelKey: 'settingsUrgent', min: 0, max: 1000000000, step: 1, integer: true },
        ],
      },
      {
        id: 'context',
        labelKey: 'settingsGroupContext',
        unitKey: 'settingsUnitPercent',
        scale: 100,
        fields: [
          { key: 'contextWatch', labelKey: 'settingsWatch', min: 0, max: 100, step: 1, integer: true },
          { key: 'contextSoft', labelKey: 'settingsRecommended', min: 0, max: 100, step: 1, integer: true },
          { key: 'contextUrgent', labelKey: 'settingsUrgent', min: 0, max: 100, step: 1, integer: true },
        ],
      },
      {
        id: 'contextTokens',
        labelKey: 'settingsGroupContextTokens',
        unitKey: 'settingsUnitTokens',
        fields: [
          { key: 'contextTokensWatch', labelKey: 'settingsWatch', min: 0, max: 1000000000, step: 1000, integer: true },
          { key: 'contextTokensSoft', labelKey: 'settingsRecommended', min: 0, max: 1000000000, step: 1000, integer: true },
          { key: 'contextTokensUrgent', labelKey: 'settingsUrgent', min: 0, max: 1000000000, step: 1000, integer: true },
        ],
      },
      {
        id: 'cold',
        labelKey: 'settingsGroupCold',
        fields: [{ key: 'coldCacheBoost', labelKey: null, min: 0, max: 4, step: 0.05, integer: false }],
      },
    ]

    const SETTINGS_FIELDS = SETTINGS_GROUPS.flatMap((group) =>
      group.fields.map((field) => ({ group, field })),
    )

    function formatText(template, values) {
      let out = String(template)
      for (const [key, value] of Object.entries(values)) {
        out = out.replaceAll(`{${key}}`, String(value))
      }
      return out
    }

    function settingsDisplayValue(group, field, raw) {
      const number = Number(raw)
      if (!Number.isFinite(number)) return ''
      if (group.scale) return String(Math.round(number * group.scale * 100) / 100)
      return String(number)
    }

    function settingsFieldLabel(group, field, t) {
      return field.labelKey === null
        ? t(group.labelKey)
        : `${t(group.labelKey)} · ${t(field.labelKey)}`
    }

    function evaluateSettings(value, drafts, t) {
      const values = {}
      const ops = []
      const source = value !== null && typeof value === 'object' ? value : {}
      for (const group of SETTINGS_GROUPS) {
        for (const field of group.fields) {
          const label = settingsFieldLabel(group, field, t)
          const display = Object.prototype.hasOwnProperty.call(drafts, field.key)
            ? drafts[field.key]
            : settingsDisplayValue(group, field, source[field.key])
          const text = typeof display === 'string' ? display.trim() : ''
          if (text === '' || !Number.isFinite(Number(text))) {
            return {
              ok: false,
              error: formatText(t('settingsErrorNumber'), { field: label }),
              badField: field.key,
              ops: [],
              values,
            }
          }
          const number = Number(text)
          if (field.integer === true && !Number.isInteger(number)) {
            return {
              ok: false,
              error: formatText(t('settingsErrorInteger'), { field: label }),
              badField: field.key,
              ops: [],
              values,
            }
          }
          if (number < field.min || number > field.max) {
            return {
              ok: false,
              error: formatText(t('settingsErrorRange'), {
                field: label,
                min: field.min,
                max: field.max,
              }),
              badField: field.key,
              ops: [],
              values,
            }
          }
          const normalized = group.scale
            ? Math.round((number / group.scale) * 10000) / 10000
            : number
          values[field.key] = normalized
          if (Object.prototype.hasOwnProperty.call(drafts, field.key)) {
            const current = Number(source[field.key])
            if (!Number.isFinite(current) || Math.abs(current - normalized) > 1e-12) {
              ops.push({ op: 'set', path: [field.key], value: normalized })
            }
          }
        }
        if (group.fields.length === 3) {
          const watch = values[group.fields[0].key]
          const soft = values[group.fields[1].key]
          const urgent = values[group.fields[2].key]
          if (watch > soft || soft > urgent) {
            return {
              ok: false,
              error: formatText(t('settingsErrorOrder'), { group: t(group.labelKey) }),
              badField: null,
              ops: [],
              values,
            }
          }
        }
      }
      return { ok: true, error: '', badField: null, ops, values }
    }

    function HandoffSettings(props) {
      const { view, form, t } = props
      const idPrefix = typeof props.idPrefix === 'string' && props.idPrefix !== ''
        ? props.idPrefix
        : 'dsh-handoff-config'
      const [drafts, setDrafts] = React.useState({})
      const [notice, setNotice] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const style = h('style', { key: 'dsh-handoff-settings-styles' }, styles)

      if (view === 'summary') return t('settingsSummary')

      const state = form !== null && typeof form === 'object' ? form.state : undefined
      const status = typeof state?.status === 'string' ? state.status : 'unavailable'
      if (status !== 'ready' || state?.value === undefined || state.value === null) {
        const message = status === 'loading' ? t('settingsLoading') : t('settingsUnavailable')
        return h(
          'div',
          {
            className: 'dsh-handoff-settings dsh-handoff-settings-state',
            'data-status': status,
          },
          style,
          h('p', { className: 'dsh-handoff-settings-hint', role: 'status' }, message),
        )
      }

      const writable = state.writable === true && typeof form.mutate === 'function'
      const disabled = !writable || busy !== ''
      const checked = evaluateSettings(state.value, drafts, t)
      const revision = state.revision

      const updateField = (field) => (event) => {
        const next = event?.target?.value
        setNotice(null)
        setDrafts((previous) => ({
          ...(previous !== null && typeof previous === 'object' ? previous : {}),
          [field.key]: next === undefined || next === null ? '' : String(next),
        }))
      }

      const save = async () => {
        if (disabled || !checked.ok || checked.ops.length === 0) return
        const snapshot = { ...drafts }
        setBusy('save')
        try {
          const accepted = await form.mutate(checked.ops, revision)
          if (accepted === true) {
            setDrafts(snapshot)
            setNotice({ kind: 'ok', text: t('settingsSaved') })
          } else {
            setNotice({ kind: 'error', text: t('settingsSaveRejected') })
          }
        } catch {
          setNotice({ kind: 'error', text: t('settingsSaveFailed') })
        } finally {
          setBusy('')
        }
      }

      const reset = async () => {
        if (disabled) return
        setBusy('reset')
        try {
          const accepted = await form.mutate(
            SETTINGS_FIELDS.map(({ field }) => ({ op: 'unset', path: [field.key] })),
            revision,
          )
          if (accepted === true) {
            setDrafts({})
            setNotice({ kind: 'ok', text: t('settingsResetDone') })
          } else {
            setNotice({ kind: 'error', text: t('settingsResetRejected') })
          }
        } catch {
          setNotice({ kind: 'error', text: t('settingsResetFailed') })
        } finally {
          setBusy('')
        }
      }

      return h(
        'div',
        {
          className: 'dsh-handoff-settings',
          'data-status': status,
          'aria-busy': busy !== '' ? 'true' : undefined,
        },
        style,
        h('p', { id: `${idPrefix}-hint`, className: 'dsh-handoff-settings-hint' }, t('settingsHint')),
        ...SETTINGS_GROUPS.map((group) => {
          const isCold = group.id === 'cold'
          return h(
            'fieldset',
            { className: 'dsh-handoff-settings-group', key: group.id },
            h('legend', { className: 'dsh-handoff-settings-legend' }, t(group.labelKey)),
            h(
              'div',
              { className: 'dsh-handoff-settings-grid' },
              ...group.fields.map((field) => {
                const inputId = `${idPrefix}-${field.key}`
                const display = Object.prototype.hasOwnProperty.call(drafts, field.key)
                  ? drafts[field.key]
                  : settingsDisplayValue(group, field, state.value[field.key])
                const visualLabel = field.labelKey === null ? t(group.labelKey) : t(field.labelKey)
                return h(
                  'label',
                  { className: 'dsh-handoff-settings-field', htmlFor: inputId, key: field.key },
                  h('span', { className: 'dsh-handoff-settings-label' }, visualLabel),
                  h(
                    'span',
                    { className: 'dsh-handoff-settings-control' },
                    h('input', {
                      id: inputId,
                      className: 'dsh-handoff-settings-input',
                      type: 'number',
                      inputMode: field.integer ? 'numeric' : 'decimal',
                      min: field.min,
                      max: field.max,
                      step: field.step,
                      value: display,
                      disabled,
                      'aria-label': settingsFieldLabel(group, field, t),
                      'aria-invalid': !checked.ok && checked.badField === field.key ? 'true' : undefined,
                      onChange: updateField(field),
                    }),
                    group.unitKey
                      ? h('span', { className: 'dsh-handoff-settings-unit' }, t(group.unitKey))
                      : null,
                  ),
                )
              }),
            ),
            isCold
              ? h('p', { className: 'dsh-handoff-settings-field-hint' }, t('settingsColdHint'))
              : null,
          )
        }),
        !writable
          ? h('p', { className: 'dsh-handoff-settings-note', role: 'status' }, t('settingsReadOnly'))
          : null,
        !checked.ok
          ? h('p', { className: 'dsh-handoff-settings-error', role: 'alert' }, checked.error)
          : null,
        notice
          ? h(
              'p',
              {
                className:
                  notice.kind === 'error'
                    ? 'dsh-handoff-settings-error'
                    : 'dsh-handoff-settings-note',
                role: notice.kind === 'error' ? 'alert' : 'status',
                'aria-live': 'polite',
              },
              notice.text,
            )
          : null,
        h(
          'div',
          { className: 'dsh-handoff-settings-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-handoff-button dsh-handoff-button-secondary dsh-handoff-settings-reset',
              disabled,
              onClick: reset,
            },
            busy === 'reset' ? t('settingsResetting') : t('settingsReset'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-handoff-button dsh-handoff-button-primary dsh-handoff-settings-save',
              disabled: disabled || !checked.ok || checked.ops.length === 0,
              onClick: save,
            },
            busy === 'save' ? t('settingsSaving') : t('settingsSave'),
          ),
        ),
      )
    }

    const UNAVAILABLE_CONFIG = Object.freeze({
      status: 'unavailable',
      value: undefined,
      revision: undefined,
      writable: false,
    })

    // One recommended threshold rendered exactly where the panel shows it.
    // Clicking / tapping the dashed value swaps it for a compact number input;
    // Enter or blur commits through the shared config controller, Esc cancels.
    function ThresholdControl(props) {
      const { group, field, display, unit, threshold, t } = props
      const label = settingsFieldLabel(group, field, t)
      if (threshold?.editKey === field.key) {
        return h(
          'span',
          { className: 'dsh-handoff-threshold-editor' },
          h('input', {
            id: `dsh-handoff-panel-threshold-${field.key}`,
            className: 'dsh-handoff-threshold-input',
            'data-threshold': field.key,
            type: 'number',
            inputMode: field.integer ? 'numeric' : 'decimal',
            min: field.min,
            max: field.max,
            step: field.step,
            value: threshold.draft,
            disabled: threshold.busy === true,
            autoFocus: true,
            spellCheck: false,
            'aria-label': label,
            'aria-invalid': threshold.errorField === field.key ? 'true' : undefined,
            onChange: (event) => threshold.onChange(event?.target?.value),
            onBlur: () => threshold.onCommit(field.key),
            onKeyDown: (event) => {
              if (event?.key === 'Enter') {
                event.preventDefault?.()
                event.stopPropagation?.()
                return threshold.onCommit(field.key)
              }
              if (event?.key === 'Escape') {
                event.preventDefault?.()
                event.stopPropagation?.()
                threshold.onCancel()
              }
              return undefined
            },
          }),
          unit ? h('span', { className: 'dsh-handoff-threshold-unit' }, unit) : null,
        )
      }
      return h(
        'button',
        {
          type: 'button',
          className: 'dsh-handoff-threshold-trigger',
          'data-threshold': field.key,
          disabled: threshold?.canEdit !== true,
          title: threshold?.canEdit === true ? t('thresholdEdit') : threshold?.hint,
          'aria-label': `${label}：${display}`,
          onClick: () => threshold?.onBegin(field.key),
        },
        display,
      )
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

    function formatTokens(value) {
      const count = Math.max(0, Number(value) || 0)
      if (count >= 1000000) {
        const millions = count / 1000000
        return `${millions >= 10 ? Math.round(millions) : millions.toFixed(1).replace(/\.0$/, '')}M`
      }
      if (count >= 1000) {
        const thousands = count / 1000
        return `${thousands >= 100 ? Math.round(thousands) : thousands.toFixed(1).replace(/\.0$/, '')}k`
      }
      return String(Math.round(count))
    }

    function knownLevel(level) {
      return level === 'watch' || level === 'recommended' || level === 'urgent' ? level : 'low'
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

    function MetricBar({ id, metric, view, t, threshold }) {
      const info = metricValue(id, metric, view)
      const ratio = Math.max(0, Math.min(1, info.value / (info.urgent || 1)))
      const softRatio = Math.max(0, Math.min(1, info.soft / (info.urgent || 1)))
      // Colour this bar by its own metric. For context that is the raw ratio:
      // an absolute Token threshold or a cold-cache boost must not paint a tiny
      // ratio bar amber. Those drivers are shown separately below.
      const color = LEVEL_COLOR[id === 'context'
        ? levelOf(info.value, Number(metric.watch) || 0, info.soft, info.urgent)
        : knownLevel(metric.level)] ?? LEVEL_COLOR.low
      const label = id === 'turns' ? t('turns') : id === 'steps' ? t('steps') : t('context')
      const softFieldKey = id === 'turns' ? 'turnsSoft' : id === 'steps' ? 'stepsSoft' : 'contextSoft'
      const thresholdControl = (fieldKey, display, unit) => {
        const entry = SETTINGS_FIELDS.find(({ field }) => field.key === fieldKey)
        if (entry === undefined) return display
        return h(ThresholdControl, {
          key: fieldKey,
          group: entry.group,
          field: entry.field,
          display,
          unit,
          threshold,
          t,
        })
      }
      let details = null
      if (id === 'context') {
        const rows = []
        const tokenCount = Math.max(0, Number(view.tokenCount) || 0)
        const tokenWatch = Number(view.contextTokensWatch) || 0
        const tokenSoft = Number(view.contextTokensSoft) || 0
        const tokenUrgent = Number(view.contextTokensUrgent) || 0
        if (tokenSoft > 0) {
          const tokenLevel = knownLevel(view.tokenLevel)
          rows.push(h(
            'div',
            {
              className: 'dsh-handoff-metric-detail dsh-handoff-metric-token',
              title: t('tokenThresholds')
                .replace('{watch}', formatTokens(tokenWatch))
                .replace('{soft}', formatTokens(tokenSoft))
                .replace('{urgent}', formatTokens(tokenUrgent)),
            },
            h('span', { className: 'dsh-handoff-metric-label' }, t('token')),
            h('span', { className: 'dsh-handoff-metric-value', style: { color: LEVEL_COLOR[tokenLevel] ?? LEVEL_COLOR.low } },
              h('span', { className: 'dsh-handoff-metric-current' }, formatTokens(tokenCount)),
              h('span', { className: 'dsh-handoff-metric-sep' }, ' / '),
              thresholdControl('contextTokensSoft', formatTokens(tokenSoft), 'token')),
          ))
        }
        const rawRatio = Number(view.ratio) || 0
        const effectiveRatio = Number(view.effectiveRatio)
        if (Number.isFinite(effectiveRatio) && effectiveRatio > rawRatio + 0.005) {
          const effectiveLevel = view.ratioLevel === undefined || view.ratioLevel === null
            ? levelOf(effectiveRatio, Number(metric.watch) || 0, info.soft, info.urgent)
            : knownLevel(view.ratioLevel)
          rows.push(h(
            'div',
            { className: 'dsh-handoff-metric-detail dsh-handoff-metric-effective' },
            h('span', { className: 'dsh-handoff-metric-label' }, t('effectiveContext')),
            h('span', { className: 'dsh-handoff-metric-value', style: { color: LEVEL_COLOR[effectiveLevel] ?? LEVEL_COLOR.low } }, pct(effectiveRatio)),
          ))
        }
        if (rows.length > 0) details = h('div', { className: 'dsh-handoff-metric-details' }, ...rows)
      }
      return h(
        'div',
        { className: 'dsh-handoff-metric', 'data-metric': id },
        h(
          'div',
          { className: 'dsh-handoff-metric-head' },
          h('span', { className: 'dsh-handoff-metric-label' }, label),
          h(
            'span',
            { className: 'dsh-handoff-metric-value' },
            h('strong', { className: 'dsh-handoff-metric-current' }, info.display),
            h('span', { className: 'dsh-handoff-metric-sep' }, ' / '),
            thresholdControl(softFieldKey, info.softDisplay, id === 'context' ? '%' : ''),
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
        details,
      )
    }

    function HandoffStrip(props) {
      const { useProjection, inputActions, sessionId, t, getUiWorkspace, getSessions, getConfigForms } = props
      const view = useProjection(PROJECTION_KEY)
      // The composer panel and the plugin settings page read and write the
      // same Host config entry through Client's shared ConfigFormController.
      // The module declares configForms in its inject contract so this service
      // is already present when the panel mounts; failures still degrade to a
      // clear read-only hint instead of breaking the dock.
      const configController = React.useMemo(() => {
        try {
          const service = typeof getConfigForms === 'function' ? getConfigForms() : undefined
          if (service === null || service === undefined || typeof service.get !== 'function') return null
          const found = service.get(SETTINGS_NAMESPACE)
          return found !== null && typeof found === 'object' ? found : null
        } catch {
          return null
        }
      }, [getConfigForms])
      const subscribeConfig = React.useCallback(
        (listener) => {
          if (configController !== null && typeof configController.subscribe === 'function') {
            const stop = configController.subscribe(listener)
            return typeof stop === 'function' ? stop : () => {}
          }
          return () => {}
        },
        [configController],
      )
      const getConfigSnapshot = React.useCallback(() => {
        if (configController === null || typeof configController.getSnapshot !== 'function') return UNAVAILABLE_CONFIG
        try {
          const snapshot = configController.getSnapshot()
          return snapshot !== null && typeof snapshot === 'object' ? snapshot : UNAVAILABLE_CONFIG
        } catch {
          return UNAVAILABLE_CONFIG
        }
      }, [configController])
      const configState = React.useSyncExternalStore(subscribeConfig, getConfigSnapshot, getConfigSnapshot)
      const [open, setOpen] = React.useState(false)
      const [sent, setSent] = React.useState(false)
      const [preset, setPreset] = React.useState('')
      const [model, setModel] = React.useState('')
      const [editing, setEditing] = React.useState(false)
      const [draftPrompt, setDraftPrompt] = React.useState('')
      const [customPrompt, setCustomPrompt] = React.useState(readStoredPrompt())
      const [thresholdEdit, setThresholdEdit] = React.useState('')
      const [thresholdDraft, setThresholdDraft] = React.useState('')
      const [thresholdNotice, setThresholdNotice] = React.useState(null)
      const [thresholdBusy, setThresholdBusy] = React.useState(false)
      const thresholdInFlight = React.useRef(false)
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
        ? view.models.filter((row) => row !== null && typeof row === 'object' && typeof row.id === 'string' && row.id !== '')
        : []
      const showTurns = view?.showTurns !== false
      const showSteps = view?.showSteps !== false
      const showContext = view?.showContext !== false
      const percentDisplay = normalizePercentMode(view?.percentDisplay)
      const metrics = (Array.isArray(view?.metrics) ? view.metrics : []).filter((metric) =>
        metric?.id === 'turns'
          ? showTurns
          : metric?.id === 'steps'
            ? showSteps
            : metric?.id === 'context'
              ? showContext
              : true,
      )
      const showPercent = showContext && (
        percentDisplay === 'always'
          ? true
          : percentDisplay === 'never'
            ? false
            : level !== 'low'
      )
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
          .replaceAll('{pct}', pct(ratio))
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
      }, [activePrompt, inputActions, level, model, models, preset, presets, ratio, step, succeeded, t, turn])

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

      const thresholdCanEdit =
        configController !== null &&
        typeof configController.mutate === 'function' &&
        configState.status === 'ready' &&
        configState.writable === true &&
        configState.value !== null &&
        typeof configState.value === 'object'
      const thresholdHint = configState.status === 'loading'
        ? t('settingsLoading')
        : configState.status !== 'ready' || configState.value === null || typeof configState.value !== 'object'
          ? t('settingsUnavailable')
          : configController === null || typeof configController.mutate !== 'function' || configState.writable !== true
            ? t('settingsReadOnly')
            : t('thresholdEditHint')

      const beginThresholdEdit = (fieldKey) => {
        if (!thresholdCanEdit || thresholdBusy || thresholdInFlight.current) return
        const entry = SETTINGS_FIELDS.find(({ field }) => field.key === fieldKey)
        if (entry === undefined) return
        setThresholdEdit(fieldKey)
        setThresholdDraft(settingsDisplayValue(entry.group, entry.field, configState.value[fieldKey]))
        setThresholdNotice(null)
      }

      const updateThresholdDraft = (value) => {
        setThresholdDraft(value === undefined || value === null ? '' : String(value))
        if (thresholdNotice?.kind === 'error') setThresholdNotice(null)
      }

      const cancelThresholdEdit = () => {
        if (thresholdInFlight.current) return
        setThresholdEdit('')
        setThresholdDraft('')
        setThresholdNotice(null)
      }

      const saveThreshold = async (fieldKey) => {
        if (thresholdInFlight.current) return
        if (!thresholdCanEdit) {
          setThresholdNotice({ kind: 'error', text: thresholdHint })
          return
        }
        // Reuse the same validator as the plugin settings form: it checks every
        // threshold, sends only the edited field, and fences writes by revision.
        const checked = evaluateSettings(configState.value, { [fieldKey]: thresholdDraft }, t)
        if (!checked.ok) {
          setThresholdNotice({ kind: 'error', text: checked.error, field: checked.badField ?? fieldKey })
          return
        }
        if (checked.ops.length === 0) {
          setThresholdEdit('')
          setThresholdDraft('')
          setThresholdNotice(null)
          return
        }
        thresholdInFlight.current = true
        setThresholdBusy(true)
        try {
          const accepted = await configController.mutate(checked.ops, configState.revision)
          if (accepted === true) {
            setThresholdEdit('')
            setThresholdDraft('')
            setThresholdNotice({ kind: 'ok', text: t('thresholdSaved') })
          } else {
            setThresholdNotice({ kind: 'error', text: t('settingsSaveRejected'), field: fieldKey })
          }
        } catch {
          setThresholdNotice({ kind: 'error', text: t('settingsSaveFailed'), field: fieldKey })
        } finally {
          thresholdInFlight.current = false
          setThresholdBusy(false)
        }
      }

      const threshold = {
        editKey: thresholdEdit,
        draft: thresholdDraft,
        busy: thresholdBusy,
        canEdit: thresholdCanEdit,
        hint: thresholdHint,
        errorField: thresholdNotice?.kind === 'error' ? thresholdNotice.field : '',
        onBegin: beginThresholdEdit,
        onChange: updateThresholdDraft,
        onCommit: saveThreshold,
        onCancel: cancelThresholdEdit,
      }

      const tokenCount = Math.max(0, Number(view?.tokenCount) || 0)
      const tokenLevel = knownLevel(view?.tokenLevel)
      const tokenMeta = showContext && tokenCount > 0 && tokenLevel !== 'low'
        ? ` · ${t('token')} ${formatTokens(tokenCount)}`
        : ''
      const effectiveRatio = Number(view?.effectiveRatio)
      const effectiveMeta = showContext && Number.isFinite(effectiveRatio) && effectiveRatio > ratio + 0.005
        ? ` · ${t('effectiveContext')} ${pct(effectiveRatio)}`
        : ''
      const barMeta = [
        showContext ? `${t('context')} ${pct(ratio)}${tokenMeta}${effectiveMeta}` : '',
        showTurns ? `${t('turns')} ${turn}` : '',
        showSteps ? `${t('steps')} ${step}` : '',
      ].filter((part) => part !== '').join(' · ')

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
              h('strong', { className: 'dsh-handoff-pop-title' }, t('title')),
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
              { className: 'dsh-handoff-status' },
              h('span', { className: 'dsh-handoff-dot', style: { background: accent, color: accent } }),
              h(
                'div',
                { className: 'dsh-handoff-status-copy' },
                h('strong', null, statusLabel),
                h('p', null, succeeded ? t('doneDesc') : levelDesc(t, level)),
              ),
            ),
            metrics.length > 0 &&
              h(
                'div',
                { className: 'dsh-handoff-metrics' },
                ...metrics.map((metric) =>
                  h(MetricBar, { key: metric.id, id: metric.id, metric, view, t, threshold }),
                ),
              ),
            metrics.length > 0 &&
              h('p', { className: 'dsh-handoff-threshold-hint' }, thresholdHint),
            thresholdNotice &&
              h(
                'p',
                {
                  className: `dsh-handoff-threshold-notice dsh-handoff-threshold-${thresholdNotice.kind}`,
                  role: thresholdNotice.kind === 'error' ? 'alert' : 'status',
                  'aria-live': 'polite',
                },
                thresholdNotice.text,
              ),
            h(
              'details',
              { className: 'dsh-handoff-more' },
              h('summary', { className: 'dsh-handoff-more-summary' }, t('moreOptions')),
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
                  onClick: canOpen ? openNewSession : requestHandoff,
                  disabled: canOpen ? false : inputActions === undefined || succeeded || pending,
                  title: inputActions === undefined ? t('unavailable') : undefined,
                },
                canOpen ? t('openNew') : succeeded ? t('done') : pending ? t('handoff') : level === 'low' ? t('early') : t('now'),
              ),
            ),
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
              : barMeta === ''
                ? t('title')
                : `${t('title')} · ${barMeta}`,
            title: canOpen
              ? `${t('openNew')} · ${view.newSessionId}`
              : barMeta === ''
                ? levelLabel(t, level)
                : `${levelLabel(t, level)} · ${barMeta}`,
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
          !canOpen && showPercent && h('span', { className: 'dsh-handoff-pct' }, pct(ratio)),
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
        position: absolute;
        right: 0;
        bottom: calc(100% + 10px);
        left: auto;
        width: min(344px, calc(100vw - 24px));
        z-index: 40;
        max-height: min(74vh, 600px);
        overflow: auto;
        box-sizing: border-box;
        padding: 14px;
        border: 0.5px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1));
        border-radius: var(--dsw-radius-lg, 16px);
        background: var(--dsw-menu-surface-fill, var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-base, #fff)));
        -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter, blur(28px) saturate(140%));
        backdrop-filter: var(--dsw-menu-backdrop-filter, blur(28px) saturate(140%));
        box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, .14));
        scrollbar-width: thin;
        animation: dsh-handoff-pop-in .18s cubic-bezier(.2, .8, .2, 1);
      }
      @keyframes dsh-handoff-pop-in {
        from { opacity: 0; transform: translateY(6px) scale(.985); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      @media (prefers-reduced-motion: reduce) {
        .dsh-handoff-pop { animation: none; }
        .dsh-handoff-fill, .dsh-handoff-more-summary::after { transition: none; }
      }
      .dsh-handoff-pop-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        margin-bottom: 10px;
        padding: 0 2px;
      }
      .dsh-handoff-pop-title {
        font-size: 14px;
        font-weight: 600;
        letter-spacing: 0;
        line-height: 1.3;
      }
      .dsh-handoff-icon-button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        border: 0;
        border-radius: var(--dsw-radius-sm, 8px);
        background: transparent;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.55));
        font-size: 18px;
        line-height: 1;
        cursor: pointer;
        transition: background .16s ease, color .16s ease;
      }
      .dsh-handoff-icon-button:hover {
        background: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06));
        color: var(--dsw-alias-label-primary, #1a1a1a);
      }
      .dsh-handoff-status {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 10px 12px;
        border: 0.5px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1));
        border-radius: var(--dsw-radius-md, 12px);
        background: color-mix(in srgb, var(--dsw-alias-label-primary, #1a1a1a) 3.5%, transparent);
        margin-bottom: 12px;
      }
      .dsh-handoff-dot {
        width: 7px;
        height: 7px;
        border-radius: 999px;
        margin-top: 5px;
        flex: 0 0 auto;
        box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 16%, transparent);
      }
      .dsh-handoff-status-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .dsh-handoff-status-copy strong {
        color: var(--dsw-alias-label-primary, #1a1a1a);
        font-size: 12.5px;
        font-weight: 600;
        line-height: 1.35;
      }
      .dsh-handoff-status-copy p {
        margin: 0;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
        font-size: 11px;
        line-height: 1.5;
      }
      .dsh-handoff-metrics {
        display: flex;
        flex-direction: column;
        gap: 11px;
        margin-bottom: 8px;
        padding: 0 2px;
      }
      .dsh-handoff-more {
        margin-bottom: 10px;
        padding: 2px 0 0;
        border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,.04));
      }
      .dsh-handoff-more-summary {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 32px;
        padding: 0 6px;
        border-radius: var(--dsw-radius-sm, 8px);
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        list-style: none;
        user-select: none;
        transition: background .16s ease, color .16s ease;
      }
      .dsh-handoff-more-summary::-webkit-details-marker { display: none; }
      .dsh-handoff-more-summary::after {
        content: '';
        flex: 0 0 auto;
        width: 6px;
        height: 6px;
        margin-right: 2px;
        border-right: 1.5px solid currentColor;
        border-bottom: 1.5px solid currentColor;
        transform: rotate(45deg) translate(-1px, -1px);
        transition: transform .18s ease;
      }
      .dsh-handoff-more[open] > .dsh-handoff-more-summary::after {
        transform: rotate(225deg) translate(-1px, -1px);
      }
      .dsh-handoff-more-summary:hover {
        background: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06));
        color: var(--dsw-alias-label-primary, #1a1a1a);
      }
      .dsh-handoff-more-summary:focus-visible {
        outline: 2px solid var(--dsw-static-blue-500, #2563eb);
        outline-offset: 1px;
      }
      .dsh-handoff-more[open] > .dsh-handoff-more-summary { margin-bottom: 8px; }
      .dsh-handoff-more .dsh-handoff-prompt:last-child { margin-bottom: 0; }
      .dsh-handoff-mode {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 5px;
        margin-bottom: 8px;
        padding: 8px 10px;
        border: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,.04));
        border-radius: var(--dsw-radius-md, 12px);
        background: color-mix(in srgb, var(--dsw-alias-label-primary, #1a1a1a) 3%, transparent);
        font-size: 11px;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
      }
      .dsh-handoff-mode-label {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 5px;
        min-width: 0;
        font-size: 11px;
        font-weight: 500;
      }
      .dsh-handoff-mode-select {
        width: 100%;
        min-height: 30px;
        max-width: none;
        box-sizing: border-box;
        padding: 0 9px;
        border: 0.5px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1));
        border-radius: var(--dsw-radius-sm, 8px);
        background: var(--dsw-alias-bg-layer-1, #fff);
        color: var(--dsw-alias-label-primary, #1a1a1a);
        font: inherit;
        font-size: 12px;
      }
      .dsh-handoff-mode-select:focus-visible {
        outline: 2px solid var(--dsw-static-blue-500, #2563eb);
        outline-offset: 1px;
      }
      .dsh-handoff-mode-hint { font-size: 10.5px; opacity: .72; line-height: 1.4; }
      .dsh-handoff-metric-head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 6px;
        font-size: 12px;
      }
      .dsh-handoff-metric-label {
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
        font-weight: 500;
        white-space: nowrap;
      }
      .dsh-handoff-metric-value {
        display: inline-flex;
        align-items: baseline;
        justify-content: flex-end;
        min-width: 0;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .dsh-handoff-metric-current { font-size: 12px; font-weight: 600; letter-spacing: 0; }
      .dsh-handoff-metric-value strong { font-size: 12px; font-weight: 600; }
      .dsh-handoff-metric-sep { color: var(--dsw-alias-label-tertiary, rgba(0,0,0,.35)); }
      .dsh-handoff-metric-soft { color: var(--dsw-alias-label-secondary, rgba(0,0,0,.45)); }
      .dsh-handoff-metric-details {
        display: flex;
        flex-direction: column;
        gap: 5px;
        margin-top: 8px;
        padding-top: 8px;
        border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,.04));
      }
      .dsh-handoff-metric-detail {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        padding-left: 0;
        border-left: 0;
        font-size: 11px;
        line-height: 1.45;
      }
      .dsh-handoff-metric-detail .dsh-handoff-metric-value {
        min-width: 0;
        text-align: right;
        font-variant-numeric: tabular-nums;
        overflow-wrap: anywhere;
      }
      .dsh-handoff-track {
        position: relative;
        height: 5px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--dsw-alias-bg-layer-2, rgba(0,0,0,.08)) 78%, transparent);
        overflow: hidden;
      }
      .dsh-handoff-fill {
        position: absolute;
        left: 0;
        top: 0;
        bottom: 0;
        border-radius: 999px;
        transition: width .28s cubic-bezier(.2, .8, .2, 1), background .18s ease;
      }
      .dsh-handoff-marker {
        position: absolute;
        top: 0;
        bottom: 0;
        width: 1px;
        background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 28%, transparent);
        opacity: .7;
      }
      .dsh-handoff-threshold-hint {
        margin: -1px 2px 10px;
        color: var(--dsw-alias-label-tertiary, rgba(0,0,0,.45));
        font-size: 10.5px;
        line-height: 1.5;
      }
      .dsh-handoff-threshold-notice {
        margin: -4px 0 12px;
        padding: 7px 10px;
        border-radius: 9px;
        font-size: 11px;
        line-height: 1.5;
        overflow-wrap: anywhere;
      }
      .dsh-handoff-threshold-ok {
        border: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary, #16a34a) 28%, transparent);
        background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #16a34a) 8%, transparent);
        color: var(--dsw-alias-state-success-primary, #16a34a);
      }
      .dsh-handoff-threshold-error {
        border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 30%, transparent);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 7%, transparent);
        color: var(--dsw-alias-state-error-primary, #dc2626);
      }
      .dsh-handoff-threshold-trigger {
        display: inline-flex;
        align-items: baseline;
        margin: 0;
        padding: 1px 4px;
        border: 0;
        border-bottom: 1px dashed color-mix(in srgb, currentColor 42%, transparent);
        border-radius: 5px 5px 3px 3px;
        background: transparent;
        color: inherit;
        font: inherit;
        font-variant-numeric: tabular-nums;
        line-height: 1.35;
        cursor: pointer;
        transition: background .15s ease, border-color .15s ease, color .15s ease;
      }
      .dsh-handoff-metric-head .dsh-handoff-threshold-trigger {
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.62));
      }
      .dsh-handoff-threshold-trigger:hover:not(:disabled) {
        background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.05));
        border-bottom-color: currentColor;
      }
      .dsh-handoff-metric-head .dsh-handoff-threshold-trigger:hover:not(:disabled) {
        color: var(--dsw-alias-label-primary, #1a1a1a);
      }
      .dsh-handoff-threshold-trigger:disabled {
        opacity: .55;
        border-bottom-color: transparent;
        cursor: default;
      }
      .dsh-handoff-threshold-trigger:focus-visible {
        outline: 2px solid var(--dsw-static-blue-500, #2563eb);
        outline-offset: 1px;
      }
      .dsh-handoff-threshold-editor {
        display: inline-flex;
        align-items: baseline;
        gap: 4px;
      }
      .dsh-handoff-threshold-input {
        width: 58px;
        height: 24px;
        box-sizing: border-box;
        padding: 0 5px;
        border: 1px solid var(--dsw-static-blue-500, #2563eb);
        border-radius: 6px;
        background: var(--dsw-alias-bg-layer-1, #fff);
        color: var(--dsw-alias-label-primary, #1a1a1a);
        font: inherit;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        outline: 3px solid color-mix(in srgb, var(--dsw-static-blue-500, #2563eb) 16%, transparent);
      }
      .dsh-handoff-threshold-input[data-threshold="contextTokensSoft"] { width: 88px; }
      .dsh-handoff-threshold-input[aria-invalid="true"] {
        border-color: var(--dsw-alias-state-error-primary, #dc2626);
        outline-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 16%, transparent);
      }
      .dsh-handoff-threshold-unit {
        color: var(--dsw-alias-label-tertiary, rgba(0,0,0,.45));
        font-size: 10px;
      }
      .dsh-handoff-prompt {
        margin-bottom: 8px;
        padding: 11px 12px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
        border-radius: 12px;
        background: color-mix(in srgb, var(--dsw-alias-bg-layer-1, #fff) 40%, transparent);
      }
      .dsh-handoff-prompt-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .dsh-handoff-prompt-head strong { font-size: 12px; font-weight: 600; }
      .dsh-handoff-link {
        padding: 0 2px;
        border: 0;
        background: transparent;
        color: var(--dsw-static-blue-500, #2563eb);
        font: inherit;
        font-size: 11.5px;
        cursor: pointer;
      }
      .dsh-handoff-link:hover { text-decoration: underline; }
      .dsh-handoff-link:disabled { opacity: .45; cursor: default; text-decoration: none; }
      .dsh-handoff-link:focus-visible,
      .dsh-handoff-icon-button:focus-visible {
        outline: 2px solid var(--dsw-static-blue-500, #2563eb);
        outline-offset: 1px;
      }
      .dsh-handoff-prompt-current {
        margin: 5px 0 0;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.6));
        font-size: 11px;
        line-height: 1.55;
      }
      .dsh-handoff-prompt-editor { display: flex; flex-direction: column; gap: 6px; margin-top: 7px; }
      .dsh-handoff-prompt-input {
        width: 100%;
        box-sizing: border-box;
        min-height: 84px;
        max-height: 200px;
        padding: 8px 9px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.16));
        border-radius: 9px;
        background: var(--dsw-alias-bg-layer-1, #fff);
        color: var(--dsw-alias-label-primary, #1a1a1a);
        font: inherit;
        font-size: 12px;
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
        font-size: 10.5px;
        line-height: 1.5;
      }
      .dsh-handoff-prompt-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .dsh-handoff-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 2px;
        padding-top: 10px;
        border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,.04));
      }
      .dsh-handoff-button {
        min-height: 32px;
        padding: 0 12px;
        border-radius: var(--dsw-radius-sm, 8px);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        letter-spacing: 0;
        cursor: pointer;
        transition: transform .12s ease, background .16s ease, color .16s ease;
      }
      .dsh-handoff-button:active:not(:disabled) { transform: translateY(1px); }
      .dsh-handoff-button:disabled { opacity: .5; cursor: default; }
      .dsh-handoff-button:focus-visible {
        outline: 2px solid var(--dsw-static-blue-500, #2563eb);
        outline-offset: 2px;
      }
      .dsh-handoff-button-secondary {
        border: 0.5px solid var(--dsw-alias-border-l3, rgba(0,0,0,.12));
        background: transparent;
        color: var(--dsw-alias-label-primary, #1a1a1a);
      }
      .dsh-handoff-button-secondary:hover { background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.04)); }
      .dsh-handoff-button-primary {
        border: 1px solid transparent;
        background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary, #1f2329));
        color: var(--dsw-alias-label-primary-foreground, #fff);
        box-shadow: none;
      }
      .dsh-handoff-button-primary:hover {
        background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-interactive-bg-active, #e5e7eb));
      }
      .dsh-handoff-settings {
        min-width: 0;
        max-width: 760px;
        color: var(--dsw-alias-label-primary, #1a1a1a);
        font-family: inherit;
        font-size: 12px;
        line-height: 1.5;
      }
      .dsh-handoff-settings-hint {
        margin: 0 0 12px;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
        font-size: 11px;
        line-height: 1.6;
        overflow-wrap: anywhere;
      }
      .dsh-handoff-settings-state { padding: 2px 0; }
      .dsh-handoff-settings-group {
        min-width: 0;
        margin: 0 0 12px;
        padding: 0;
        border: 0;
      }
      .dsh-handoff-settings-legend {
        margin: 0 0 6px;
        padding: 0;
        color: var(--dsw-alias-label-primary, #1a1a1a);
        font-size: 12px;
        font-weight: 600;
        line-height: 1.5;
      }
      .dsh-handoff-settings-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(104px, 1fr));
        gap: 8px;
      }
      .dsh-handoff-settings-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
        font-size: 11px;
      }
      .dsh-handoff-settings-label { overflow-wrap: anywhere; }
      .dsh-handoff-settings-control {
        display: flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
      }
      .dsh-handoff-settings-input {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        min-height: 30px;
        padding: 4px 7px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.14));
        border-radius: 7px;
        background: var(--dsw-alias-bg-layer-1, #fff);
        color: var(--dsw-alias-label-primary, #1a1a1a);
        font: inherit;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
      }
      .dsh-handoff-settings-input:focus-visible {
        outline: 2px solid var(--dsw-static-blue-500, #2563eb);
        outline-offset: 1px;
      }
      .dsh-handoff-settings-input:disabled { opacity: .55; cursor: not-allowed; }
      .dsh-handoff-settings-unit {
        flex: 0 0 auto;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.55));
        font-size: 10px;
        white-space: nowrap;
      }
      .dsh-handoff-settings-field-hint {
        margin: 6px 0 0;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.55));
        font-size: 10px;
        line-height: 1.5;
        overflow-wrap: anywhere;
      }
      .dsh-handoff-settings-note,
      .dsh-handoff-settings-error {
        margin: 8px 0 0;
        padding: 7px 9px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.12));
        border-radius: 8px;
        background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.04));
        font-size: 11px;
        line-height: 1.5;
        overflow-wrap: anywhere;
      }
      .dsh-handoff-settings-note { color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65)); }
      .dsh-handoff-settings-error {
        border-color: var(--dsw-alias-state-error-primary, #dc2626);
        color: var(--dsw-alias-state-error-primary, #dc2626);
      }
      .dsh-handoff-settings-actions {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 12px;
      }
    `

    return {
      // Only the slot registry is required. locale, uiWorkspace and sessions are
      // read defensively so a newer Web shell that renames one cannot stop the
      // strip from mounting.
      inject: ['slots', 'configForms'],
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
        const getConfigForms = () => serviceOf(ctx, 'configForms')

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
                  getConfigForms,
                }),
            ),
          )
        } catch (error) {
          ctx.logger?.warn?.(`session-handoff ui: composer dock unavailable (${String(error)}); the strip stays hidden`)
        }

        try {
          ctx.slots.inject('plugins.row.config', () =>
            ctx.slots.register(
              {
                name: 'plugins.row.config',
                key: SETTINGS_SLOT_KEY,
              },
              (props) => h(HandoffSettings, { ...props, t }),
            ),
          )
        } catch (error) {
          ctx.logger?.warn?.(`session-handoff ui: plugin settings unavailable (${String(error)})`)
        }
      },
    }
  },
})

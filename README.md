# dsh-handoff-session

> 长会话降智前自动交接：子智能体随任务迁移，新会话可选或继承模型与模式，支持 `/handoff` 一键切换、token 自适应阈值与可检索转录。

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供的会话交接插件：压力到阈值时写一份可读的交接文档 + 可搜索的完整转录，在同一工作目录打开新会话并继续工作。

![会话交接面板](assets/screenshots/panel.png)

![子智能体随交接迁移](assets/screenshots/subagents.png)

> 截图是按插件实际组件文案渲染的界面示意图，便于在市场里快速了解功能；实际界面使用 DSH 主题变量。

## 它解决什么

- **长会话变笨之前交接**：轮数、步数、上下文比例、上下文 token 数任一过阈值即提示；上下文比例同时考虑冷 Prompt Cache（缓存命中低时更早交接）。
- **子智能体不丢**：交接时快照本会话的子智能体；仍在运行的先请求打断，未完成的任务写成自包含的接手提示词，交给新会话重新派出。没有子智能体时就是一次普通交接。
- **新会话用对的模型和模式**：面板的「更多选项」里可以直接选下个会话的 Agent 模式与模型；不选时自动继承当前会话正在用的模型。`/handoff` 也支持 `provider/model`。
- **手动接管随时可用**：`/handoff [provider/model] [续接指令]` 立即触发交接，也可以点输入框下方状态条里的「现在交接」。
- **降智前留下证据**：交接文档包含目标、现状、已完成、待办、决策、关键文件、验证结果；完整转录作为 sidecar 文件保存，需要细节时按需 `grep`，不塞爆新会话上下文。
- **阈值随你的习惯调整**：在交接面板的「更多选项 → 交接阈值」里，或在 DSH 插件管理中打开 **Session Handoff** 的设置表单，都能修改轮数、步数、上下文比例/token 数和冷缓存加码；两处共用同一份配置并保持同步，保存后立即热生效，不必重载插件。
- **压力随时可见**：输入框下方常驻用量环，颜色随压力从绿 → 蓝 → 琥珀 → 红变化；百分比默认在 `watch` 及以上显示，低压力时收进悬浮提示（由 profile 的高级显示项控制）。

## 安装

在插件市场搜索 **Session Handoff**（或 `dsh-handoff-session`）安装即可；也可以：

```powershell
npm install -g dsh-handoff-session
```

不对 DSH 版本设限（不声明 `engines.dsh`），已适配 DSH 0.4 工作区的环境目录与自动挂载。本地修改后可用链接安装 / 重启 DSH 生效。

## 使用

1. 正常开会话。上下文/轮数/步数到 `recommended` 时，模型会在下一个可安全停下的检查点调用 `session_handoff`；到 `urgent` 会尽快收尾当前动作后交接。
2. 也可以随时输入 `/handoff`，例如 `/handoff deepseek/deepseek-chat 先跑完回归再收尾`。
3. 输入框下方状态条显示用量环、**会话交接** 与百分比。点击展开面板，直接看到压力状态与「轮数 / 步数 / 上下文」指标（面板上不再有显示开关）：
   - 每个指标只按自己的规则着色：上下文进度条跟随上下文**占比**的阈值（`contextWatch/Soft/Urgent`）；Token 是另一行独立的绝对阈值，显示「当前 Token / 建议阈值」并按自身等级着色，例如「10% 上下文 + 1.1M / 1M Token」时占比条仍是绿色，只有 Token 行是琥珀色；默认 Token 阈值为留意 480k / 建议 1M / 尽快 1.6M；
   - 冷缓存会提高实际占用判断，额外显示「有效上下文」一行；整体状态取轮数、步数、上下文占比、有效上下文与 Token 中的最高等级。输入框下方百分比或提示悬浮文本会同时列出占比、达到提醒级别的 Token 与有效上下文，避免把 Token 提醒误看成占比越线；
   - 想调整什么时候提醒，展开面板的「更多选项」→「交接阈值」即可就地修改轮数、步数、上下文等健康阈值；也可以到 DSH 的 **插件管理 → Session Handoff**，点该插件行上的配置/设置入口修改。两处表单相同，分 5 组共 13 个字段，通过共享配置保持同步；点「保存」后无需重载插件，下一次评估即按新阈值提醒，点「恢复默认」可清除全部自定义阈值；
   - 展开「更多选项」可以选择下个会话模式与模型（默认继承当前），也可以编辑本设备的交接提示词；
   - 点「现在交接」立即发起交接；交接成功后点「打开新会话」。
4. 交接完成后，新会话自动排队第一条续接提示；默认等当前 turn 结束并自动切到新会话。

## 配置

默认值见 `cordis.patch.yml`。**健康阈值**（轮数、步数、上下文比例、上下文 token 数、冷缓存加码）可在交接面板的「更多选项 → 交接阈值」里直接修改，也可在 DSH 的 **插件管理 → Session Handoff** 行内设置表单修改，或直接编辑 profile 插件配置。面板复用 Client 的可选 `configForms` 服务读取/写入与插件设置页面相同的配置，两处显示同一份当前值；服务不可用时面板会明确提示无法读取，插件管理入口仍然可用。表单共 5 组 13 个输入框：轮数、步数、上下文占比（以 `%` 输入，保存时换算为 0..1）、上下文 token 数、冷缓存加码。点「保存」只提交改动过的字段，点「恢复默认」提交全部字段的 `unset`。Host 在下一次请求/下一次会话事件按新阈值评估，面板与状态条随下一次状态更新刷新，无需重载插件。

> 例：觉得 50 轮才需要提醒，把「轮数 · 建议」(turnsSoft) 设为 50、「轮数 · 尽快」(turnsUrgent) 设为 60（可同时把 turnsWatch 设为 20）；觉得 1000 步才需要提醒，把「步数 · 建议」(stepsSoft) 设为 1000、「步数 · 尽快」(stepsUrgent) 设为 1200（可同时把 stepsWatch 设为 500）。每组三档必须满足「留意 ≤ 建议 ≤ 尽快」，设置表单会阻止倒序并给出错误提示；若直接改 profile 文件，运行时会按该顺序向上归并生效值。
>
> 面板已不提供显示设置，也不读取旧的浏览器显示覆盖。`percentDisplay`、`showTurns`、`showSteps`、`showContext`、`modelRefreshMs` 仅作为 **profile 高级项**保留，不在插件设置表单和面板中显示。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `turnsWatch/Soft/Urgent` | 10 / 20 / 30 | 轮数阈值 |
| `stepsWatch/Soft/Urgent` | 250 / 500 / 900 | 累计步数阈值 |
| `contextWatch/Soft/Urgent` | 0.40 / 0.60 / 0.85 | 上下文比例阈值 |
| `contextTokensWatch/Soft/Urgent` | 480000 / 1000000 / 1600000 | 上下文 token 绝对阈值（默认建议 1M）；大窗口模型也能在质量下降前交接 |
| `coldCacheBoost` | 0.5 | 缓存命中率低时抬升有效上下文比例（1 + boost × (1 − 命中率)） |
| `modelRefreshMs` | 300000 | profile 高级项：下个会话模型目录的定时刷新间隔（毫秒）；设为 `0` 时只在启动时读取一次，不再轮询模型提供方 |
| `percentDisplay` | `auto` | profile 高级项：输入框下方百分比显示：`auto`（仅 `watch` 及以上）、`always`、`never`（悬浮提示仍保留） |
| `showTurns` | true | profile 高级项：健康面板是否显示「轮数」指标条 |
| `showSteps` | true | profile 高级项：健康面板是否显示「步数」指标条 |
| `showContext` | true | profile 高级项：健康面板是否显示「上下文」指标条，同时控制输入框下方百分比是否显示 |
| `handoffDir` | `.dsh/handoffs` | 交接文档目录（相对 cwd 或绝对路径）；路径中可使用 `{workspace}` 占位符，展开为当前工作区文件夹名，例如 `C:\AI\Handoff\{workspace}` |
| `handoffFileNaming` | `timestamp` | 文件命名方式：`timestamp` 使用 `handoff-<时间>-<会话尾号>`；`title` 使用对话标题作为文件名（清理非法字符；空标题或通用接管标题回退到时间戳格式，重名时依次尝试时间戳格式和数字后缀） |
| `language` | `zh` | 交接文档与提示语言（`zh` / `en`） |
| `handoffPrompt` | 空 | 自定义「现在交接」提示词模板；留空用内置文案，占位符 `{level}` `{pct}` `{turn}` `{step}`。在面板「更多选项」编辑的提示词只保存在当前浏览器 |
| `concludeTurn` | true | 交接成功后结束旧 turn |
| `autoHandoff` | true | false 时禁止模型自动交接，只允许 `/handoff` 或面板按钮手动触发 |
| `autoOpenNewSession` | true | 交接成功后自动切到新会话 |
| `transcript` | true | 另存可搜索的完整转录 sidecar |
| `transcriptMaxChars` | 120000 | 转录字符上限，超出折掉中间 |
| `transcriptReasoning` | false | 转录是否包含推理块 |
| `transcriptToolOutput` | true | 转录是否包含工具参数与结果 |
| `subagents` | `interrupt` | 子智能体处理：`off` / `keep`（只记录）/ `interrupt`（请求打断仍在运行的） |
| `subagentTakeover` | true | 为未完成子智能体写自包含接手提示词 |
| `subagentMaxItems` | 8 | 详细记录的子智能体数量上限（0..50） |
| `subagentChars` | 900 | 每个子智能体任务/进度的字符上限 |

## 交接产物

- 默认（`handoffFileNaming: timestamp`）：`handoff-<时间>-<会话尾号>.md` 与 `handoff-<时间>-<会话尾号>.transcript.md`。
- `handoffFileNaming: title`：`<对话标题>.md` 与 `<对话标题>.transcript.md`；标题中的非法字符替换为 `-`，保留名加 `对话-` 前缀，过长截断到 80 字符，重名时依次尝试时间戳格式和数字后缀。
- `.md`：给人看也给人机交接读的文档；交接成功后追加新会话 id。`.transcript.md`：完整转录 sidecar（可由 `transcript` 关闭）。
- 交接文档里的 `模型` / `Agent 预设` 行：显式选择写 `provider/model`，未传 model 时使用来源会话正在运行的模型并在结果中标注 `inherited`；继承失败只警告、不阻断交接。
- 子智能体条目：id、类型（resumed/kept/interrupted 等）、状态、最后进度、最后工具、轮次/步数，以及交给新会话的接手提示词。

## `/handoff` 与工具参数

- `/handoff`：`[provider/model] [续接指令]`；模型可选，指令可选。自动生成摘要并立即创建新会话。子智能体会话不可用。
- `session_handoff` 工具：`summary`、`nextPrompt` 必填；可选 `goal`、`completed`、`remaining`、`decisions`、`files`、`verification`、`reason`、`forceNew`、`agentPreset`、`model`。
- `model` 形式 `provider/model`（model id 可含斜杠），创建新会话前按当前 profile 的模型目录校验，未知 provider/model 直接拒绝且不写文件。显式模型选择失败会报错并给出已生成的交接文档路径。

## 兼容性与边界

- 只作用于顶层会话；子智能体会话调用 `session_handoff` / `/handoff` 会被拒绝。
- 不限制 DSH 版本：`package.json` 不声明 `engines.dsh` 或 DSH peer 依赖，DSH 升级时不会因版本号检查被拦截；是否继续可用取决于实际 API 是否变化。
- 适配 DSH 0.4：工作区根目录优先取 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)`；0.4 主机允许把工作区子目录的新会话自动挂回工作区，若旧主机拒绝挂载仍在结果里说明而不判整次交接失败。缺少可选服务时对应功能降级并记录 warning，不让插件整体挂掉。
- 旧会话与旧子智能体会话仍保留在侧边栏，可回看。
- 已压缩上下文只通过交接文档与转录旁路传递，不把整段历史塞进新会话。
- 工作目录、转录、文档目录等行为细节与实际运行差异见 [验证记录](docs/verification.md)；发布/索引/官方目录流程见 [发布记录](docs/releases.md)。

## 开发与自测

```powershell
node --check index.js
node selftest.mjs          # selftest: ok
node --check client.js
node client-selftest.mjs   # client selftest: ok
```

历史验证与发版记录已拆到 `docs/`，保持 README 聚焦使用与配置。

# dsh-handoff-session

> 长会话降智前自动交接：子智能体随任务迁移，新会话可选或继承模型与模式，支持 `/handoff` 一键切换、token 自适应阈值与可检索转录。

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供的会话交接插件：压力到阈值时写一份可读的交接文档 + 可搜索的完整转录，在同一工作目录打开新会话并继续工作。

![会话交接面板](assets/screenshots/panel.png)

![子智能体随交接迁移](assets/screenshots/subagents.png)

> 截图是按插件实际组件文案渲染的界面示意图，便于在市场里快速了解功能；实际界面使用 DSH 主题变量。

## 它解决什么

- **长会话变笨之前交接**：轮数、步数、上下文比例、上下文 token 数任一过阈值即提示；上下文比例同时考虑冷 Prompt Cache（缓存命中低时更早交接）。
- **子智能体不丢**：交接时快照本会话的子智能体；仍在运行的先请求打断，未完成的任务写成自包含的接手提示词，交给新会话重新派出。没有子智能体时就是一次普通交接。
- **新会话用对的模型和模式**：面板里可以直接选下个会话的 Agent 模式与模型；不选时自动继承当前会话正在用的模型。`/handoff` 也支持 `provider/model`。
- **手动接管随时可用**：`/handoff [provider/model] [续接指令]` 立即触发交接，也可以点输入框下方状态条里的「现在交接」。
- **降智前留下证据**：交接文档包含目标、现状、已完成、待办、决策、关键文件、验证结果；完整转录作为 sidecar 文件保存，需要细节时按需 `grep`，不塞爆新会话上下文。
- **压力随时可见**：输入框下方常驻用量环与百分比，颜色随压力从绿 → 蓝 → 琥珀 → 红变化。

## 安装

在插件市场搜索 **Session Handoff**（或 `dsh-handoff-session`）安装即可；也可以：

```powershell
npm install -g dsh-handoff-session
```

要求 DSH `>=0.2.0-rc.2 <0.4.0-0`。本地修改后可用链接安装 / 重启 DSH 生效。

## 使用

1. 正常开会话。上下文/轮数/步数到 `recommended` 时，模型会在下一个可安全停下的检查点调用 `session_handoff`；到 `urgent` 会尽快收尾当前动作后交接。
2. 也可以随时输入 `/handoff`，例如 `/handoff deepseek/deepseek-chat 先跑完回归再收尾`。
3. 输入框下方状态条显示用量环、**会话交接** 与百分比。点击展开面板：
   - 看压力状态与三项指标；
   - 选下个会话模式与模型（默认继承当前）；
   - 编辑本设备的交接提示词；
   - 点「现在交接」立即发起交接；交接成功后点「打开新会话」。
4. 交接完成后，新会话自动排队第一条续接提示；默认等当前 turn 结束并自动切到新会话。

## 配置

默认值见 `cordis.patch.yml`；可在 DSH profile 插件配置里覆盖：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `turnsWatch/Soft/Urgent` | 10 / 20 / 30 | 轮数阈值 |
| `stepsWatch/Soft/Urgent` | 250 / 500 / 900 | 累计步数阈值 |
| `contextWatch/Soft/Urgent` | 0.40 / 0.60 / 0.85 | 上下文比例阈值 |
| `contextTokensWatch/Soft/Urgent` | 48000 / 100000 / 160000 | 上下文 token 绝对阈值；大窗口模型也能在质量下降前交接 |
| `coldCacheBoost` | 0.5 | 缓存命中率低时抬升有效上下文比例（1 + boost × (1 − 命中率)） |
| `handoffDir` | `.dsh/handoffs` | 交接文档目录（相对 cwd 或绝对路径） |
| `language` | `zh` | 交接文档与提示语言（`zh` / `en`） |
| `handoffPrompt` | 空 | 自定义「现在交接」提示词模板；留空用内置文案，占位符 `{level}` `{pct}` `{turn}` `{step}` |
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

- `handoff-<时间>-<会话尾号>.md`：给人看也给人机交接读的文档；交接成功后追加新会话 id。
- `handoff-<时间>-<会话尾号>.transcript.md`：完整转录 sidecar（可由 `transcript` 关闭）。
- 交接文档里的 `模型` / `Agent 预设` 行：显式选择写 `provider/model`，未传 model 时使用来源会话正在运行的模型并在结果中标注 `inherited`；继承失败只警告、不阻断交接。
- 子智能体条目：id、类型（resumed/kept/interrupted 等）、状态、最后进度、最后工具、轮次/步数，以及交给新会话的接手提示词。

## `/handoff` 与工具参数

- `/handoff`：`[provider/model] [续接指令]`；模型可选，指令可选。自动生成摘要并立即创建新会话。子智能体会话不可用。
- `session_handoff` 工具：`summary`、`nextPrompt` 必填；可选 `goal`、`completed`、`remaining`、`decisions`、`files`、`verification`、`reason`、`forceNew`、`agentPreset`、`model`。
- `model` 形式 `provider/model`（model id 可含斜杠），创建新会话前按当前 profile 的模型目录校验，未知 provider/model 直接拒绝且不写文件。显式模型选择失败会报错并给出已生成的交接文档路径。

## 兼容性与边界

- 只作用于顶层会话；子智能体会话调用 `session_handoff` / `/handoff` 会被拒绝。
- 插件按 DSH 0.2.x ~ 0.3.x 的注册方式做了兼容回退（pressure projection、commands、sessionController、model selection）；缺少可选服务时对应功能降级并记录 warning，不让插件整体挂掉。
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

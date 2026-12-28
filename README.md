# dsh-handoff-session

> 长会话自动交接：保留任务依赖和子智能体工作快照，新会话可选或继承模型与模式，支持 `/handoff`、独立压力阈值与可检索转录。

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供的会话交接插件：压力到阈值时写一份交接文档，按配置另存可搜索的转录，在同一工作目录打开新会话并继续工作。

![会话交接面板](assets/screenshots/panel.png)

![子智能体随交接迁移](assets/screenshots/subagents.png)

> 截图是按插件实际组件文案渲染的界面示意图，便于在市场里快速了解功能；实际界面使用 DSH 主题变量。

## 它解决什么

- **长会话变笨之前交接**：轮数、步数、上下文可独立开关，任一启用的指标达到阈值即提示。
- **子任务可接手**：默认先保存各层未确认完成的任务索引，再请求打断仍在运行的子智能体，最后复查一次。新会话接手的是任务信息，不是旧子智能体的控制权。
- **新会话用对的模型和模式**：面板里可以直接选下个会话的 Agent 模式与模型；不选时自动继承当前会话正在用的模型。`/handoff` 也支持 `provider/model`。
- **手动接管随时可用**：`/handoff [provider/model] [续接指令]` 立即触发交接，也可以点输入框下方状态条里的「现在交接」。
- **按需查证**：交接文档保留任务状态和验证记录，细节可按需检索转录，不把整段历史塞进新会话。
- **压力随时可见**：输入框下方常驻用量环与百分比，颜色随压力从绿 → 蓝 → 琥珀 → 红变化。

## 安装

在 DSH 的「插件 → 添加插件」中选择本项目根目录即可安装本地版，无需编译。市场版请搜索 **Session Handoff**（`dsh-handoff-session`）；DSH 0.4 请使用 0.10.2 或更新版本。

支持 DSH `>=0.2.0-rc.2 <0.4.0-0 || ^0.4.0-rc.1`。

## 使用

1. 默认开启自动交接。压力达到 `recommended` 时，模型会在下一个可安全停下的检查点调用 `session_handoff`；到 `urgent` 会尽快收尾当前动作后交接。
2. 也可以随时输入 `/handoff`，例如 `/handoff deepseek/deepseek-chat 先跑完回归再收尾`。
3. 输入框下方状态条显示用量环、**会话交接** 与百分比。点击展开面板：
   - 看压力状态与三项指标；
   - 选下个会话模式与模型（默认继承当前）；
   - 编辑本设备的交接提示词；
   - 点「现在交接」立即发起交接；交接成功后点「打开新会话」。
4. 交接完成后，新会话自动排队第一条续接提示。通过 `session_handoff` 交接时，面板默认自动切到新会话；直接使用 `/handoff` 时可按命令返回的会话信息从侧边栏打开。

### 新会话如何接手

- **信息齐全时直接推进**：`session_handoff` 把已提供的目标、现状、待办顺序、决策与约束、已完成事项、关键文件、验证结果和继续指令写进首条消息。除必填的 `summary`、`nextPrompt` 外，`goal`、`remaining`、`decisions` 也都非空时，提示新会话从第一项待办开始，不必先通读交接文档。
- **信息不足时先核对**：`/handoff` 保留标题、计数、可选指令、可核验的历史和宿主已有的目标与任务快照，不用模型猜进度。手动命令或缺少目标、待办、决策时，按提示补查，依据仍不足就询问用户。
- **有冲突或风险时先查证**：交接记录与仓库现状冲突时，以现场为准并指出差异。历史消息和续接提示不代表用户新授权。
- **跨跳不重复搬运历史**：按来源与目标会话、请求 ID 和实际入队文本核对上一份交接记录，保留首个已知目标、有效约束、修正引文和否决理由。记录损坏、换目录、旧格式缺证或消息被改写时，提示核对，不从正文猜授权。关闭转录不会关闭这项核对。
- **先核实再派工**：Team 的 `after` 是依赖，Timeline 的 `parent` 是分组，均指同一快照内的行号 `n`。旧目标、任务树、所有者、活动状态不自动继承。先检查现有成果与快照后变化，再为仍有必要的任务创建新 ID；暂停项不自行恢复。

## 配置

在 DSH `0.4.0-rc.1` 中启用插件后，打开侧栏「插件 → 会话交接 → 设置」，可分组调整常用行为与文档、压力阈值、转录和子智能体。

- **保存**：点「保存更改」提交修改，使用同一 profile 的会话共享这些设置。已关闭的指标只保留上次保存的数值；要提交刚编辑的数值，请在保存前重新启用该项。页面不会自动保存，离开页面会丢弃未保存的改动。
- **交接后自动归档旧会话**：默认开启，可在「交接方式」中关闭。无论使用 `session_handoff` 还是 `/handoff`，新会话的续接提示成功入队后，插件都会等旧会话空闲再尝试归档。此设置与「自动切换到新会话」相互独立。复用已有交接结果时不会补做归档。
- **压力阈值**：在此分别开关轮数、步数和上下文。关闭某项后仍保留计数和阈值，但该项不参与压力判断。三项全关时压力保持 `low`，不会自动交接，仍可手动交接。
- **阈值设置**：每项指标都按 `Watch ≤ Soft ≤ Urgent` 设置，`Soft` 对应建议交接（`recommended`）。上下文比例用 0 到 1 之间的小数，如 60% 填 `0.6`。
- **「现在交接」提示词**：会话交接面板里保存的文案仅在本设备上优先于 `handoffPrompt`。在面板点「编辑 → 恢复默认」可清除本设备的覆盖；若 `handoffPrompt` 也为空，则使用内置文案。

默认值见 `cordis.patch.yml`：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `turnsEnabled` | true | 启用轮数阈值 |
| `turnsWatch/Soft/Urgent` | 10 / 20 / 30 | 轮数阈值 |
| `stepsEnabled` | true | 启用累计步数阈值 |
| `stepsWatch/Soft/Urgent` | 250 / 500 / 900 | 累计步数阈值 |
| `contextEnabled` | true | 同时控制上下文占比、绝对 token 数和冷缓存增幅 |
| `contextWatch/Soft/Urgent` | 0.40 / 0.60 / 0.85 | 上下文比例阈值 |
| `contextTokensWatch/Soft/Urgent` | 48000 / 100000 / 160000 | 上下文 token 绝对阈值；大窗口模型也能在质量下降前交接 |
| `coldCacheBoost` | 0.5 | 缓存命中率低时抬升有效上下文比例（1 + boost × (1 − 命中率)） |
| `handoffDir` | `.dsh/handoffs` | 交接文档目录（相对 cwd 或绝对路径） |
| `language` | `zh` | 交接文档与提示语言（`zh` / `en`） |
| `handoffPrompt` | 空 | 自定义「现在交接」提示词模板；留空用内置文案，占位符 `{level}` `{pct}` `{turn}` `{step}` |
| `concludeTurn` | true | 交接成功后结束旧 turn |
| `autoHandoff` | true | 自动交接总开关；关闭后仍评估压力，只允许 `/handoff` 或面板按钮手动触发 |
| `autoOpenNewSession` | true | 交接成功后自动切到新会话 |
| `autoArchiveOldSession` | true | 交接成功后，等旧会话空闲再尝试归档 |
| `transcript` | true | 另存可搜索的转录文件 |
| `transcriptMaxChars` | 120000 | 转录字符上限，超出折掉中间 |
| `transcriptReasoning` | false | 转录是否包含推理块 |
| `transcriptToolOutput` | true | 转录是否包含工具结果；关闭后仍会记录工具调用参数 |
| `subagents` | `interrupt` | 子智能体处理：`off` / `keep`（只记录）/ `interrupt`（请求打断仍在运行的） |
| `subagentTakeover` | true | 为未完成子智能体写自包含接手提示词 |
| `subagentMaxItems` | 8 | 直属子智能体详情上限（0..50），不裁掉各层待核实任务索引；不收集子智能体请设 `subagents: off` |
| `subagentChars` | 900 | 每个子智能体任务/进度的字符上限 |

## 交接产物

- `handoff-<时间>-<随机短码>-<会话尾号>.md`：交接文档，入队成功后追加目标 ID 和 `dsh-handoff:v1` 记录。记录包含跨跳字段、快照位置与耗时，不是授权凭证。不要把隐私信息或密钥写入交接参数。
- 同名 `.transcript.md`：标注源事件序号、快照下标、单条与总量裁剪。图片只记标签，不含图片本身。关闭、事件读取失败、渲染失败和写盘失败分别提示。
- 交接文档里的 `模型` / `Agent 预设` 行：显式选择写 `provider/model`，未传 `model` 时继承来源会话的模型并在结果中标注 `inherited`。
- 子智能体条目：id、类型（resumed/kept/interrupted 等）、状态、最后进度、最后工具、轮次/步数，以及交给新会话的接手提示词。

## `/handoff` 与工具参数

- `/handoff`：`[provider/model] [续接指令]`；模型可选，指令可选。立即发起交接，子智能体会话不可用。
- `session_handoff` 工具：`summary`、`nextPrompt` 必填；可选 `goal`、`completed`、`remaining`、`decisions`、`files`、`verification`、`reason`、`forceNew`、`agentPreset`、`model`，以及以下跨跳字段（字符串数组）。
- `constraints`：首次填写全部有效约束，后续省略则继承，修正时整组替换，明确撤销全部时传 `[]`。`decisions` 仍用于本次决策说明。
- `corrections`：只提供与任务有关的完整短消息原文。按本会话有请求 ID 的输入逐条核对，排除续接、继承和替换事件，未匹配则提示。`user` 来源本身不能证明真人身份。`rejected`：每项写清否决方案和理由，去重保留为历史记录。
- `model` 形式 `provider/model`（model id 可含斜杠），创建新会话前按当前 profile 的模型目录校验，未知 provider/model 直接拒绝且不写文件。显式模型选择失败会报错并给出已生成的交接文档路径。
- 保持同一提供方和模型时，自动交接、面板和 `/handoff` 都会沿用当前思考档位，显式重选同一模型也一样。已重置为自动则保持自动，切换提供方或模型则使用目标模型的默认档位。若无法应用明确选择的档位，交接会报错，不会按默认档发送首条消息。

## 兼容性与边界

- 只作用于顶层会话；子智能体会话调用 `session_handoff` / `/handoff` 会被拒绝。
- DSH 0.4 按来源会话的工作区归属交接，不按路径猜测。切换过工作目录时保留当前目录，未分组的会话仍不分组。旧版保留按目录匹配工作区和读取投影的兼容逻辑。
- 自动归档使用 DSH 原生归档功能，归档后会取消旧会话的置顶，不会删除历史记录。其他活动可能阻止归档，插件不会为了归档而强行停止任务。
- 工作目录、转录、文档目录等行为细节与实际运行差异见 [验证记录](docs/verification.md)；发布/索引/官方目录流程见 [发布记录](docs/releases.md)。

## 开发与自测

先安装开发依赖，否则 Host 自测会跳过原生配置校验。

```powershell
npm install --ignore-scripts --no-package-lock
node --check index.js
node selftest.mjs          # selftest: ok
node --check client.js
node client-selftest.mjs   # client selftest: ok
node transcript-selftest.mjs
node workers-selftest.mjs
node ten-hop-selftest.mjs
node timing-selftest.mjs
```

历史验证与发版记录已拆到 `docs/`，保持 README 聚焦使用与配置。

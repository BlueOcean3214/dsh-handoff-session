# 验证记录

> 从 README 拆出的历史验证记录。

## 0.10.2 · DSH 0.4.0-rc.1

- 桌面版 `evaluatePluginCompatibility` 对旧清单报版本不兼容，对本地 0.10.2 清单通过，无需豁免。市场索引仍描述已发布的 npm 版本。
- Host 与客户端语法检查、自测通过。覆盖同目录多工作区、目录变更后挂接、未分组会话复用、预设继承和 fork 子代理任务提取。
- 在独立 Cordis 进程中加载安装版 DSH 的会话存储、命令、原生工具和投影服务，验证 `/handoff`、`session_handoff`、文档与转录写入、工具结果投影和卸载。工作区及会话控制器使用测试替身，未在桌面配置中创建会话或验证界面跳转。

## 历史验证
- `node --check index.js` 通过，`node selftest.mjs` 输出 `selftest: ok`。
- `node --check client.js` 通过，`node client-selftest.mjs` 输出 `client selftest: ok`（用假 React/模块加载器渲染折叠态、展开态、已交接态和无投影态）。
- 0.9.5（2026-12-15）在 DSH 0.3.0-rc.2 上重跑：`node --check index.js`、`node selftest.mjs`、`node --check client.js`、`node client-selftest.mjs` 全部通过；投影通过 `await register()` 返回的 handle 读取，测试里已把旧的 registry 级 `stateOf` 改为抛错以防回归。
- 0.9.6（2026-12-15）在 DSH 0.3.0-rc.2 上重跑：`node --check index.js`、`node selftest.mjs`、`node --check client.js`、`node client-selftest.mjs` 全部通过；`selftest.mjs` 新增 0.2.x 旧投影 API 分支（`register()` 返回同步 disposer，状态走 registry 级 `stateOf(session, key)`），兼容窗口为 `>=0.2.0-rc.2 <0.4.0-0`。
- 0.9.7（2026-12-21）在 DSH 0.3.0-rc.2 上重跑：四个测试全部通过；`selftest.mjs` 断言交接时以 `sessionController.rename({ sessionId, title })` 把旧标题写成 `培训、干部模块开发（续）`，旧标题为通用接手提示时回退到交接摘要生成 `forced（续）`，续接提示首行带 `接手任务：<标题>`。
- 0.9.8（2026-12-21）在 DSH 0.3.0-rc.2 上重跑：四个测试全部通过；`selftest.mjs` 断言标题为 `培训、干部模块开发（续 1）`、通用标题回退为 `forced（续 1）`，并模拟已有 `（续 1）` 时下一次交接生成 `培训、干部模块开发（续 2）`。
- 0.9.7 已安装到 DSH 0.3.0-rc.2 的 `desktop` profile：`plugin_manager list_bundles` 显示版本 0.9.7、enabled/installed、source 为 `dsh-handoff-session@0.9.7`、无 `incompatible-version`；`include:session-handoff` 的 `fiberPhase` 为 `active`。
- 0.9.8 已发布到 npm 并安装到同一 `desktop` profile：`plugin_manager list_bundles` 显示版本 0.9.8、enabled/installed、source 为 `dsh-handoff-session@0.9.8`、无 `incompatible-version`；`list_plugins` 中 `include:session-handoff` 为 `enabled: true`、`fiberPhase: active`。
- 0.9.6 已安装到 DSH 0.3.0-rc.2 的 `desktop` profile：`plugin_manager list_bundles` 显示版本 0.9.6、无 `incompatible-version`，`include:session-handoff` 的 `fiberPhase` 为 `active`；当前会话的运行时上下文中出现 `<session-pressure>` 与 `session_handoff` 工具，说明投影 handle 读取、system prompt context 与工具注册均在真实运行时生效。
- 0.9.5 已安装到 DSH 0.3.0-rc.2 的 `desktop` profile：`plugin_manager list_bundles` 显示版本 0.9.5、无 `incompatible-version`，`include:session-handoff` 的 `fiberPhase` 为 `active`；当前会话的运行时上下文中出现 `<session-pressure>` 与 `session_handoff` 工具，说明投影 handle 读取、system prompt context 与工具注册均在真实运行时生效。
- bundle 已用 `plugin_manager install_bundle` 安装到 `desktop` profile，Host 激活成功；实时运行时上下文里能看到 `<session-pressure ...>`，`context_tokens` 为完整 prompt（含缓存命中），`cache_read` 为合理百分比。
- 在 Host 内做过一次 smoke test：`sessionController.create()` 成功创建新会话，`sessionController.prompt()` 被接受，新会话第一轮回复了 `HANDOFF-OK`，会话日志里能看到 `user/message` → `assistant/message` → `turn/end: completed`。
- 转录旁路用真实会话日志（3445 个事件）验证过：生成文件被正确截断到上限，开头保留首轮用户目标，结尾保留最近工具输出；`selftest.mjs` 也断言了用户消息、助手正文和工具结果都进入转录。
- 工具栏目的注册已用 `cordis_inspect_query` 的 `Tool.listTools` 确认存在。
- `Slots.listSubTree` 已确认：刷新后 `conversation.composer.dock` 出现 `session-handoff`（order 2，active），与内置 `activity`/`usage` 并列。
- 真实 GUI（desktop profile，0.5.1 时代验证；当前已升到 0.6.0 并改名为 `dsh-handoff-session`）已由用户确认：`Ctrl+R` 刷新后“会话交接”入口可见，弹层里“下个会话模式”下拉框列出 `标准` / `PTC` / `极简` / `创造` 并能选中“创造模式”；`plugin_manager list_plugins` 同时显示 `include:preset-standard` / `preset-ptc` / `preset-minimal` / `preset-cordis` 均 active，`include:session-handoff` active。
- 真实 GUI 已确认自动跳转有效：交接后界面自动切到新会话，无需手动点“打开新会话”。选中“创造模式”后交接文档头部记 `Agent 预设: cordis`，新会话的工具集里也确实带 `cordis_inspect_*`（Agent Teams 同样可用），说明下拉选择按 `提示词 → agentPreset → 创建请求` 全链路生效。
- 子智能体交接（0.8.0）在真实 GUI 里跑过一遍：旧会话派出 `quick`（已完成）与 `slow`（`Start-Sleep -Seconds 600`）两个子智能体后立即交接；交接文档出现 `## 子智能体 (2/2)`，`slow` 状态为“交接时仍在运行，已请求打断”；续接提示里出现 `## 子智能体接手` 与 `slow` 的自包含接手提示（原任务、已有进度、最后工具）。此时 `slow` 的后台作业在交接瞬间被 `kill`（会话日志 `status: killed`，`turn/end: aborted`），600 秒后也没有写出 `slow-done.txt`，进程表无残留。

> 工具列表是按回合生成的：安装/启用插件后，当前这一回合不会立刻多出 `session_handoff`，下一回合（或新会话）才会出现。这是正常现象。

- 0.10.0（2026-12-21）本地验证：`node --check index.js`、`node selftest.mjs`（输出 `selftest: ok`）、`node --check client.js`、`node client-selftest.mjs`（输出 `client selftest: ok`）全部通过。新增覆盖：token 阈值与冷缓存降档、`/handoff` 命令、`model` 参数与未知模型拒绝、来源模型继承、客户端模型选择与用量环渲染。

# 发布记录

> 从 README 拆出的历史发布/索引/官方目录记录。

## 发布准备状态

已发布：

- 已发布：`dsh-handoff-session@0.12.6`（2026-12-29，修复面板无法读取共享配置：`ConfigForms` 命名空间改用 Host 行名 `session-handoff`，保留插件管理设置槽位键 `dsh-handoff-session#session-handoff`，并声明 `configForms` 服务注入；交接面板四个「建议交接」分母支持点击内联编辑，`Enter`/失焦保存、`Esc` 取消，保存后与插件设置表单同步并热生效；面板缩至 344px 并改用 DSH 菜单/边框/圆角/文字 token 与更紧凑的信息层级，不恢复显示开关；保留 1M 默认 Token 阈值与占比/Token/有效上下文分别着色。四项本地检查通过，真实 DSH 界面已验证读取、900k 保存与 1M 恢复。已发布到 npm 并作为 `latest`（registry 已核对 `latest=0.12.6`），已用 `node market/regen-index.mjs` 更新市场索引为 `dsh-handoff-session@0.12.6`，发布提交 `c54762e` 已推送）

已发布：

- 已发布：`dsh-handoff-session@0.12.5`（2026-12-29，过渡版：加入交接面板建议阈值内联编辑并重做紧凑面板样式；但 `ConfigForms` 命名空间误用了槽位键，真实界面仍显示无法读取当前配置。已发布到 npm 且曾为 `latest`，由 0.12.6 修复，不建议使用该版本）
- 已发布：`dsh-handoff-session@0.12.4`（2026-12-28，会话交接面板的「更多选项 → 交接阈值」现在直接提供 5 组 13 项健康阈值编辑，保存/恢复默认通过 Client 可选 `configForms` 共享服务写入，与插件管理的 Session Handoff 设置表单实时同步；上下文默认 Token 阈值提升为留意 `480000` / 建议 `1000000` / 尽快 `1600000`（建议 1M），占比阈值保持 `0.40`/`0.60`/`0.85`；仍不提供面板显示开关；四项本地检查通过，已重载为 `active`，已发布到 npm 并作为 `latest`，已用 `node market/regen-index.mjs` 更新市场索引）
- 已发布：`dsh-handoff-session@0.12.3`（2026-12-28，修复上下文占比与绝对 Token 阈值混用同一颜色/提示造成「10% 就黄了」的误读：占比条只按占比着色，Token 单独一行显示当前/建议阈值并按 Token 等级着色，冷缓存另显示有效上下文；折叠条提示补充 Token 与有效上下文；四项本地检查通过，已重载为 `active`，已发布到 npm 并作为 `latest`（已用 `node market/regen-index.mjs` 更新市场索引））
- 未发布（已被 0.12.3 取代）：`dsh-handoff-session@0.12.2`（2026-12-28，按用户反馈移除面板显示设置和浏览器显示覆盖，健康面板简化并将模式/模型/提示词收进「更多选项」；轮数、步数、上下文等健康阈值改由插件自注册到 DSH 插件行内 `plugins.row.config` 的设置表单调整（5 组 13 个字段，支持保存与恢复默认）；Host 监听 volatile 更新，保存后无需重载插件；四项自测检查通过，已重载为 `active`；从未发布到 npm）
- 已撤回、未发布：`dsh-handoff-session@0.12.1`（2026-12-28，曾尝试在面板增加显示设置并保存到浏览器 localStorage；该方案已被 0.12.2 取代，从未 `npm publish`）
- 本机待发布（后被 0.12.x 取代）：`dsh-handoff-session@0.11.1`（2026-12-28，移除 `engines.dsh` 版本限制，不因 DSH 升级被版本门禁拦截；保留 DSH 0.4.0-rc.1 工作区适配。尚未 `npm publish`，`market/index.json` 仍指向已发布的 0.10.1，发版时用 `node market/regen-index.mjs` 更新）
- `dsh-handoff-session@0.11.0`（2026-12-28，适配 DSH 0.4.0-rc.1：工作区根目录优先解析 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)`；运行在子目录的新会话交给 0.4 自动挂回工作区）
- `dsh-handoff-session@0.10.1`（2026-12-21，补 #9：`autoHandoff: false` 可关闭自动交接，只保留 `/handoff` 与面板手动触发）
- `dsh-handoff-session@0.10.0`（2026-12-21，长会话健康交接：新增 `/handoff` 命令一键切换；token 自适应阈值，冷缓存降档；面板显示上下文用量环；「现在交接」切到新会话前可选或继承模型与模式；子智能体随任务迁移；交接转录可按需 grep；界面示意图与 `screenshots.json` 上架）。
- npm：`dsh-handoff-session@0.6.0`（2026-11-03 13:51）、`@0.6.1`（14:29，带 `repository` 字段，npm 页面上已关联 GitHub 仓库）、`@0.7.0`（2026-11-05 14:44，新增「会话交接」左侧 6px 压力状态点，颜色顺序绿→蓝→琥珀→红）、`@0.7.1`（2026-11-05，修掉 watch 档把 `--dsw-alias-brand-primary` 当蓝色用、结果渲染成近黑的问题，改用 `--dsw-static-blue-500`；文字颜色一律跟随等级色；描述文案补上「颜色随压力逐级变化」）、`@0.8.0`（2026-11-10，子智能体随交接迁移：快照、打断仍在运行的、未完成任务写进续接提示）和 `@0.9.0`（2026-11-12，「现在交接」的提示词可在面板里直接编辑，也可用 `handoffPrompt` 配置；删掉面板里的「为什么要交接」说明框）和 `@0.9.1`（2026-11-26，兼容性加固：声明 `engines.dsh`、可选服务缺失时逐项降级、只保留 tools/systemPrompt 为硬依赖；修掉 preset 在当前 profile 失效时「交接失败、开不了新会话」的问题，改为去掉 preset 重试一次）和 `@0.9.2`（2026-11-26，修掉会话跑在工作区子目录里时「文档写成功、新会话却挂不上工作区、看起来就是交接失败」的问题：新会话仍按原 `cwd` 创建，工作区挂载被拒只记一行说明，不再把整次交接判为失败）和 `@0.9.3`（2026-11-27，修掉客户端读取可选服务（`locale`/`uiWorkspace`/`sessions`）在 0.9.1 把 `inject` 收缩为 `['slots']` 后直接抛错、`apply` 在注册 `composer.dock` 槽之前就中断，导致输入框上方「会话交接」条整条不渲染的问题：可选服务统一经 `ctx.get`（`serviceOf`）解析）和 `@0.9.4`（2026-12-05，两处工作区定位修复：① 交接时按**最长前缀**挑工作区，父工作区不再遮蔽同名嵌套工作区（`F:\project` 与 `F:\project\notes` 同时注册时，过去一律命中父级、新会话被拒挂载并报 `its cwd resolves to`）；② 复用判断加**工作区成员校验**，只有「日志存在**且**某个工作区的 `sessionIds` 确实列出该会话」才算可复用，挂载被拒留下的孤儿会话不再被当成已完成交接（过去会一直 `status: "reused"` 指向一个侧边栏打不开的会话，只能靠 `forceNew` 绕过））和 `@0.9.5`（2026-12-15，适配 DSH 0.3.0-rc.2：投影注册改为 `await` 后通过返回的 handle 读取状态，不再调用已弃用的 registry 级 `stateOf(session, key)`；`sessionProjections` 改为硬依赖并等待注册完成；子智能体打断的 user 权限参数改为 `{ kind: 'user' }`；`engines.dsh` 改为 `^0.3.0-rc.2`，`engines.node` 对齐 DSH 的 `^24.22.3 || >=26.13.1`）和 `@0.9.6`（2026-12-15，恢复 DSH 0.2.x 兼容：`engines.dsh` 放宽为 `>=0.2.0-rc.2 <0.4.0-0`、`engines.node` 恢复为 `>=20`；投影状态优先通过 0.2.2+/0.3 的 await handle 读取，0.2.0/0.2.1 回退到 registry 级 `stateOf(session, key)`，并补充旧 API 自测）和 `@0.9.7`（2026-12-21，修掉交接后左侧会话标题总是显示「你正在接手一个已经交接的会话」：新建会话后显式继承旧标题并加「（续）」；旧标题缺失或本身是通用接手提示时改用交接目标/摘要/下一步提示生成标题；0.3 使用 `sessionController.rename`，0.2.x 回退到 `sessions.get` + `sessionTitle.rename`）和 `@0.9.8`（2026-12-21，交接标题带递增编号「（续 1）」「（续 2）」，通过 `sessionQuery.readTitleSnapshots` 扫描现有会话标题避免重名，旧编号会先规范化再递增）：`https://www.npmjs.com/package/dsh-handoff-session`，`npm i dsh-handoff-session` 与 `dsh plugin add dsh-handoff-session` 都验证可用。
- 自托管索引：**`https://raw.githubusercontent.com/BlueOcean3214/dsh-handoff-session/main/market/index.json`**（`Cache-Control: max-age=300`，内容就是仓库里的 `market/index.json`，`marketInstallTarget` = `dsh-handoff-session@0.9.8`）。
  - 也试过 `https://cdn.jsdelivr.net/npm/dsh-handoff-session/market/index.json`：能用，但 npm 包里的文件不可变，发版后 `publishTimestamp` 只能写预估值；而且 jsDelivr 对 `/npm/<pkg>/` 这种不固定版本的路径缓存 12 小时（回源节点之间还会不一致，`purge.jsdelivr.net` 也不保证立刻全清）。所以索引改由 Git 托管。
- 包名定为 `dsh-handoff-session`（`dsh-handoff` 已被 `zhijiangtang/dsh-handoff` 占用，而且对方也是会话交接类插件；`dsh-session-handoff`、`dsh-handoff-kit`、`dsh-continuity`、`dsh-session-continuity` 同样被占）。
- `package.json`：去掉 `private`，补 `license: MIT`、`keywords`、`publishConfig.access: public`；`cordis.patch.yml` 的 `insert.name` 与 `client.js` 的模块 `id` 已同步改名，`client-selftest.mjs` 里的断言也一起改了。
- 仓库素材：`LICENSE`（MIT）、`.gitignore`（挡住 `.dsh/` 里的对话记录）、`.gitattributes`（统一 LF）、`assets/icon-180.png`（180×180 市场卡片图标）。
- 公开仓库：**https://github.com/BlueOcean3214/dsh-handoff-session**（2026-11-03 14:20 建仓并推送 `main`，`dsh-plugin` topic 已加，`package.json` 的 `repository` / `homepage` / `bugs` 已指向它；`assets/icon-180.png` 经 raw.githubusercontent 验证返回 200 `image/png`；`v0.6.1` 标签已推）。
- 索引生成：`node market/regen-index.mjs`（读 `package.json` 的 name/version，标题描述沿用现有索引，默认调官方校验器；PowerShell 直接传中文参数会被 GBK 拆坏，所以走这个小脚本）。

仍缺：

- 官方目录 PR：**#11897 已于 2026-11-04 00:56（+08:00）合并**，条目 `data/plugins/BlueOcean3214__dsh-handoff-session.yml` 已进 `awesome-dsh-plugin`；官方「发现」页与 `dsh-market` 面板（`https://awesome-dsh-plugin.com/plugins.json`）都能搜到，详情页 `https://awesome-dsh-plugin.com/p/BlueOcean3214/dsh-handoff-session/`。后续改标题/分类直接给该 YAML 提小 PR 即可，不用重发 npm。
- `screenshots.json`：已在仓库根声明 `assets/screenshots/panel.png` 与 `assets/screenshots/subagents.png`，官方目录下次 nightly 构建自动收录。
- `engines`（0.11.1 起）：不声明 `engines.dsh`（DSH 0.4 的兼容性检查在缺少 `engines.dsh` 且无 DSH peer 依赖时不设版本门槛）；`engines.node` 保持 `>=20`。工作区、投影、命令与模型选择由 `selftest.mjs` 与 0.4 运行时验证。
- 交接时新会话的 preset：取 `agentPreset` 参数，没给就沿用旧会话的 preset。若该 preset 在当前 profile 已不存在（升级 DSH 或改过预设名），会**自动去掉 preset 重试一次**，用 profile 默认预设开新会话，并在返回消息里写明；这正是 0.9.0 及更早版本「交接失败、开不了新会话」的主因。

> 发布细节：`npm publish` 首次上传返回 `202` + “being processed”，registry 里先出现一个 `0.0.0-stage` 占位版本，这次约 1 分钟后 `dist-tags.latest` 才变成 `0.6.1`——这是 npm 的暂存机制，不是失败。账号开了 2FA 时用带 bypass-2FA 的 granular token 发布。从 0.9.0 那次起，用户要求把这颗 token 常驻在 `C:\Users\Santuo\.npmrc`（`//registry.npmjs.org/:_authToken=npm_…`），所以以后发版直接 `npm publish` 即可；注意旧 token 会静默变成 `401 Unauthorized`（响应体为空），先 `npm whoami` 确认再发。
>
> 注意：npm 包内那份 `market/index.json` 的 `publishTimestamp` 是发布前生成时估的（`1793687327`，差 66 秒），仓库里的那份才是 registry 的真实时间（`1793687393`）。索引现在从 Git 托管，所以以后不用再为此重发版本。

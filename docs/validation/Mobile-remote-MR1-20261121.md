# R30 / MR1 手机远程协议与安全规范

2026-11-21（北京时间）。MR1 已完成文档验收，等待用户复审。改动位于 `codex/mobile-remote-mr1` 的专用 worktree，HEAD 为规划提交 `6c9ce67c`，前一提交是已复审的 MR0 `68cfa932`。[阶段范围](../08-mobile-remote-plan.md) · [MR0 实测](Mobile-remote-MR0-20261121.md)

## 交付位置

| 交付 | 内容与位置 |
|---|---|
| 第 23 号运行时规范 | 第 1 节定义控制/数据连接、安装凭证、配额、关闭码及版本锁定。第 2–4 节定义 Noise、向量、片段配对与通道内认证。第 5 节为手机操作及角色目录，第 6–8 节为审批、执行权限与恢复契约。[英文协议](../../app/docs/spec/03-runtime/23-mobile-remote-relay.md) · [中文协议](../../app/docs/zh-CN/spec/03-runtime/23-mobile-remote-relay.md) |
| 导航及基础协议 | 运行时目录与 NAV 均登记了第 23 号规范。第 19 号基础协议补充回环绑定与手机认证的适用范围。[运行时目录](../../app/docs/spec/03-runtime/README.md) · [中文目录](../../app/docs/zh-CN/spec/03-runtime/README.md) · [NAV](../../app/docs/spec/NAV.md) · [中文 NAV](../../app/docs/zh-CN/spec/NAV.md) · [基础协议](../../app/docs/spec/03-runtime/19-remote-agent-control-protocol.md) · [中文基础协议](../../app/docs/zh-CN/spec/03-runtime/19-remote-agent-control-protocol.md) |
| 安全规范与威胁模型 | 补充信任区、设备身份与吊销、实际权限上限、传输、资源计量、审计和修订记录。英文第 12.1 节、中文第 5.1 节覆盖运营方、配对链接、失窃手机、重放与降级、中继注入、提示注入和配额耗尽，逐项给出残余风险。[英文](../../app/docs/spec/05-security/02-remote-control-security.md) · [中文](../../app/docs/zh-CN/spec/05-security/02-remote-control-security.md) |
| 架构、交付及 ADR | 限定 D385、SSH 和 Gateway 的历史适用范围，说明桌面承担生产 Agent Host。ADR 0205 追加修订，ADR 0334 保持 Proposed 并链接具体契约。[架构](../../app/docs/spec/02-architecture/05-remote-agent-control.md) · [中文架构](../../app/docs/zh-CN/spec/02-architecture/05-remote-agent-control.md) · [交付](../../app/docs/spec/06-delivery/07-remote-control-rollout.md) · [中文交付](../../app/docs/zh-CN/spec/06-delivery/07-remote-control-rollout.md) · [ADR 0205](../../app/docs/adr/0205-remote-agent-control-boundary.md) · [ADR 0334](../../app/docs/adr/0334-mobile-remote-through-blind-relay.md) |
| E2E 场景 | 两种语言的场景及第 8 节追溯矩阵登记了 13 个 `E2E-MOBILE-*` ID。MR2 三项覆盖路由隔离、配额及中继可见内容。MR3 八项覆盖端点保护、吊销、白名单、审批竞态、计划、真实工具权限、恢复和停止。MR4 两项覆盖设备凭证及手机操作全流程。均为待实施场景。[英文](../../app/docs/spec/06-delivery/04-e2e-test-plan.md#r30-mobile-remote-control) · [中文](../../app/docs/zh-CN/spec/06-delivery/04-e2e-test-plan.md#r30-手机远程控制) |
| 项目状态 | 两处 R30 条目记录 MR1 验收状态及 MR2 前置条件。[任务看板](../04-task-board.md) · [交接](../../HANDOFF.md) |

## MR0 发现与本轮取舍

| MR0 的观测或源码事实 | MR1 的契约及理由 |
|---|---|
| Elixir v2 已有控制连接和按 `serverId/connectionId` 分路的数据连接。原版允许同 ID 扇出，只有节点容量保护。 | 由桌面安装承担配额，每个新 C 只准一对数据连接。等待也占一个并发槽，双向按实际转发的载荷字节各计一次。轮换凭证或变更归属节点不重置额度。官方与自建采用相同固定镜像。 |
| Paseo 的公开安全入口固定其 prologue，含旧式协商。Elixir 要检查 hello 外层公钥。 | 桌面及手机复用固定提交的 Noise NK 状态机、受保护记录层和 2.4.0 版 Noble 原语。项目 prologue 为 `omp-desktop/mobile-relay/1`。外层 `key` 携带 NK 消息 1 的临时公钥，任何记录错误立即关闭。单块 65,513 字节，完整 RACP 帧按 UTF-8 字节限 1 MiB。同一份 JS 可在两种 WebView 用相同向量复验。 |
| 现有回环绑定在 WS upgrade 验证 bearer，`RacpServer.accept` 接受已认证的 `ConnectionAuth`。 | 中继升级最多看见桌面的安装 bearer。手机验证桌面后，把 `auth` 作为第一条加密记录。桌面复用 `DeviceTokenAuthenticator` 和 `RacpServer.accept`，然后走 RACP 初始化及 `connection/pair`。配对码有效五分钟，只兑换一次。设备令牌须在新通道内出示，桌面可单独吊销。 |
| 现有 40 个 RACP 操作，桌面有 241 个 IPC 调用及 24 种 IPC 事件。`turn/prioritize` 只改变队列。原生历史有 5–8 条时 RACP 历史为空。子记录单独读到 7 条，计划通知只到桌面。 | 定义原生 `session/history` 分页、`subagent/list`、`subagent/read`、`plan/pending` 及按版本执行的 `approval/respond`、带 `expectedTurnId` 的 `turn/steer` 和只读 `session/models`。设备 owner 也受手机白名单约束。项目、文件/diff、终端和附件均在范围外。 |
| 两类工具审批的四个准许/拒绝实验均观察到真实文件效果。五个阻断点的 Rust pending 数均为 0。R20 重发同一 ID。桌面先答后，远程卡到回合结束才被记为 canceled。 | OMP 桥拥有工具/提问等待，host-core 拥有计划提案事务。双方共用实际等待方发布的第一个有效终态，重复答复不再执行。工具最多 120 秒，更早的运行时截止优先。计划独立于提交回合，沿用提案自身期限，当前为 30 分钟。 |
| `pairedDevice:true` 遇到 `applyCeilingToPairedDevices=false` 时默认豁免。即便桌面桥算出更严模式，`agent-ipc.ts` 调用 `ompSessions.prompt` 仍漏传 `permissionMode`。 | 按可信入口及配对来源强制默认 `ask` 上限，owner、approver 同样受限，只有桌面可调高。队列保存准入上限，派发时复查。引导既有较宽权限回合前须先收紧。配置和计划批准不得间接放宽。MR3 须以真实工具的阻断效果证明执行边界。 |
| 9 个场景完整补回 137 条有序事件，另有 77 条仅实时。不同 epoch 全部要求重同步。 | 窗内从最后连续应用的 `{epoch,sequence}` 补发。换 epoch、淘汰或游标超前时，以原生历史、会话开放请求、待决计划和活跃项快照重同步，再衔接后续事件。手机显示缺口、最终结果和子调用归属，不补造增量或工具进度。 |
| MR0 确认提问卡与编辑器可提取展示逻辑，桌面对话、工具及输入框部分依赖 Electron 和本地状态。 | 手机用有范围的数据及动作复用组件。由 MR4 在设备上验收输入法、卡片、锁屏及前后台恢复。 |

核对入口包括[设备认证](../../app/packages/racp/src/auth.ts)、[回环绑定](../../app/packages/racp/src/ws-binding.ts)、[RACP 准入](../../app/packages/racp/src/server.ts)、[操作和角色](../../app/packages/shared/src/racp.ts)、[Agent Host](../../app/packages/agent-host/src/agent-host.ts)、[事件日志](../../app/packages/agent-host/src/event-log.ts)、[桌面桥](../../app/apps/desktop/electron/main/agent-host-bridge.ts)、[OMP 调度及计划 IPC](../../app/apps/desktop/electron/main/ipc/agent-ipc.ts)、[活请求所有者](../../app/apps/desktop/electron/main/runtime/omp-session.ts)、[原生历史](../../app/apps/desktop/electron/main/ipc/session-ipc.ts)和[计划期限](../../app/crates/host-core/src/db.rs)。

## 实际执行的检查

环境为 macOS arm64（Darwin 22.5.0）。`nvm use 24` 选中 Node v24.14.0、npm 11.9.0。文档命令使用与 `app/package.json` 一致的缓存 pnpm 10.34.5。向量计算使用 Python 3.12.0 和 cryptography 44.0.3。

| 命令及工作目录 | 退出码与关键输出 |
|---|---|
| worktree 根执行 `git status --short`、`git branch --show-current`、`git log -3 --oneline`、`git submodule status` | 均为 0。开始时工作树干净，分支 `codex/mobile-remote-mr1`，提交依次为 `6c9ce67c`、`68cfa932`、`9569d1c9`。两个 gitlink 均未初始化，OMP 为 `62bc57be`，PI-Desktop 为 `0111e306`。 |
| `git --no-optional-locks -C /tmp/paseo-ref-r30/relay rev-parse HEAD` 及对 `/tmp/paseo-ref-r30/paseo` 的同一命令 | 均为 0。Elixir 为 `5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2`，端点为 `1c479d7b3d651004279abf653c37453a9792f3c3`。从固定提交只读核对路由、控制信封、公钥校验、记录和依赖锁。 |
| worktree 根执行 `python3 -`，从标准输入运行独立向量计算 | 0。用 cryptography 的 X25519、ChaCha20Poly1305 和标准库 HMAC/SHA-256 复算固定 fixture，输出 `cacophony.txt 6 messages match` 与 `noise-c-basic.txt 6 messages match`，另核对了向量提供的握手摘要。按新规范第 2 节的输入，项目握手摘要为 `edc1efe3e2c3739a509ed6014c3246832589e63fdd9744f78113fd957a8bc3aa`。179、65,537、65,562 字节的三条记录摘要均已写入规范。认证样本使用不可登录的 `vector-only`。 |
| 在 `app/` 执行 `source "$HOME/.nvm/nvm.sh"`、`nvm use 24`、`export PATH="$HOME/Library/pnpm/.tools/pnpm/10.34.5/bin:$PATH"`、`pnpm docs:check` | 0。`check:locales` 输出 `Verified 82 English/Chinese specification pairs.`，`check:docs` 输出 `Verified 529 documentation pages.`。另有 5 条既有 ADR 缺少 Consequences 小节的提示。 |
| worktree 根执行 `git diff --check` | 0，无输出。 |
| worktree 根执行 `python3 -`，核对两种语言的 E2E 场景和追溯矩阵 | 0。每种语言各有 13 个唯一 ID，每个均在场景标题和矩阵各出现一次。 |
| worktree 根执行 `python3 -`，逐项检查变更中的本地链接、锚点、向量及新文件空白；以 `git status --short --branch`、`git submodule status` 核对范围 | 均为 0。83 个新增或改写的本地引用均可定位。两种语言的 6 项已知答案完全一致。21 个变更文件均为 Markdown，其中 3 个新文件也单独通过空白检查。暂存区为空，HEAD 仍为 `6c9ce67c`，两个子模块保留原 gitlink。 |

## 未决事项与交接

- MR2–MR4 的 E2E 尚未实施或运行，本轮也未重跑 MR0 的真实 OMP 实验。独立复算验证的是规范的已知答案。中继互通与配额并发故障属 MR2，实际设备身份、OMP 权限与双端结算属 MR3，WebView、真机和桌面全量回归属 MR4。
- 待用户确认本规范及第一版操作范围。请复核五分钟配对码、按桌面安装计量、仅保护模式、工具最多 120 秒及计划独立期限。确认后按规划处理 ADR 0334 的 Accepted 状态。官方配额数值及地区预算、分发账号和包标识可在相应阶段决定。
- 下一轮为 **R30/MR2 中继**。用户确认 MR1 后，从复审基线建立新的专用分支及 worktree，基于上述 Elixir 固定提交建立中继小分支并交付共用镜像，保留许可证和修改声明。按 `E2E-MOBILE-relay-route-isolation`、`E2E-MOBILE-relay-quota-accounting`、`E2E-MOBILE-relay-content-blindness` 验收。MR2 可使用可配置的测试额度。规划第 7 节无需调整。

## 规划模型复审（2026-11-21）

由规划模型复审，未运行任何产品代码。

- **独立复算加密已知答案**：另写了一份不依赖本轮脚本的 Noise NK 实现（Python 3.12.0、cryptography 44.0.3，脚本放在仓库外的临时目录 `/tmp/r30-verify/`，只读取固定提交的 fixture 和本规范文本）。两组公开用例全部对上（第一组 6/6；第二组 7/7，含握手摘要），规范第 2 节的 6 项项目答案（NK 消息 1、消息 2、握手摘要、认证记录及两条分块边界记录的 SHA-256）逐字节一致，长度 155/179、65,537、65,562 字节也一致。中文规范中的同一组十六进制值各出现一次。
- **改动范围**：ADR 0205 只在文末追加修订段落，没有改写历史决定。安全规范把原有规则限定在 SSH 和网关两种方式上，再给手机中继另加规则，没有放宽已有约束。
- **复审时请用户留意的取舍**：
  - 工具审批在手机上最多等 120 秒。第一版没有推送，用户需要在两分钟内打开 App 作答，否则按拒绝处理。
  - 官方中继的安装凭证无需账号即可申请，可能有人批量申请来叠加免费额度；规范靠申请限流来缓解，具体额度是运营决定。
- **复审后重跑**：`check-locales.mjs` 退出 0（82 对），`check-docs.mjs` 退出 0（529 页），`git diff --check` 退出 0；本证据中的工作区相对链接全部存在；英文 E2E 计划中 13 个 `E2E-MOBILE-*` 场景标题都在 `## R30 mobile remote control` 下。

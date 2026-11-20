# 手机远程控制规划

2026-11-19 起草，2026-11-20 按用户选择的方案 A 修订。状态为规划，未实现。设计决定见
[ADR 0334](../app/docs/adr/0334-mobile-remote-through-blind-relay.md)（Proposed），任务见
[任务看板](04-task-board.md) R30。本文的源码行号与数量以 `ef93f842` 为准，改动后需重新核对。

## 1. 用户决定

| 日期 | 事项 | 决定 |
| --- | --- | --- |
| 2026-11-19 | 使用范围 | 所有用户开箱即可使用，也可以自建服务器做中间连接 |
| 2026-11-19 | 官方中继 | 项目运营，部署香港/海外节点和中国大陆节点 |
| 2026-11-19 | 手机客户端 | Capacitor App |
| 2026-11-19 | R12 | 保留 `packages/agent-host` 和 `packages/racp`，其余 Pi 遗留代码照常删除 |
| 2026-11-20 | 手机的角色 | 和 Paseo 一样只做远程控制和显示，不在手机上调用模型或运行代理 |
| 2026-11-20 | 方案 | 方案 A：自建协议、中继和 App；不采用 OMP Collab |
| 2026-11-20 | 执行方式 | 本规划由规划模型写；各阶段交给 Codex `gpt-6.2-astra` 执行，每个阶段一个新分支 |
| 2026-11-21 | 中继 | 基于 Paseo 的 Elixir 中继 v2（Apache-2.0）建小分支，加入匿名安装凭证、连接准入和流量配额；官方与自建共用同一镜像 |
| 2026-11-21 | 计划 | 手机第一版可以批准或驳回计划，所选权限模式受权限上限约束 |

2026-11-19 选择的“与桌面相同”按 2026-11-20 的说明收窄为第 5 节的第一版范围，其余功能以后逐项加入。

## 2. 现状（已核对源码）

| 事实 | 位置 |
| --- | --- |
| OMP 以 `omp --mode rpc-ui` 子进程在桌面运行 | [decisions/001-omp-transport.md](decisions/001-omp-transport.md) |
| `agent-host` 负责排队、审批、带游标的事件日志；桌面通过 IPC 处理函数驱动它，OMP 会话的排队与结束已经过它 | `app/apps/desktop/electron/main/agent-host-bridge.ts`、`bootstrap/omp-sessions.ts:83` |
| `racp` 的服务端和客户端可替换传输层；设备令牌只存 SHA-256；一次性配对码经 `connection/pair` 换设备令牌 | `app/packages/racp/src/auth.ts`，ADR 0285 第 1、3 条 |
| RACP 定义 40 个操作 | `app/packages/shared/src/racp.ts:522` |
| 桌面窗口与主进程之间是 265 个 IPC 通道（241 个调用、24 个事件），不是网络协议（2026-11-21 更正，原记 240 个调用） | `app/packages/shared/src/protocol.ts:59` |
| 渲染层有 82 个文件直接使用桌面 API（`lib/api` 或 `window.piDesktop`） | `app/apps/desktop/src` |
| 桌面的工具审批走 OMP 的 `select`/`confirm` 扩展弹窗，靠描述符区分 | `app/packages/omp-runtime/src/session/approval-protocol.ts` |
| 现有远程设计方向相反（桌面经 SSH 连远端 `pi-host`），`pi-host` 产品入口已关闭 | ADR 0286、ADR 0331 |
| 规范规定项目不运营网关、不设账号服务（D385） | `app/docs/spec/05-security/02-remote-control-security.md` §3.1、§8 |

## 3. 参考实现（2026-11-20 核对）

### Paseo（`getpaseo/paseo`、`getpaseo/paseo-relay`，Apache-2.0）

| 环节 | 做法 | 出处 |
| --- | --- | --- |
| 结构 | daemon 在电脑上运行 Claude Code、Codex 等；手机 App（Expo）、命令行和桌面窗口都是同一套 WebSocket 协议的客户端 | `docs/architecture.md` |
| 连接 | daemon 主动连 `relay.paseo.sh:443`；配对时用户同意才开启中继 | `packages/server/src/server/config.ts:39` |
| 配对 | 二维码链接 `https://app.paseo.sh/#offer=…`，含 serverId、daemon 公钥、中继地址、TLS、最低安全模式，放在 `#` 后 | `packages/protocol/src/connection-offer.ts` |
| 加密 | `Noise_NK_25519_ChaChaPoly_SHA256`，计数器防重放，记录分块 | `docs/relay-endpoint-security.md` |
| 手机身份 | 手机没有长期密钥；拿到配对链接即可连接，可选密码；不能按设备吊销 | `SECURITY.md` |
| 中继 | Elixir 分布式服务，可自建，按 serverId/connectionId 转发密文 | `paseo-relay/README.md` |
| 推送 | daemon 直接调用 Expo 推送服务，内容为明文（含终端名、工作目录） | `packages/server/src/server/push/push-service.ts:24` |

我们照搬 Noise NK 和“中继默认关闭”，另外加上按设备吊销，推送不带内容。Paseo 的桌面窗口本来就是网络协议客户端，
所以它的手机功能多；我们的桌面窗口走 IPC，手机功能只能逐个接入 RACP。

### OMP Collab（固定运行时的 `docs/collab.md`、`packages/collab-web`）

有现成的网页客户端和看不到内容的中继，手机可以看会话、发消息、中断。不采用的原因：只接在终端交互模式，桌面的
`rpc-ui` 模式不能用（`collab/host.ts:230`）；会把桌面的审批弹窗转发给持完整链接的人；中继由上游运营且不提供自建；
每个会话一个链接；没有推送。

## 4. 目标架构

```text
手机 App ──WSS(主动连出)──► 中继（官方或自建） ◄──WSS(主动连出)── 桌面（Agent Host，运行 OMP）
    └────────── Noise NK 端到端加密，中继解不开 ──────────┘
                  通道内是 RACP JSON-RPC
```

- 桌面不监听网络端口。第一台手机配对、用户同意之前，不连中继。
- 中继只按路由编号转发密文，不授权任何会话操作。官方中继和自建中继是同一个开源程序和容器镜像。
- 配对：桌面显示二维码，内容为中继地址、桌面路由编号、桌面静态公钥和一次性配对码（放在链接的 `#` 后）。
  手机完成 Noise NK 握手、确认是这台桌面后，用配对码换 RACP 设备令牌，之后每次连接都在通道里出示。
  设备列表和吊销在桌面上。
- 没有账号系统。中继只用每个安装各自的匿名凭证做限流和配额。

## 5. 第一版手机功能

| 做 | 不做（留在桌面） |
| --- | --- |
| 会话列表与状态 | 设置、服务商与密钥 |
| 对话记录：实时与历史，含工具详情、子智能体 | 插件、插件市场、插件面板 |
| 发送消息、追加引导 | 记忆、技能、规则管理 |
| 停止当前回合 | “在 Finder 中显示”等桌面系统操作 |
| 工具审批（经 `approval/respond`，受权限上限约束） | 调高权限上限 |
| 回答提问卡 | 项目管理 |
| 请桌面切换模型或模式（由桌面执行） | |
| 批准或驳回计划（所选权限模式受上限约束，2026-11-21 加入） | |

模型始终在桌面运行。手机发起的回合默认最高 `ask`，只能在桌面上调高。

## 6. 与现有规范和决定的差异

以下修订在 MR1 写进规范，在那之前不改规范正文。

| 现有内容 | 改为 |
| --- | --- |
| [00-scope](00-scope-and-decisions.md) §4：远程部署不做 | 手机远程控制及其中继、推送服务纳入范围；云同步、多人协作、商业计费仍不做（已修订） |
| D385：项目不运营共享网关 | 项目运营看不到内容的共享中继；仍然只有桌面签发的凭证能授予权限 |
| ADR 0205 第 5 条：网关负责认证、授权、审计 | 中继只做转发；认证、授权和审计在桌面上 |
| ADR 0205 第 6 条：生产环境用独立 Agent Host | 生产环境由桌面充当 Agent Host，代码放在 `electron/main/index.ts` 之外 |
| 安全规范 §3.3 签名路由上下文、§6.9 网关转存附件 | 不适用。附件在加密通道里分块传 |
| 安全规范 §4.3 权限上限只适用于经网关连接的客户端 | 也适用于经中继连接的手机 |
| R12 删除 remote/RACP | 保留 `agent-host`、`racp`（已修订） |

## 7. 阶段与验收

一次只做一个阶段，每个阶段新建分支和 worktree，交给 Codex `gpt-6.2-astra` 执行，完成后由用户确认再进入下一阶段。

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| MR0 实测与评估 | 见第 9 节 | 证据写入 `docs/validation/`；ADR 0334 的“Open evidence”逐项有结论 |
| MR1 协议与安全规范 | 见第 10 节 | 用户确认规范；`docs:check` 通过 |
| MR2 中继 | Paseo Elixir 中继 v2 的小分支：匿名安装凭证、连接准入、按安装计的连接与流量配额；Docker 镜像；保留 Apache-2.0 许可与修改声明 | 两端转发测试；测试断言中继上只有密文；超出配额被拒绝 |
| MR3 桌面接入与配对 | 经中继的 RACP 传输、二维码配对、设备列表与吊销、权限上限设置、中继开关 | 命令行测试客户端经本地中继驱动真实 OMP 会话（模型用本地脚本化 mock），覆盖审批、停止、断线补发、吊销 |
| MR4 手机 App 第一版 | Capacitor iOS/Android；第 5 节功能；复用渲染组件；令牌存 Keychain/Keystore 并要求生物识别 | 模拟器和真机对接本地中继；桌面行为不变（桌面全量测试） |
| MR5 推送网关 | APNs/FCM；推送不带内容 | 推送内容抽检 |
| MR6 官方中继上线 | 先上线香港/海外节点；大陆节点完成 ICP 备案和合规审查后再上线 | 部署检查、监控、成本上限 |
| MR7 扩展 | 按需加入更多手机功能；国内 Android 厂商推送；局域网直连 | 每批单独验收 |

## 8. 风险

- 加密实现出错，整套设计就失效。照搬 Noise NK，使用经过审计或对照公开测试向量验证的库，不自己设计密码学构件；上线前需要独立安全审阅。
- 手机端 WebCrypto 没有 ChaCha20-Poly1305，需要纯 JS 库（如 Paseo 使用的 `@noble/ciphers`）或原生插件，在 MR1 选定。
- iOS 和 Android 会在 App 进入后台后断开长连接，第一版没有推送，离开 App 就收不到审批提醒。
- 运营：两个地区的中继要做可用性、成本和滥用防护，需要每台桌面的流量和连接配额。
- 分发：Apple 开发者账号（每年 99 美元）和审核；中国区 App Store 需要 App 备案；Android 可以先在 GitHub Releases 发 APK。
- 合规：大陆节点的 ICP 备案主体，以及加密通信、跨境数据可能涉及的其他要求，由用户确认。本计划不作法律判断。
- 复用 Paseo 代码或中继时，需要保留 Apache-2.0 版权与 NOTICE；它的内部协议可能变化，需要锁定版本。

## 9. MR0 执行说明（已完成）

分支 `codex/mobile-remote-mr0`，worktree `.worktrees/mobile-remote-mr0`，基于本规划分支。只做实测和评估，
不改产品行为。

1. **OMP 审批能否远程处理**：OMP 会话中桌面 gate 的审批（带描述符的 `select`）和运行时自带的 `Approve/Deny`
   是否进入 `listPendingToolRequests` 读取的 host-core 待审批表；`agent-host` 的 `ApprovalPort` 经
   `toolResolvePermission` 能否完成批准和拒绝；与 R20 的 `ompResurfaceOpenRequests` 是什么关系。
2. **OMP 事件能否补发**：OMP 的结构化事件（工具详情、子智能体帧、提问卡、计划）是否带顺序号进入 `agent-host`
   事件日志；断开后用 `after` 游标重新订阅能否无损补发，与渲染层实时流逐项比较。
3. **RACP 覆盖**：第 5 节每个功能对应哪个 RACP 操作、由哪个现有 IPC 处理函数支撑；列出缺口。
4. **渲染组件复用**：手机需要的组件（对话记录、工具卡片、审批卡、提问卡、输入框）对 `lib/api`、
   `window.piDesktop`、Electron 专有接口、桌面状态库的依赖清单，评估工作量。
5. **paseo-relay 评估**：只读审阅 `getpaseo/paseo-relay` 与 `getpaseo/paseo/packages/relay` 的中继协议
   （serverId/connectionId、控制和数据连接）、配额与运维要求、许可证义务；能否不改动地承载本设计，
   还是需要分支或兼容实现。不部署任何服务。

验证前两项使用真实 OMP 运行时和本地脚本化模型，不调用真实付费模型。结果写入
`docs/validation/Mobile-remote-MR0-<日期>.md`，并更新 ADR 0334 的“Open evidence”、看板和 `HANDOFF.md`。

2026-11-21 完成并复审，结果见 [MR0 证据](validation/Mobile-remote-MR0-20261121.md)（提交 `68cfa932`）。

## 10. MR1 执行说明（交给 Codex）

分支 `codex/mobile-remote-mr1`，worktree `.worktrees/mobile-remote-mr1`，基于 MR0。只写规范和设计文档，
不改产品代码，不建中继分支（MR2 做）。规范和 ADR 用英文；规范按 `check-locales.mjs` 的要求同时提供中文对照。

1. **新规范**（放在 `app/docs/spec/03-runtime/`，按该目录 README 与 `NAV.md` 编号和登记），内容：
   - 中继线协议：Paseo v2 控制连接与数据连接、serverId/connectionId；本项目分支新增的匿名安装凭证、连接准入、按安装计的连接数与字节配额；关闭码和错误；版本锁定。
   - 端到端加密：`Noise_NK_25519_ChaChaPoly_SHA256`，只允许受保护模式、不支持旧方案；本项目自己的 prologue；记录分块；任何记录错误即关闭通道；库的选择与测试向量；手机端的实现方式。
   - 配对链接：中继地址、路由编号、桌面静态公钥、一次性配对码、过期时间、最低安全模式，放在 `#` 后；中继默认关闭，配对时经用户同意开启。
   - 通道内认证：握手后的第一条消息；配对码经 `connection/pair` 换设备令牌，之后出示设备令牌；如何复用 `DeviceTokenAuthenticator` 与 `RacpServer.accept`；设备列表与吊销。
   - 手机操作目录：第 5 节每项对应的 RACP 操作和角色；MR0 列出的新增操作契约（原生历史分页、子智能体列表与读取、待决计划快照与批准/驳回、向指定运行中回合追加引导、当前与可选模型的只读视图）；第 5 节“不做”的操作对手机不开放。
   - 审批终态：桌面与手机共用唯一终态，由实际等待方发布；截止时间（桌面 gate 120 秒与远程 30 分钟的取舍）；两端同时回答时的规则；计划批准同样适用。
   - 权限上限：经中继配对的设备一律适用上限，默认 `ask`，只能在桌面调高；在 OMP gate 实际执行，覆盖排队、追加引导、会话配置变更和计划批准中选择的权限模式；针对 MR0 发现的两处问题（配对设备默认豁免、OMP 发送路径不传 `permissionMode`）写出要求，实现留给 MR3。
   - 断线恢复：同一 epoch 内补发；epoch 变化或超出保留窗口时，用原生历史、开放请求快照和待决计划重新同步；哪些事件只实时提供。
2. **修订远程控制安全规范**（`05-security/02-remote-control-security.md` 及中文对照）：中继（不是网关）的信任区、经中继设备的身份与吊销、权限上限、传输保护、配额与滥用防护、审计，并加修订记录。
3. **威胁模型**：至少覆盖中继运营方、泄露的配对链接、丢失的手机、重放与降级、经手机进入的提示注入。
4. **ADR**：ADR 0205 加修订说明并指向 ADR 0334；ADR 0334 保持 Proposed，规范经用户确认后再改为 Accepted。
5. **E2E 场景**：按 `06-delivery/04-e2e-test-plan.md` 的命名方式列出 MR2–MR4 要实现的场景 ID，只写场景不实现。

验收：`pnpm docs:check` 与 `git diff --check` 通过；结果写入 `docs/validation/Mobile-remote-MR1-<日期>.md`；
更新看板 R30 和 `HANDOFF.md`。如需调整第 7 节的后续阶段，写明原因。

## 11. 待用户决定

1. 第 5 节的第一版范围：2026-11-21 加入计划批准，其余按现表进入 MR1；如需调整，在确认 MR1 规范时提出。
2. Apple 开发者账号、App 名称和包标识（与桌面的应用标识、更新源分开）。
3. 大陆节点的备案主体和预算；官方中继的配额策略（免费额度、超出后怎么办）。
4. MR1 规范确认后，ADR 0334 改为 Accepted。

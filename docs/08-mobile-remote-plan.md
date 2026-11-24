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
| 2026-11-21 | 审批时限 | 手机上的工具审批最多等 120 秒 |
| 2026-11-22 | MR1 | 规范确认，ADR 0334 改为 Accepted；MR2 交给 Codex `gpt-6.2-astra` |
| 2026-11-22 | 工具链 | MR2 只用 Docker Desktop 构建和测试中继，本机不装 Erlang/Elixir |
| 2026-11-23 | MR2 | 复审通过并提交（`85a5dde9`）；保留导入的两个基础镜像，删除临时文件；开始 MR3 |
| 2026-11-23 | MR3 拆分 | 规划方把 MR3 拆为 MR3a（通道与权限）、MR3b（手机数据）、MR3c（配对与界面），每步单独分支、单独验收 |
| 2026-11-24 | MR3a | 复审通过并提交（`4ee822cc`）；开始 MR3b |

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
| MR2 中继 | Paseo Elixir 中继 v2 的小分支：匿名安装凭证、连接准入、按安装计的连接与流量配额；Docker 镜像；保留 Apache-2.0 许可与修改声明；只在 Docker 容器内构建和测试（见第 11 节） | 两端转发测试；测试断言中继上只有密文；超出配额被拒绝 |
| MR3a 通道与权限 | 见第 12 节 | E2E-MOBILE-protected-records、operation-allowlist、owner-settles-approvals、gate-ceiling、turn-control |
| MR3b 手机数据 | 见第 13 节 | E2E-MOBILE-versioned-plan-decision、resume-and-resync；补齐 MR3a 五个场景中延至 MR3b 的子项 |
| MR3c 配对与界面 | 配对码与二维码、`connection/pair`、设备列表与吊销、中继选择与同意、权限上限设置界面、多语言（规范第 3、4 节） | E2E-MOBILE-pair-and-revoke；界面组件测试 |
| MR4 手机 App 第一版 | Capacitor iOS/Android；第 5 节功能；复用渲染组件；令牌存 Keychain/Keystore 并要求生物识别 | 模拟器和真机对接本地中继；桌面行为不变（桌面全量测试） |
| MR5 推送网关 | APNs/FCM；推送不带内容 | 推送内容抽检 |
| MR6 官方中继上线 | 前置：中继计量改为按块预扣并按安装分片，去掉每条消息一次同步落盘（MR2 复审发现）；镜像与依赖的分发方式。先上线香港/海外节点；大陆节点完成 ICP 备案和合规审查后再上线 | 吞吐基准达标；部署检查、监控、成本上限 |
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

## 10. MR1 执行说明（已完成）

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

2026-11-21 完成并复审，结果见 [MR1 证据](validation/Mobile-remote-MR1-20261121.md)（提交 `ce9361ca`）；2026-11-22 用户确认规范。

## 11. MR2 执行说明（已完成）

分支 `codex/mobile-remote-mr2`，worktree `.worktrees/mobile-remote-mr2`，基于 MR1。按第 23 号规范第 1 节实现中继小分支，
不改桌面和手机代码（MR3、MR4 做）。

1. **代码位置与来源**：把 `getpaseo/paseo-relay@5f4b7636` 受版本控制的文件复制到 `app/apps/relay/`（来源是只读克隆
   `/tmp/paseo-ref-r30/relay`，先核对提交和工作树干净）。新增 `UPSTREAM.md`，记录上游地址、提交、复制日期和修改过的文件；
   保留 `LICENSE`；修改过的文件加显著的修改声明（Apache-2.0 第 4 条）。该目录没有 `package.json`，不进入 pnpm 工作区；
   确认仓库现有检查不受影响。
2. **按规范第 1 节实现**：
   - 每次升级都要求并回显子协议 `omp-relay.v1`，只接受 `v=2`；
   - `POST /v1/installations` 匿名签发安装凭证（限流、只返回一次、`Cache-Control: no-store`、只存哈希），以及凭证轮换和吊销；
   - 桌面控制和数据连接必须带安装凭证；手机连接不带凭证，按在线路由、安装预算和待握手上限准入；
   - 每个 connectionId 只允许一对数据连接，重复的拒绝，不能变成广播；
   - 并发槽（含 15 秒等待）、按安装和来源限制连接尝试频率、双向按实际载荷字节预留与计量、固定 UTC 窗口额度、超额的整条消息在转发前拒绝；关闭消息压缩；
   - 规范表格中的 HTTP 状态码和 WebSocket 关闭码；
   - 额度在重连、凭证轮换、进程重启后不重置；额度存储不可用时一律拒绝。MR2 只要求单节点持久实现，多节点共享存储写出设计并标注未实现；
   - 所有额度可通过环境变量配置，测试用小额度。
3. **测试**：ExUnit 单元测试，以及 `06-delivery/04-e2e-test-plan.md` 中的 `E2E-MOBILE-relay-route-isolation`、
   `E2E-MOBILE-relay-quota-accounting`、`E2E-MOBILE-relay-content-blindness`。上游原有测试和 `scripts/ci.sh` 的检查（格式、依赖、测试、release、容器健康与就绪）继续通过。
4. **只用 Docker**：本机不安装 Erlang/Elixir。用上游锁定的构建镜像（`hexpm/elixir:1.20.2-erlang-29.0.2-…`；与 `.tool-versions` 中 29.0.3 的差异要记录）在容器内运行 `mix` 和测试，构建 release 镜像并跑健康与就绪检查。每条 docker 命令都加 `DOCKER_CONTEXT=desktop-linux`，不执行 `docker context use`，不改用户的 Docker 配置；镜像只打本地标签（如 `omp-relay:mr2-dev`），不推送；只清理自己创建的容器和镜像。Docker Desktop 没有运行时，先做不依赖它的部分，并在证据中写明。

验收：上述测试在容器内通过；`pnpm docs:check` 与 `git diff --check` 通过；结果写入 `docs/validation/Mobile-remote-MR2-<日期>.md`（含镜像 digest、上游与分支提交、依赖锁、命令与退出码）；更新看板 R30 和 `HANDOFF.md`。规范与实现不一致时，先记录差异和原因，再做最小的规范修订。

2026-11-23 完成并复审，结果见 [MR2 证据](validation/Mobile-remote-MR2-20261122.md)（提交 `85a5dde9`）。复审发现计量路径每条消息一次同步落盘，已列为 MR6 前置条件。

## 12. MR3a 执行说明（已完成）

分支 `codex/mobile-remote-mr3a`，worktree `.worktrees/mobile-remote-mr3a`，基于 MR2。只做第 23 号规范第 1、2、4、5、6、7 节中下列部分；配对界面和新的数据操作留给 MR3c、MR3b。代码放在新的模块里，不依赖 R12 计划删除的 `electron/main/remote/` 与 `apps/pi-host`，也不往 `electron/main/index.ts` 等大模块里堆逻辑。

1. **加密通道包**：新建工作区包（如 `packages/mobile-relay`），引入固定提交 `getpaseo/paseo@1c479d7b` 的 `packages/relay/src/noise` 状态机和受保护记录编解码，保留 Apache-2.0 许可并标明修改；只保留受保护模式，使用本项目 prologue，依赖 `@noble/*` 2.4.0。测试必须逐字节通过固定 fixture 的两组公开用例和规范第 2 节的 6 项项目已知答案，并覆盖篡改、重放、反射、乱序、截断、超长和降级。
2. **桌面连中继**：Electron 主进程中的新模块实现控制连接与数据连接（规范第 1 节）、安装凭证签发与轮换、只连用户选定的中继。中继开关默认关闭，本阶段只用设置项或测试配置开启，不做界面。安装凭证和桌面静态私钥用 `safeStorage` 加密保存（参照 `remote-host-registry.ts` 的做法），不写入日志。
3. **通道内认证与操作白名单**：握手后的 `auth` 前导记录经 `DeviceTokenAuthenticator` 与 `RacpServer.accept` 接入；按规范第 5 节在分发前执行手机操作白名单（含 owner），本阶段的设备凭证可由测试直接写入凭证存储。
4. **权限上限**（规范第 7 节）：经中继的设备一律受上限约束，默认 `ask`；修复 MR0 发现的两处问题（配对设备默认豁免；`agent-ipc.ts` 调用 `ompSessions.prompt` 时不传 `permissionMode`），在 `packages/omp-runtime/extensions/omp-desktop-gate.ts` 的实际工具门执行，覆盖排队、重试和恢复路径；用真实工具证明更宽松的会话设置下手机发起的回合仍被拦截。如需修改 OMP 核心，停下说明，不要自行打补丁。
5. **审批唯一终态**（规范第 6 节）：桌面和手机共用实际等待方发布的结果；桌面先答时手机卡片立即结算；工具审批最长 120 秒；重复回答返回已存结果。

验证：单元测试；以及用命令行测试客户端经本地中继（Docker 中的 `omp-relay:mr2-dev`，`DOCKER_CONTEXT=desktop-linux`）驱动真实 OMP 运行时和本地脚本化模型，完成上表 5 个 E2E 场景；桌面现有相关测试不回归。不调用付费模型。结果写入 `docs/validation/Mobile-remote-MR3a-<日期>.md`，更新看板 R30 和 `HANDOFF.md`。

2026-11-24 完成并复审，结果见 [MR3a 证据](validation/Mobile-remote-MR3a-20261123.md)（提交 `4ee822cc`）。复审发现两项留给 MR3b：渲染进程可在 `agentPrompt` 中自带 `relayOrigin`；gate 暂时禁止中继回合提交计划和目标。

## 13. MR3b 执行说明（交给 Codex）

分支 `codex/mobile-remote-mr3b`，worktree `.worktrees/mobile-remote-mr3b`，基于 MR3a。按第 23 号规范第 5、6、7、8 节实现手机数据操作和断线恢复；配对和界面留给 MR3c。沿用 MR3a 的设备来源、准入上限、白名单和测试夹具，不另起一套。

1. **原生历史**：`session/history` 接桌面的原生历史读取（`sessionGet → withOmpHistory → readHistory`），按规范第 5 节分页（`beforeItemId` 不含自身、单页上限 200 条与字节预算、稳定条目 ID、`itemId` 单条读取与截断标记、`CURSOR_EXPIRED`）；`session/attach` 返回最新一页原生历史，替换 MR3a 中暂时清空的快照。
2. **子智能体**：`subagent/list`、`subagent/read`，游标由桌面映射到原生字节偏移，记录被替换或截断时返回 `reset`，不接受客户端提供的文件路径。
3. **计划**：`plan/pending`（含按版本的正文分页与 SHA-256）和按版本的 `approval/respond`（`kind=plan`），经 `plans.resolve` 完成；批准时所选权限模式受上限约束，越界的选择在改动持久状态前拒绝；上限和设备归属带入计划后续执行。解除 MR3a 中 gate 对中继回合 `SubmitPlan` 的禁止；目标（goal）仍不对手机开放。
4. **追加引导**：`turn/steer` 带 `expectedTurnId`，送达时核对当前回合；当前回合权限比上限宽时先收紧再注入，无法收紧就拒绝；回合已结束、已替换或不存在时返回 `CONFLICT`，不隐式排队。
5. **模型视图与配置**：`session/models` 只读返回当前和可选的模型绑定，不含密钥、地址和原始配置；`session/configure` 只接受显示的 `mode/providerId/modelId/thinkingLevel` 与版本号，拒绝写入权限模式。
6. **断线恢复**（规范第 8 节）：按手机可见视图过滤后再分配顺序号，范围变化时开新 epoch；`replayComplete:false` 或首次接入时，从实际等待方取一致的快照（会话与队列、最新一页原生历史、开放的审批与提问、待决计划），用顺序号或版本号做栅栏，竞争时重试，再接续实时事件。
7. **MR3a 遗留**：渲染进程经 IPC 发来的 `relayOrigin` 一律剥除，只允许主进程内部调用携带；补齐 MR3a 五个场景中标为“延至 MR3b”的子项。

验证：单元测试；用 MR3a 的命令行测试客户端经本地中继（`omp-relay:mr2-dev`）驱动真实 OMP 运行时和本地脚本化模型，完成 `E2E-MOBILE-versioned-plan-decision`、`E2E-MOBILE-resume-and-resync`，并补测 MR3a 延期子项；相关包测试与桌面回归不退步。不调用付费模型。结果写入 `docs/validation/Mobile-remote-MR3b-<日期>.md`，更新看板 R30 和 `HANDOFF.md`。

## 14. 待用户决定

1. Apple 开发者账号、App 名称和包标识（与桌面的应用标识、更新源分开）。
2. 大陆节点的备案主体和预算；官方中继的配额策略（免费额度、超出后怎么办），MR6 上线前确定。

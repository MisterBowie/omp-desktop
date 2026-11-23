# R30 / MR3a 通道与权限验证（2026-11-23）

候选位于 `codex/mobile-remote-mr3a` 的专用工作树，HEAD 为规划提交 `bb2ff8b9`，中继基线为 `85a5dde9`，产品 main 对照为 `ef93f842`。本轮交付工作树差异，等待复审。

## 验收范围的差异

旧 E2E 计划在 MR3 名下同时要求模型切换、追加引导、计划批准和原生记录。规划第 12 节在这些场景定义之后将 MR3 拆成三个阶段。用户于 11 月 23 日明确按第 12 节分步验收。中英文计划分别在原场景下补充了阶段和断言，保留原有 MR3 整体验收条件。[规划](../08-mobile-remote-plan.md) · [英文计划](../../app/docs/spec/06-delivery/04-e2e-test-plan.md#r30-mobile-remote-control) · [中文计划](../../app/docs/zh-CN/spec/06-delivery/04-e2e-test-plan.md)

| 原场景 | 本轮范围 | 剩余子项及归属 |
| --- | --- | --- |
| protected-records | 固定向量、字符编码、分块、握手身份、无效记录在分发前关闭 | 本场景全部属于 MR3a |
| operation-allowlist | 预置 owner 和其余三种角色，设备和会话范围、越权和未列操作的拒绝 | **延至 MR3b**：当前模型及可用模型视图、切换获准绑定、拒绝不可用绑定。**延至 MR3b**：跨会话子记录、原生历史和带指令外观的工具结果作为纯数据。二维码签发 owner 属 MR3c |
| owner-settles-approvals | gate、原生工具确认和提问的实际等待方仲裁、截止时间、双端重复回答 | **延至 MR3b**：持久计划提案的版本、分页正文及唯一批准事务，见 versioned-plan-decision |
| gate-ceiling | 直接发起、排队、重试、恢复、吊销后再准入、会话既有授权与本机对照 | **延至 MR3b**：追加引导前收窄运行回合、模型或模式切换后的权限复核、计划批准的模式选项与执行队列 |
| turn-control | 文本发起、排队、幂等重送、按回合 ID 停止和中断、回收工具子进程 | **延至 MR3b**：追加引导的预期 ID、失响应重送去重、陈旧追加引导拒绝及后继回合隔离 |
| resume-and-resync | 本轮仅验证队列权限恢复和按授权会话重建工具卡索引 | **延至 MR3b**：原生历史分页、子智能体列表与读取、可见事件游标、断线重放、快照一致性及待决计划重建 |

另一个字段差异出现在提问卡。原 RACP 结构要求每张提问都有 `expiresAt`，broker 据自身的审批期限推算该值。真实 OMP 的提问可以没有截止时间，生命周期由原生等待方决定。手机协议第 6 节补充了这个字段在手机提问上的可选语义，工具审批仍有绝对截止时间。

## 交付与数据责任

| 第 12 节任务 | 实现位置与取舍 |
| --- | --- |
| 1 加密通道 | 新包 `@pi-desktop/mobile-relay` 逐文件保留 Paseo 固定提交 `1c479d7b3d651004279abf653c37453a9792f3c3` 的 Noise 状态机、两组公开用例和原许可证。记录编解码增加 1 MiB 上限及修改声明。每条 WS 连接拥有独立的 NK 握手和双向计数器，应用层只能在完整记录通过认证、长度、方向及 UTF-8 校验后收到回调。三项 Noble 依赖精确锁定 2.4.0。见[来源与许可证说明](../../app/packages/mobile-relay/UPSTREAM.md)、[通道](../../app/packages/mobile-relay/src/channel.ts)、[向量与负例测试](../../app/packages/mobile-relay/src/channel.test.ts)。 |
| 2 桌面连接 | Electron 启动时监听产品数据目录的 `mobile-relay.json`。文件缺省或 `enabled` 未显式设为 `true` 时离线。开启需指定规范的 `wss://host[:port]/ws`，可本地设 `remoteMaxPermissionMode`。同一 TLS authority 签发和轮换安装凭证，控制连接按 sync/connected/disconnected 管理数据连接，退出或切换配置关闭原连接。安装 bearer 依中继分别保存，桌面静态密钥由 Electron safeStorage 封存。配置不可用时关闭入口。见[连接](../../app/apps/desktop/electron/main/mobile-relay/connection.ts)、[存储](../../app/apps/desktop/electron/main/mobile-relay/storage.ts)、[服务](../../app/apps/desktop/electron/main/mobile-relay/service.ts)、[启动接线](../../app/apps/desktop/electron/main/bootstrap/startup.ts)。 |
| 3 认证与白名单 | 首条加密记录受 4 KiB、10 秒及路由绑定约束。`DeviceTokenAuthenticator` 读取 SHA-256 摘要及授权范围，`RacpServer.accept` 成功才发 `auth_ok`。注册范围绑定中继 URL、serverId 与桌面公钥。初始化、结果与 initialized 通知按顺序完成。每次应用分发重新读取设备角色和会话范围，owner 也经过同一目录。拒绝手机的会话级工具授权和直接改权限，待交付的数据接口返回明确错误。见[数据连接](../../app/apps/desktop/electron/main/mobile-relay/data-channel.ts)、[手机目录](../../app/packages/racp/src/mobile-profile.ts)、[RACP 服务](../../app/packages/racp/src/server.ts)。 |
| 4 实际工具门 | MR0 发现通用 RACP 默认豁免配对设备，且 Electron 的 OMP 分支丢失 permissionMode。本轮用受信接入来源绑定 `RelayOrigin {enrollment, deviceId}`，队列沿用 host-core 的 opaque principal 列编码来源，permissionMode 列保存准入上限，兼容已有普通队列项。恢复时重建立项与幂等键，提升时复核设备、角色、会话及当前桌面上限，取准入值与当前值中较严者。桥经 IPC 把上限传到 OMP。gate 的 v2 回合策略由 fence 回执确认，忽略本机历史工具授权，写入 prompt 前再次复核策略。普通本机回合沿用 v1。MR3b 可复用同一来源、准入值和复核接口。见[Agent Host](../../app/packages/agent-host/src/agent-host.ts)、[队列持久化适配](../../app/packages/host-runtime/src/host-ports.ts)、[IPC](../../app/apps/desktop/electron/main/ipc/agent-ipc.ts)、[gate](../../app/packages/omp-runtime/extensions/omp-desktop-gate.ts)。 |
| 5 审批和提问 | MR0 发现 `permissions.pending` 看不到 OMP 等待方，桌面先答后手机可能等到回合结束才显示 canceled。当前桥持有会话、代际、frame ID 与原始期限，按授权会话重发开放请求。工具或提问由等待方写回 OMP 并发布终态，broker 按 ID 去重、索引结果，桌面与手机共用该结果。手机开启时工具等待取运行时截止和 120 秒的较早者，重复响应读取已存结果。桌面已有卡片消费结算事件及绝对截止时间。见[运行时等待方](../../app/apps/desktop/electron/main/runtime/omp-session.ts)、[审批索引](../../app/packages/agent-host/src/approvals.ts)、[桌面卡片](../../app/apps/desktop/src/components/PermissionCard.tsx)、[渲染状态](../../app/apps/desktop/src/stores/slices/events-slice.ts)。 |

## 环境和可复算输入

macOS 13.4 arm64，Darwin 22.5.0，Node 24.14.0，pnpm 10.34.5，Bun 1.4.2。OMP 18.3.0 和 host-core 取自 `/Applications/OMP Desktop.app/Contents/Resources`，OMP provenance 的 fork 提交为 `edec3898d44071206ec201beebea432a2786bd8c`。本轮修改了 gate，所有手机 E2E 和双会话审批回归均加载本工作树编译的 gate。临时 TLS 边缘和 FakeProvider 只监听回环，桌面数据、项目、模型配置及测试会话均在临时目录。CLI 在与 Electron 相同的存储接口上使用临时 AES-GCM 密钥，未实测操作系统钥匙串交互。生产接线使用 Electron `safeStorage`。[实测夹具](../../app/apps/desktop/test/mobile-relay/fixture.mjs) · [命令行手机端](../../app/apps/desktop/test/mobile-relay/phone.mjs)

| 文件 | SHA-256 |
| --- | --- |
| 安装包 `omp-runtime/omp` | `98a005a6ad86001aaad0f970c281eb0f764984a615d6805831930fc536d69469` |
| 安装包 `bin/pi-desktop-host-core` | `9b16d74e6f4def7bc8ee656ee544b3337e9e623af4a34f2c9d504c5e84c85d0b` |
| 安装包 gate（对照摘要） | `449b291e08f0a01ad186cd1be30441b540ce20725b639ec62f6d2df82bff82de` |
| 本轮加载的 gate | `aff966daa96a38aa4078ef86509f5ee0775cd23576cfdf7f6dc41121ee87d1cf` |
| 项目 `pnpm-lock.yaml` | `0cf43ecfb8437b66784f169fbd1719785d6bb40e7f4543fd301cb9531bdca865` |
| 上游公开 fixture | `83d375592fa04ac47fc933ccad71974a397002c04b9ac6ae360db0921343d1d5` |

## 真实链路观察

| E2E-MOBILE 场景 | 运行中观察到的结果 |
| --- | --- |
| protected-records | 经本机 MR2 镜像在 binary 及 Base64 两种模式发送 65,513 和 65,514 字节 RPC，后续 ping 均成功。错误公钥、错误 prologue 时手机发送凭证次数为零。受损标签、重放、反射、错序、截断、旧连接记录、超长及降级均关闭连接。路由不符被拒，安装凭证轮换后原 bearer 返回 401。 |
| operation-allowlist | viewer、controller、approver、owner 的列表只有获准会话。越界读取和订阅、无权启动、嵌入附件以及目录外方法失败。所有角色试探结束后模型请求数仍为零。 |
| owner-settles-approvals | gate 和原生 Approve/Deny 均由桌面与手机分别允许、拒绝。文件仅在实际允许后出现。两端相反答案竞争时每个 ID 只有一个终态，重复回答取该结果。桌面先答，手机在同一回合仍阻塞于下一张提问卡时已收到结算。自填、跳过、陈旧版本和重复回答均覆盖。原生审批在手机断开并重新读取快照后实际等满 120 秒，重连重答仍为 expired。另用 2,500 毫秒的真实 gate 等待验证更早期限，同时在重建 broker 后读取同一提问 ID 和回合并完成回答。 |
| gate-ceiling | 本机先对 write 给予会话授权，再把会话改成 auto。手机以 ask 发起，FakeProvider 首次返回 HTTP 503，重试后真实 write 依然阻塞，拒绝后文件不存在。另一条请求以 auto 入队，在磁盘上读回设备、enrollment 和 auto。桌面降为 ask 后重建 broker，重送相同幂等键仍指向同一队列项，恢复后 gate 按 ask 阻塞。另一个已吊销设备的排队项提升失败，模型未收到该输入。最后由本机在同一 auto 会话写入成功。 |
| turn-control | 在 gate 允许后启动临时项目内的 `/bin/sleep` 并记录 PID，按回合 ID 中断后 `kill(pid, 0)` 返回 ESRCH，后继队列继续。再次停止旧 ID 得到原 interrupted 终态，当前等待提问的另一回合可停止。终止后会话仍绑定原项目。 |

## 命令、退出码与基线

以下 JS 命令在 `app/` 执行。运行原始输出保存在本机 `/private/tmp/omp-mr3a-validation/`。证据和测试代码只使用公开向量或临时生成的凭证。

| 验证 | 退出码及结果 |
| --- | --- |
| `CI=true npm_config_registry=https://registry.npmjs.org pnpm install --frozen-lockfile --ignore-scripts` | 0，14 个工作区项目。锁文件只增加工作区入口及 Noble 2.4.0，原传递依赖版本保留。见 `frozen.log`。 |
| `diff -qr` 核对固定提交的 `src/noise`，`cmp` 核对 LICENSE | 两项均逐字节相同。Python 3.12.0 + cryptography 44.0.3 在临时目录运行规划方脚本副本，读本工作树 fixture 与英文协议，退出 0。公开 fixture 输出 6/6、7/7 match，六项项目答案全为 MATCH。认证明文/记录为 155/179 字节，两条边界记录为 65,537、65,562 字节。默认 Python 缺少 cryptography 导致的初次退出 1 单独记录。见 `independent.log`。 |
| `pnpm -r --no-bail` 对 shared、mobile-relay、agent-host、omp-runtime、racp、host-runtime 分别加 `--filter @pi-desktop/<包名>` 后运行 `test` | 0。shared 1010、mobile-relay 21、agent-host 49、omp-runtime 609、racp 21、host-runtime 36，共 **1746/1746**。指定 `OMP_SIDECAR_TEST_RESOURCES` 指向安装包资源，回环 WS 测试允许监听。见 `units-accepted.log`。 |
| `node --test` 运行下列桌面套件 | 0，**206/206**，跳过 0。包括旧有的并发审批、运行时拒绝与抛错语义，以及新增的密钥封存、来源绑定、默认禁用、提前发送 RPC 的边界断言。旧启动器在本环境报 version-mismatch，两个实测夹具支持通过环境变量选择已校验的打包运行时。见 `desktop-accepted.log`。 |
| `node --test apps/desktop/test/{omp-ask-custom-answer-e2e,omp-execution-policy-e2e}.test.mjs` | 1，两个均在 `preparePatchedTree` 校验空 OMP 源码子模块时失败，尚未进入用例断言。将 `main@ef93f842` 用 `git archive` 导出到临时目录，冻结安装（官方源，0）、构建相关包（0），同两项同因失败。基线组合另含 F7，基线临时目录无开发启动器，3 项共退出 1；候选 F7 以安装包成功。见 `legacy-final.log`、`base-desktop.log`。本轮真实 OMP 的自填、跳过与实际写入拦截有独立 E2E 证据。 |
| `pnpm typecheck`、`pnpm lint`、`pnpm docs:check`、`node scripts/check-architecture.mjs` | 分别退出 0；typecheck 包含桌面生产构建，文档检查覆盖 82 对中英文规格、529 页。见 `typecheck-accepted.log`、`lint-accepted.log`、`docs-accepted.log`、`arch-accepted.log`。 |

桌面回归在 zsh 下用以下文件集，环境与真实 OMP 验证一致。

```sh
node --test apps/desktop/test/{agent-host-bridge-per-turn-ceiling,asktool-card-custom-answer,bootstrap-settings-resilience,composer-permission-mode,omp-host-tool-adapter,omp-host-tool-bridge,omp-only-remote-hosts,omp-session-bridge,omp-session-configure-ipc,omp-session-configure,omp-session-failclosed,omp-session-host-mutation-gates,omp-session-ipc-result,omp-session-ownership,omp-start-handler-semantics,omp-terminal-delivery,permission-inline,omp-session-concurrent-approval-e2e,racp-remote-host-client,mobile-relay-boundary}.test.mjs
```

本地中继镜像 ID 为 `sha256:760331fe68edca27b5272287733cfed897ca73a2dd352792da561d139bbaba9b`。`DOCKER_CONTEXT=desktop-linux docker port omp-mr3a-20261123-validation 4000/tcp` 退出 0，结果为 `127.0.0.1:55384`。夹具使用进程专用的回环 TLS 证书，验证链指向该临时 CA。以下两条命令分别编译 gate 和运行场景，`D` 为本轮临时目录。

```sh
D=/private/tmp/omp-mr3a-validation
bun build packages/omp-runtime/extensions/omp-desktop-gate.ts --target=bun --outfile "$D/omp-desktop-gate.js"
NODE_EXTRA_CA_CERTS="$D/loopback.pem" OMP_E2E_TLS_KEY="$D/loopback.key" \
OMP_E2E_RELAY_PORT=55384 OMP_E2E_GATE="$D/omp-desktop-gate.js" \
node --test apps/desktop/test/mobile-relay/scenarios.test.mjs
```

gate 编译退出 0。早期中断用例发现夹具遗漏正式启动接线的 `onIdle → agentHost.kick`，会在子进程回收后等待队列超时。夹具已接入同一个空闲通知，并按 macOS 实际路径核对原项目。原生审批的 120 秒与短 gate 的 2.5 秒均使用实际时间，没有快进时钟。

最终合并执行上述 E2E 命令退出 **0**。五个场景共 **7/7** 个用例，跳过 0，总耗时 208.09 秒。审批场景拆成 gate 与提问、原生确认与 120 秒期限、较早截止与冷接入三项。断言可在[场景代码](../../app/apps/desktop/test/mobile-relay/scenarios.test.mjs)中查看，本机原始输出为 `e2-complete.log`。所有模型请求均由本地 FakeProvider 提供脚本化响应。

## 资源清理与工作树核对

先通过 `DOCKER_CONTEXT=desktop-linux docker inspect` 核对容器及其在 `/var/lib/omp-relay` 的唯一匿名卷。验收结束后定向删除并分别复查。

| 实际命令 | 退出码与结果 |
| --- | --- |
| `DOCKER_CONTEXT=desktop-linux docker rm -fv omp-mr3a-20261123-validation` | 0，输出 `omp-mr3a-20261123-validation`。 |
| `DOCKER_CONTEXT=desktop-linux docker container inspect --format '{{.Id}}' omp-mr3a-20261123-validation` | 1，`No such container`。 |
| `DOCKER_CONTEXT=desktop-linux docker volume inspect --format '{{.Name}}' d77d3ee537114d98ae427aed5f178509720be560edd963c477f373d9568efcc4` | 1，`No such volume`。 |

工作树根的 `git diff --check` 退出 0。另对 23 个未跟踪文件逐个运行 `git diff --no-index --check /dev/null <文件>` 检查空白，诊断数为 0。架构脚本在这个嵌套的 `app/` 报告新 TS 文件数为 0，已按同一 800 行阈值独立检查本轮 13 个新增 TS 文件，全部符合。候选 `app/` 下有 53 个新增或修改文件。按仓库相对路径排序，依次拼接 UTF-8 路径、NUL 与文件内容的二进制 SHA-256，再求 SHA-256，结果为 `a8d150969beef3cb4a0554a8063ff18d08bd884018c9ff7d2525aa260f85c931`。

## 待复审与下一轮

R30/MR3a 第 1–5 项已实现并按本轮范围验证。保留两项空子模块测试的失败记录，系统钥匙串的交互留待桌面配对验收。产品核心及 OMP 补丁清单无差异，分支仍为未提交、未推送的工作树候选。下一阶段为 **R30/MR3b**，前置条件是 MR3a 复审通过并确定可依赖的基线。MR3b 应沿用本轮的设备来源、准入上限及等待方终态，补齐表中列出的数据操作及 E2E；QR 配对、设备管理和设置界面按规划归入 MR3c。[任务看板](../04-task-board.md) · [交接](../../HANDOFF.md)

## 规划模型复审（2026-11-23）

由规划模型复审，未重跑 E2E。

- **范围**：33 个已跟踪文件修改，新增 `packages/mobile-relay`、`electron/main/mobile-relay/`、`packages/racp/src/mobile-profile.ts` 与测试。`upstream/` 子模块和 `patches/oh-my-pi/` 无改动，`electron/main/index.ts` 未改，新模块不引用 `electron/main/remote/` 或 `apps/pi-host`。
- **依赖**：`pnpm-lock.yaml` 只新增 45 行，没有删改原有条目，新增内容为新包登记及 `@noble/ciphers`、`@noble/curves`、`@noble/hashes` 2.4.0；三者的 integrity 已向 `registry.npmjs.org` 核对一致。开发依赖仍解析到锁文件原有版本。
- **加密包**：`noise/` 下 4 个文件与 `getpaseo/paseo@1c479d7b` 逐字节相同；修改过的 `protected-records.ts` 带修改声明；LICENSE 保留；fixture 与上游相同；规范第 2 节 6 项已知答案均写入 `channel.test.ts`；prologue 为 `omp-desktop/mobile-relay/1`。
- **权限上限**：`agent-ipc.ts` 对带中继来源的发送要求 OMP 引擎、可信准入和权限模式，缺一即拒；`omp-session.ts` 用 `narrowerPermissionMode` 取会话策略与上限中较严者，中继回合不继承会话授权，准入时如策略变宽即拒绝；gate 对中继回合把审批期限限在 120 秒、隐藏“本会话允许”、忽略已有会话授权。本机会话路径不受影响。`E2E-MOBILE-gate-ceiling` 在会话为 `auto` 且已有本机会话授权时，断言手机写入的实际模式为 `ask`、批准前文件不存在、503 重试后仍受限、重复提交返回同一回合、排队项持久保存设备身份与准入上限。
- **白名单**：`mobile-profile.ts` 默认拒绝；工具审批只允许 `allow-once`/`deny` 且不带权限模式；`turn/start` 只接受纯文本、拒绝 `/` 命令并要求变更键；会话范围在异步检查后复核；事件按授权过滤；快照历史暂为空（MR3b）。
- **凭证存储**：启动时注入 `safeStorage`；文件 `0600`、目录 `0700`，原子写入；加密不可用或 Linux `basic_text` 后端时拒绝保存。中继默认关闭，只有 `mobile-relay.json` 中 `enabled: true` 才连接，地址须为规范的 `wss://主机/ws`，上限默认 `ask`。
- **复审发现（不阻断，列入 MR3b）**：
  1. `agentPrompt` IPC 从请求中读取 `relayOrigin`，渲染进程也能传入。权限只会因此收紧，但可能把本机操作记到某台手机名下，造成审计归属错误。建议在 MR3b 中剥除来自渲染进程的 `relayOrigin`，只允许主进程内部调用携带。
  2. gate 暂时禁止中继回合提交 `SubmitPlan`/`SubmitGoal`，MR3b 实现计划批准时需按规范第 7 节解除并补测。
- **复审后重跑**：`check-locales.mjs` 退出 0（82 对），`check-docs.mjs` 退出 0（529 页），`app/scripts/check-architecture.mjs` 通过，`git diff --check` 退出 0；未跟踪文件中没有 `node_modules`、`dist`、日志、证书或私钥，新文件无行尾空格。

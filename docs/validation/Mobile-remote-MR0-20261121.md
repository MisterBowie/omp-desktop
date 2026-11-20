# R30 / MR0 手机远程控制实测与评估

2026-11-20 至 21 日（北京时间），在 `codex/mobile-remote-mr0` 的 `9569d1c9` 上验证。**两类 OMP 工具审批均可经 RACP 完成批准和拒绝。断线能补回本进程保留的有序事件，但不能完整还原桌面实时流或 OMP 历史。** 手机协议还需处理双端审批结算、计划通知、历史分页、子智能体读取和回合权限上限。中继可复用 Paseo v2 的转发实现，官方按安装配额需要扩展。对应[规划第 5、9 节](../08-mobile-remote-plan.md)与 [ADR 0334](../../app/docs/adr/0334-mobile-remote-through-blind-relay.md)。

## 验证环境与方法

| 项目 | 实际使用 |
| --- | --- |
| 工作树 | `.worktrees/mobile-remote-mr0`。开始时 `git status --short` 无输出。`git submodule status` 中两个 gitlink 均未初始化，OMP 为 `62bc57be`，PI-Desktop 为 `0111e306`。根仓库、`app` 和两份 Paseo 参考仓库均无 CodeGraph 索引 |
| 工具链 | macOS arm64，Darwin 22.5.0。加载 `$HOME/.nvm/nvm.sh` 后执行 `nvm use 24`，Node v24.14.0，npm 11.9.0。构建用本机缓存的 pnpm 10.34.5。工作树的 `app/pnpm-lock.yaml` 与本地 R29 依赖缓存逐字节相同，用 `cp -Rc` 克隆根及各 workspace 的 `node_modules`，9 个依赖包的 `dist` 均从本工作树源码重建 |
| 真实运行时 | 沿用 `omp-plan-submit-e2e.test.mjs` 的 packaged-resources 路径，读取 `/Applications/OMP Desktop.app/Contents/Resources` 中的 OMP、编译后的受信 gate 和 host-core。单独启动子进程。产品窗口没有参与实验。OMP 18.3.0，`edec3898d44071206ec201beebea432a2786bd8c`，`62bc57b+omp-desktop.7`，制品构建用 Bun 1.4.2。探针核对 fork、补丁及 OMP/gate 两个文件的 SHA-256 与 provenance。host-core 握手报 0.1.8、协议 11，其二进制 SHA-256 为 `9b16d74e6f4def7bc8ee656ee544b3337e9e623af4a34f2c9d504c5e84c85d0b` |
| 源码与制品差异 | `git diff v0.1.8 -- app/crates/host-core` 的运行时代码差异仅为更新提醒设置校验，其余为测试。受测的审批、计划和会话读取代码与该制品版本相同。采用现成制品避开 R21、R27 记录的空子模块和开发启动器缺依赖问题，两处 gitlink 均保留原状 |
| 模型和隔离 | 仓库的 `FakeProvider` 在 `127.0.0.1` 随机端口提供脚本化 SSE，`models.yml` 只配置 `m1fake/local-model`。每例使用独立的项目、host-core 数据库和 OMP 运行目录。子智能体用同一假服务按任务标记分流。未使用付费模型、用户会话或用户凭证 |
| 观察点 | 一端用 `OmpRuntimeProcess.onFrame` 记录原始结构帧。同一 `createAgentEventFanout` 同步喂给 `createAgentHostBridge.ingest` 并采集发往 `IPC.event.agentMessage` 的原始载荷。另用生产 `createHostRuntime().wireHost` 采集 `IPC.event.plansChanged`。桌面审批和提问经过 `registerAgentIpc` 注册的真实处理函数 |
| 断线 | 生产 `RacpClient` / `RacpServer` 共用上述 Agent Host。仅用现有 `MemoryLink` 取代网络传输，临时内存设备凭证具有 viewer、controller、approver 角色。每例先完成一个纯文字回合，手机确认收到的游标后断开。对照客户端持续在线。断开期间发起第二个真实回合并作答。新建客户端带旧 `after={epoch,sequence}` 重新订阅。逐条比较对照流中游标之后的全部有序 JSON 信封，包括 ID、次序、载荷与子智能体归属 |

临时脚本保留在本工作树已忽略的 `app/.cache/mr0/probe.mjs`，紧凑观测值在同目录 `observations.ndjson`。脚本依赖上述制品，与现有计划、执行政策、提问和子智能体 E2E 共用夹具。它度量当前缺口，未加入回归套件。证据中的“桌面实时”均指主进程发送到渲染层的 IPC 载荷。“远程”指内存传输上经过鉴权及角色检查的实际 JSON-RPC 调用。

## 1. OMP 审批能否远程处理

**能处理正在等待的运行时请求。** 请求由 OMP 主进程桥按 frame ID、会话、代际持有。桌面扇出同时让 Agent Host 的内存 `ApprovalBroker` 看见 `tool_permission_request`。Rust `PermissionManager.pending` 是进程内 `HashMap`，`listPendingToolRequests` 和 `permissions.pending` 读它。两者在下列每个阻断点均返回空。关闭 Rust 侧等待与批准 OMP 工具是两条不同的调用路径。[Rust 等待集合](../../app/crates/host-core/src/permissions.rs) · [Host 读取适配](../../app/packages/host-runtime/src/host-ports.ts) · [OMP 请求所有者](../../app/apps/desktop/electron/main/runtime/omp-session.ts)

| 实际弹窗 | 试验策略 | 发出的决定 | host-core / 热 Agent Host 待审批数 | 真实效果 |
| --- | --- | --- | --- | --- |
| 桌面 gate `select`，首个 `optionDetails.description` 可解析出 `write` 描述符 | 桌面会话 `ask` | `allow-once` | 0 / 1 | 决定前文件不存在，决定后出现且内容正确，`tool_end.isError=false` |
| 同上 | 桌面会话 `ask` | `deny` | 0 / 1 | 文件始终不存在，`tool_end.isError=true` |
| OMP 原生 `select`，精确选项 `["Approve","Deny"]`，无描述符 | 桌面 `accept-edits` 允许工作区写入，隔离的运行时单独配置 `tools.approval.write=prompt` | `allow-once` | 0 / 1 | 桥将选择送回 OMP，文件出现，结果成功 |
| 同上 | 同上 | `deny` | 0 / 1 | 文件始终不存在，运行时返回工具错误 |

四次均从 `approval/respond` 进入 `AgentHost.respondApproval → ApprovalPort.resolveTool → IPC.invoke.toolResolvePermission → ompSessions.resolvePermission`。首次返回 `resolved`，重复提交同一请求返回 `alreadyResolved=true`，IPC 计数仍为 1。gate 原始选项包含会话授权，远程 broker 默认只发 `allow-once`、`deny`。gate 的桌面卡有 `toolCallId` 和 `argsPreview`，RACP 投影保留工具名、风险、摘要、期限和可选决定，未带这两个字段。原生卡使用通用工具名 `tool`、风险 `high`，frame ID 充当该卡的工具调用 ID。[审批适配与 IPC](../../app/apps/desktop/electron/main/agent-host-bridge.ts) · [OMP 处理分支](../../app/apps/desktop/electron/main/ipc/agent-ipc.ts) · [远程审批投影](../../app/packages/agent-host/src/approvals.ts)

**R20 恢复的是仍在等待的对话框。** 在同一个阻断点调用 `ompResurfaceOpenRequests` 返回 1，桌面收到两次相同 request ID，RACP 日志也出现两条 `approval.requested`，热 broker 只含一项。接入同一 host-core 的空 broker 单靠 `session/attach` 查到 0 项，观察 R20 重发后查到原 ID 的 1 项。实验在回合结束后再调用，返回 0。该 IPC 会遍历所有活会话的审批和提问。手机快照需要按授权会话读取，并按 ID 合并。冷 broker 对照保留了活的 OMP 子进程，与整台桌面重启是两个实验条件。[R20 渲染入口](../../app/apps/desktop/src/features/app/useAppShellRuntime.tsx) · [桥内 resurfaceOpenRequests](../../app/apps/desktop/electron/main/runtime/omp-session.ts)

**桌面先答会产生错误的远程结算状态。** 另一例在桌面 IPC 批准写入后，让同一回合停在下一张提问卡。文件已写入，OMP 已关闭原审批 ID，远程快照仍列出该审批，线上 `approval.resolved` 为 0 条。回合结束时 broker 才发出 `canceled`。OMP 的 IPC 成功分支直接返回，未调用通用分支的 `settleApproval`。MR1 需要约定由实际等待方发布两端共用的终态及截止时间。桌面 gate 默认 120 秒，订阅时 broker 默认 30 分钟。本轮没有等到超时，也没有模拟两设备同时回答。[审批 IPC](../../app/apps/desktop/electron/main/ipc/agent-ipc.ts) · [回合结束清理](../../app/packages/agent-host/src/agent-host.ts)

## 2. 断开后能补回哪些事件

**在同一 epoch 与保留窗口内，所有带 `sequence` 的实测事件均完整补发，包括工具最终结构和子智能体消息的归属。** `afterSequence` 只标出实时帧出现时最近的有序事件，进度与文本增量不会进入回放。下表从手机已确认的 `sequence=7` 之后计数，原生历史列包含前置纯文字回合。桌面列只数 `agentMessage`，计划专用 IPC 单列于下文。Agent Host 还会生成结算、会话状态等事件，所以两条实时流的条数可以不同。

| 第二个回合 | 桌面实时 | RACP 实时 | 新连接回放 | 有序号范围 | OMP 历史 / RACP 历史 |
| --- | ---: | ---: | ---: | --- | ---: |
| gate 批准 / 原生批准（各一例） | 20 | 22 | 14 | 8–21 | 6 / 0 |
| gate 拒绝 / 原生拒绝（各一例） | 19 | 21 | 14 | 8–21 | 6 / 0 |
| 桌面先答，再由远程回答下一张卡 | 28 | 31 | 20 | 8–27 | 8 / 0 |
| 普通 `write` | 18 | 19 | 11 | 8–18 | 6 / 0 |
| `ask`，远程输入自定义答案 | 18 | 20 | 13 | 8–20 | 6 / 0 |
| `task` 及子智能体 `read` | 44 | 45 | 28 | 8–35 | 7 / 0 |
| `SubmitPlan` | 12 | 13 | 9 | 8–16 | 5 / 0 |

| 桌面或运行时观测 | 实时 RACP 与断线后的逐项对照 |
| --- | --- |
| 顶层 `agent_start/end`，`message_start/end`，`tool_start/end` | 分别映射到 `turn.started/completed`、`item.started/completed`。普通写入的开始参数、结束 `result.content` 和 `details.resolvedPath` 均与桌面相等。拒绝保留 `isError`。回合结束额外发布 `session.changed` |
| `status`、模型轮次 `turn_start/end`、`message_update`、`tool_update` | 各自映射为 `turn.activity`、`item.delta`、`tool.progress`。普通写入的 5 条活动、2 条消息增量、1 条工具进度在线均可见，断线补发均为 0 |
| 子智能体 lifecycle、progress、event | 一次运行捕获原生帧分别为 2、7、59。开始帧注册子智能体，终止帧刷新父 task 行，progress 更新 tracker，event 由每个子智能体的转换器筛选消息与工具行。桌面收到带父调用归属的 6 条消息开始、6 条消息结束、5 条消息更新、1 条工具开始、1 条工具结束。前两类和工具首尾共 14 条可回放，5 条增量只实时提供。逐项核对 `parentToolCallId`、`agentName` 和事件体。父 `task` 的 `delegationId/status/delegations` 及子 `read` 的 `displayContent/meta` 保留。三类原始帧本身没有逐帧 RACP 序号 |
| `tool_permission_request`、`asktool_request` | `approval.requested/resolved`、`input.requested/resolved` 带序号。请求是投影。提问的题面、选项与 `multiSelect` 保留，桌面 `allowCustom` 没有对应字段。实测 `input/respond` 的自定义文字经真实 OMP 进入下一次模型请求，最终 `tool_end.details.customInput` 也可回放 |
| 计划 | `SubmitPlan` 的普通工具首尾可回放。host-core 另发 `plans.changed(awaiting_approval, proposal)`，桌面收到 1 条 `IPC.event.plansChanged`，`plans.pending` 查到 1 项。该通知直达渲染层，未走 `agentMessage` 扇出。RACP 的 `planning_state` 载荷和 `kind=plan` 审批请求均为 0，用真实 proposal ID 发 `approval/respond(reject)` 返回 `NOT_FOUND`。回合末的 `session.changed` 只表示会话状态 |
| 冷历史 | `session/history` 和 attach 快照的历史页由 `createHostSessionPort` 读取 host-core 的 `session.get.messages`。同一批会话返回 0 条，桌面 `sessionGet → withOmpHistory → readHistory` 从 OMP 原生记录读到 5–8 条。新 epoch 或超窗后的恢复须接入桌面原生历史投影，并分别读取仍开放的请求和计划 |

下表汇总 9 例的逐事件对照。数量含子智能体，括号列出其中的子事件数。每组斜杠前后各对应一个事件类型。

| 桌面 `agentMessage` 事件 | 桌面数量 | 同步投影到 RACP | 断线后补回 |
| --- | ---: | ---: | ---: |
| `agent_start` / `agent_end` | 9 / 9 | 9 / 19 | 9 / 19 |
| `message_start` / `message_end` | 34（6）/ 35（6） | 34 / 35 | 34 / 35 |
| `tool_start` / `tool_end` | 11（1）/ 11（1） | 11 / 11 | 11 / 11 |
| `tool_permission_request` / `asktool_request` | 10 / 2 | 10 / 2 | 10 / 2 |
| `status`、`turn_start`、`turn_end` | 9、19、19 | 9、19、19 | 0、0、0 |
| `message_update` / `tool_update` | 24（5）/ 6 | 24 / 6 | 0 / 0 |

9 个 `agent_end` 各投影回合终态和会话状态，桌面先答案例另有 1 个取消终态。回答操作单独产生 4 条 `approval.resolved` 和 2 条 `input.resolved`。合计桌面 198 条 `agentMessage`，在线 RACP 客户端收到 214 条，新连接收到 137 条有序事件，逐条深比较相等。77 条实时 RACP 事件只有 `afterSequence`。对子任务另调桌面 `ompSubagentList` 得到 1 个 `completed` 条目，`ompSubagentRead` 返回 7 条消息与字节游标 `cursor`。RACP 缺少这两个读取操作。每例再用不同 `epoch` 订阅，均得到 `replayComplete=false`、`resyncReason="epoch"`。

`EventStream` 的日志驻留 Agent Host 内存，默认每流 10,000 条、24 小时。按源码，游标超前或所需片段已淘汰也会要求重新同步。默认 `maxFrameBytes` 为 1 MiB，`boundPayload` 用编码后字符串的 `length` 判断是否改发 `truncated` 与预览。真实样本覆盖同进程重连和小于门限的载荷。整机重启、长时间离线、超大载荷和慢端背压未做真实运行时压力测试。[事件映射与快照](../../app/packages/agent-host/src/agent-host.ts) · [事件日志](../../app/packages/agent-host/src/event-log.ts) · [子智能体转换](../../app/packages/omp-runtime/src/session/subagents.ts) · [计划的桌面通知](../../app/apps/desktop/electron/main/runtime/host.ts) · [原生历史投影入口](../../app/apps/desktop/electron/main/ipc/session-ipc.ts)

## 3. 第一版功能与 RACP、桌面 IPC 的对应关系

本分支实数为 **40 个 RACP 操作、241 个 IPC 调用、24 个 IPC 事件**。规划记录的 IPC 调用数为 240。桌面启动时创建 `AgentHostBridge`，通用 `RacpServer` 的既有装配位于产品入口已退役的 `apps/pi-host`。实验把服务器接到真实桌面桥。开发手机接入时，需要在桌面主进程装配经过筛选的操作和传输。下表的“对应 IPC”同时列出实际调用链，以及可供新装配复用的桌面入口。[操作与角色](../../app/packages/shared/src/racp.ts) · [RACP 处理函数](../../app/packages/racp/src/operations.ts) · [IPC 注册表](../../app/packages/shared/src/protocol.ts) · [桌面装配](../../app/apps/desktop/electron/main/bootstrap/startup.ts) · [既有服务端装配](../../app/apps/pi-host/src/app.ts)

| 规划第 5 节功能 | RACP 操作与角色 | 对应 IPC / 数据来源 | 覆盖与缺口 |
| --- | --- | --- | --- |
| 会话列表与状态 | `session/list`、`session/get`、`session/attach`、`turn/get`、`events/subscribe`（viewer） | `sessionList` 提供桌面会话摘要，`agentGetStatus → ompSessions.status` 提供运行态，`agentQueueList` 与 `event.agentQueueChanged` 提供队列。RACP list/get 都由注入的 `sessions.list` 加 `describeSession` 生成。attach 快照由 Agent Host 组装 | 可表达会话、运行状态、活跃回合和排队 ID。须在桌面接入列表并按会话核对运行态，冷接入时恢复开放请求。实测了 attach 和订阅，未对列表界面或 OMP 重启后的状态做端到端验收 |
| 实时与历史对话，含工具、子智能体 | `session/attach`、`session/history`、`events/subscribe`、`events/ack`、`events/unsubscribe`（viewer） | `event.agentMessage` 同步进入事件日志与渲染层。桌面 `sessionGet` 接 OMP 原生历史，`ompSubagentList/Read` 单独读取子记录。计划另走 `plansPending` 与 `event.plansChanged` | 实测事件与冷历史见第 2 项。需要将 RACP 的 `beforeItemId` 对接有界的 OMP 历史窗口，保留稳定条目 ID、归属和去重规则。还需会话内子记录的列表与分页、计划快照和变更投影 |
| 发送消息、追加引导 | `turn/start`、`turn/prioritize`（controller） | 文本经 `AgentHost.startTurn → RuntimePort.prompt → agentPrompt → ompSessions.prompt`，忙时由 Agent Host 排队。桌面有 `agentQueuePush/Prioritize` 和针对活跃回合的 `agentSteer(expectedTurnId) → ompSessions.steer` | 实测文本启动。优先级只作用于队列。排队项开始执行时，`deliverPromotedBlock` 可将紧随的优先项送入**刚启动的回合**。直接向手机所见的当前回合追加引导还缺带预期 turn ID 的 RACP 操作及回合已结束时的结果 |
| 停止当前回合 | `turn/stop`、`turn/interrupt`（controller） | `AgentHost.stopTurn → RuntimePort.stop → agentStop` 和 `interruptTurn → RuntimePort.abort → agentAbort`。OMP 两条链路均由桌面桥停止持有的运行时。`agentAbort` 可校验 turn ID | 已定位两条处理链和后续终态事件。`turn/cancel` 针对排队项。本轮没有实测手机停止、并发切换回合及晚到事件，需在 MR3 以活跃子进程验收 |
| 工具审批、权限上限 | `session/attach`、`events/subscribe`（viewer），`approval/respond`（approver） | `ApprovalPort.resolveTool → toolResolvePermission → ompSessions.resolvePermission`。`ompResurfaceOpenRequests` 重发 OMP 仍开放的对话框 | 两类批准/拒绝及重复回答已实测。缺桌面先答后的正确终态、冷接入恢复、真实截止时间和参数预览。有效权限上限见下文 |
| 回答提问卡 | `events/subscribe`、`session/attach`（viewer），`input/respond`（controller） | `asktool_request → input.requested`，`RuntimePort.respondInput → askToolResolve → ompSessions.resolveAsk` | 实测选项、自定义文字与终态。需补 `allowCustom` 以及从 OMP 活请求恢复快照。桌面计划用 `plansPending/plansResolve`。Agent Host 虽有 `resolveContract`，本轮原生 proposal 未进入其待审批集合。若首版只展示计划，界面仍须能恢复待决状态 |
| 请桌面切换模型或模式 | `session/configure`（controller，`remote-host` profile） | 待注入 `sessions.configure`，桌面已有 `sessionConfigure` 做能力、模式和模型组合校验，并调用 `ompSessions.configure`。`providersListModels` 可作只读可选模型清单的来源 | 操作已有 `mode/providerId/modelId/thinkingLevel`。现有会话摘要不含当前模型/提供商，也没有手机可用模型清单操作。手机需要展示当前绑定、可选项与桌面拒绝原因。仅审阅源码，未实测手机切换 |

**权限上限还未贯通到 OMP gate。** RACP 默认 `remoteMaxPermissionMode="ask"`，同时默认 `applyCeilingToPairedDevices=false`，设备令牌认证设置 `pairedDevice=true`。即使计算出更窄的权限，桌面桥将它放入 `agentPrompt.permissionMode`，OMP 分支构造 `ompSessions.prompt` 时未传递该值。OMP 会话策略从已存会话与全局默认读取。MR1 需明确设备角色与远程入口、回合的有效权限及其在排队和追加引导时的归属，并在实际工具 gate 执行。手机可请求的会话配置和计划批准中的 `targetPermissionMode` 都需受桌面上限约束。此结论来自源码，四项审批实测只证明被阻断的工具能由远程作答。[策略](../../app/packages/shared/src/racp.ts) · [设备身份](../../app/packages/racp/src/auth.ts) · [运行时端口](../../app/apps/desktop/electron/main/agent-host-bridge.ts) · [OMP 分派](../../app/apps/desktop/electron/main/ipc/agent-ipc.ts) · [会话策略](../../app/apps/desktop/electron/main/runtime/omp-session-wiring.ts)

**第一版排除项。** 设置、服务商与密钥、插件和插件面板、记忆/技能/规则管理、Finder 等系统动作、提高权限上限、项目管理均留在桌面。第 5 节需要的模型选择只返回可选绑定。RACP 另有 `project/register`、workspace、diff、terminal 等操作，手机端只开放本表所列能力。文本发送可以独立工作，带附件的 `turn/start` 返回 `CAPABILITY_UNAVAILABLE`，`attachment/create` 和 `attachment/complete` 是占位实现。子智能体的 `ompSubagentStop` 属于额外的控制能力。以上判断来自处理函数与角色表，本轮未运行这些排除项。[会话配置处理](../../app/apps/desktop/electron/main/ipc/session-ipc.ts) · [模型查询](../../app/apps/desktop/electron/main/ipc/provider-ipc.ts) · [RACP 操作处理](../../app/packages/racp/src/operations.ts)

## 4. 五类渲染组件的复用边界

渲染层有 82 个 `.ts/.tsx` 文件直接导入 `lib/api` 或引用 `window.piDesktop`。这是全应用计数。下表沿手机需要的五条入口检查直接和间接依赖。工作量是单名熟悉代码的开发者，在相应 RACP 数据契约已经就绪时提取与接线的粗估。共用的数据适配、协议实现、真机交互和无障碍验收另计，行间有重叠。

| 组件 | 依赖与桌面专有行为 | 可复用部分与预计工作量 |
| --- | --- | --- |
| 对话记录 `ChatTranscript` | `components/ChatTranscript` 转出 `features/chat/transcript/ChatTranscript`。复制完整对话直接调 `api.getSession`。Zustand 提供会话状态、计划、消息、压缩和设置。`AssistantTurn/MessageRow` 读取重试、分叉、编辑等动作。`TranscriptMenu` 和 Markdown 用 DOM、剪贴板、桌面上下文菜单与工作区路径 | **高，3–5 人日。** 复用消息分组、`lib/assistant-turns`、实时/历史合并及展示行。历史页、状态和动作改由会话级数据源传入。滚动、复制和选中需用移动 WebView 验证。[记录入口](../../app/apps/desktop/src/features/chat/transcript/ChatTranscript.tsx) · [消息分组](../../app/apps/desktop/src/lib/assistant-turns.ts) |
| 工具卡与子智能体 `ToolRow/ToolDetails` | Zustand 提供 workspace、工作面板和展开动作。`use-preview-target` 经 API 解析文件、打开或在系统中显示，Markdown 还可调用 `browserOpenExternal`。插件 UI 和子代理详情依赖面板，`use-omp-subagent-read` 调用 `api.listOmpSubagents/readOmpSubagent` | **高，2–4 人日。** 可复用 `tool-presentation`、工具摘要/结果块和子任务层级计算。注入详情与分页回调，按可用能力显示路径、只读结果和未知工具通用视图。[工具行](../../app/apps/desktop/src/features/chat/transcript/ToolRow.tsx) · [详情](../../app/apps/desktop/src/components/ToolDetails.tsx) · [文件动作](../../app/apps/desktop/src/hooks/use-preview-target.ts) · [子记录读取](../../app/apps/desktop/src/hooks/use-omp-subagent-read.ts) |
| 审批卡 `PermissionCard` | 无直接 preload 调用。通过 Zustand 的 `resolvePermission/showToast/sessions` 作答和解析项目路径，参数展示又依赖 `ToolDetailBlocks`。硬编码三种按钮，按本机接收时间倒数 120 秒并自动拒绝，用 DOM 恢复桌面输入框焦点 | **中，1–2 人日。** 卡面和风险文案可复用，按钮、截止时间、参数及结算状态由远程请求驱动。独立的 `PlanApprovalBar` 还依赖 `resolvePlan`、插件视图、面板和本地偏好。可操作的计划卡取决于第 2 项的数据缺口。[工具审批卡](../../app/apps/desktop/src/components/PermissionCard.tsx) · [计划卡](../../app/apps/desktop/src/components/PlanApprovalBar.tsx) |
| 提问卡 `AskToolCard` | 选项、多选、自填、跳过与题号为本地 React 状态。卡面只依赖 Zustand 的 `resolveAsk/showToast`，`interaction-slice` 再调用 `api.resolveAskTool` | **低，0.5–1 人日。** 可复用题目、选项及草稿组件，注入 `input/respond` 与错误回调，按原请求 ID 恢复草稿，依协议的 `allowCustom` 显示自填入口。[提问卡](../../app/apps/desktop/src/components/AskToolCard.tsx) · [回答动作](../../app/apps/desktop/src/stores/slices/interaction-slice.ts) |
| 输入框 `Composer` | Zustand 提供发送、追加引导、中断、队列、草稿、模式、模型、设置和待答卡。`ComposerInput` 是 props 驱动的 `contentEditable`，含 DOM、输入法、粘贴与键盘行为。`ComposerToolbar` 直接读 `window.piDesktop?.platform`。附件、草稿、图片预览、提示改写和补全 hooks 调用 `pickFiles/importFiles/pasteFiles/getDroppedFilePath/recordClipboardPaste`、`fsRead/fsReadImageDataUrl`、`enhancePrompt`、`composerCommands` | **中高，2–4 人日。** 复用编辑区和文本提交逻辑，给手机提供当前会话的发送、引导、停止及模型/模式动作。附件、桌面快捷键和原生文件选择不属于第 5 节。重点验证移动输入法、回车与软键盘的组合。[输入容器](../../app/apps/desktop/src/components/Composer.tsx) · [编辑区](../../app/apps/desktop/src/features/chat/composer/ComposerInput.tsx) · [工具栏](../../app/apps/desktop/src/features/chat/composer/ComposerToolbar.tsx) · [附件 hook](../../app/apps/desktop/src/features/chat/composer/hooks/useComposerAttachments.ts) |

`lib/api` 经 `window.piDesktop` 调 Electron preload，后者使用 `contextBridge`、`ipcRenderer` 和 `webUtils.getPathForFile`。建议复用接收数据与回调的 React 组件，以每台桌面、每个会话为键管理远程状态。将文件系统、插件面板、系统打开动作留在现有桌面适配中。本轮核对源码引用，没有构建 Capacitor App 或测量移动设备性能。[桌面 API](../../app/apps/desktop/src/lib/api.ts) · [预加载桥](../../app/apps/desktop/electron/preload/index.ts)

## 5. Paseo 中继的协议、运营与许可证

**采用 Paseo v2 的外层协议时，原版 Elixir 服务可转发包裹 RACP 的密文。要交付设计中的官方中继，还需按安装身份做准入与配额。** 只读审阅本机 `/tmp/paseo-ref-r30/relay` 的 `getpaseo/paseo-relay@5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2`（Mix 0.1.0），以及 `/tmp/paseo-ref-r30/paseo` 的 `getpaseo/paseo@1c479d7b3d651004279abf653c37453a9792f3c3`（`@getpaseo/relay` 0.16.2）。两棵参考树均为干净检出。下列兼容性结论来自固定提交的源码与协议说明，尚未进行两端互通或部署测试。

| 边界 | 固定版本的行为及对本设计的影响 |
| --- | --- |
| 路由与控制连接 | v2 桌面主动连接 `/ws?v=2&role=server&serverId=…`，省略或留空 `connectionId` 建立控制连接，取得 `sync{connectionIds}`、`connected`、`disconnected`。每台手机用相同 `serverId` 和本次连接的 `connectionId` 以 `role=client` 连入，缺省 ID 由中继生成。桌面再以 `role=server` 和该 `connectionId` 打开数据连接。控制连接可用旧式 JSON ping/pong 保活，数据连接双向转发 text/binary。Elixir 将两种路由键限制在 256 字节。默认 v1 同一角色的新连接会替换旧连接，首版协议需明确选 v2。[连接解析](https://github.com/getpaseo/paseo-relay/blob/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2/lib/paseo_relay/connection.ex) · [路由归属](https://github.com/getpaseo/paseo-relay/blob/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2/lib/paseo_relay/ownership.ex) |
| 分路与断线 | 同 `serverId` 下，每个 `connectionId` 各有一条桌面数据连接。复用同一 ID 的多个客户端可收到该路由的同一输出。每次连接应分配新 ID，路由标识只用于投递。中继不保存 RACP 会话历史。掉线后，两端重建受保护通道并用桌面签发的设备凭证重新认证，再出示第 2 项的 RACP 游标。[WebSocket 处理](https://github.com/getpaseo/paseo-relay/blob/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2/lib/paseo_relay/socket.ex) · [路由与连接生命周期](https://github.com/getpaseo/paseo-relay/blob/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2/lib/paseo_relay/ownership.ex) |
| 握手、加密与大小 | Elixir 对客户端 text/binary 中可识别的 `hello/e2ee_hello` 检查外层公开 `key`，要求是规范、有填充的 Base64 和有效的 32 字节 X25519 公钥，格式错误以 `1008` 关闭。其余应用数据透明转发。数据帧及重组消息的载荷上限为 32 MiB 减 14 字节，v2 控制输入上限 64 KiB。TS 包安全入口 `@getpaseo/relay/e2ee` 提供 `openClientSecureChannel/openDaemonSecureChannel`。根入口的 `createClientChannel/createDaemonChannel` 使用旧加密方案。两端需要明确要求 `minimumMode="protected"`。参考构造为 `Noise_NK_25519_ChaChaPoly_SHA256`，prologue 为 `paseo-relay-e2ee/1`，握手消息承载于 hello/ready。记录用计数器，单块最多 65,513 字节数据，按协商用 Base64 文本或二进制发送。应用还须限制完整 RACP 消息和队列大小。[握手校验](https://github.com/getpaseo/paseo-relay/blob/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2/lib/paseo_relay/handshake_validation.ex) · [协议限制](https://github.com/getpaseo/paseo-relay/blob/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2/lib/paseo_relay/protocol.ex) · [端点协议与向量](https://github.com/getpaseo/paseo/blob/1c479d7b3d651004279abf653c37453a9792f3c3/docs/relay-endpoint-security.md) · [包入口](https://github.com/getpaseo/paseo/blob/1c479d7b3d651004279abf653c37453a9792f3c3/packages/relay/package.json) |
| 资源保护与官方配额 | Elixir 默认单节点 `100 × 200 = 20,000` 活跃 WebSocket，512 MiB 加权入站预算，每 1 字节载荷默认占用 4 字节预算，控制通知每目标 1 MiB 队列。等待数据连接 15 秒、交付超时 30 秒、TCP 发送超时 35 秒。过载可用 `1013` 结束连接。这些限制以节点、连接和待传数据为单位。两份实现均未提供可认证的匿名安装主体、按该主体核算的并发/流量/时间窗配额或区域配额策略。[容量实现](https://github.com/getpaseo/paseo-relay/blob/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2/lib/paseo_relay/capacity.ex) · [默认参数与过载行为](https://github.com/getpaseo/paseo-relay/blob/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2/README.md) |
| 自建和多节点运营 | Elixir/OTP、Cowboy 提供通用容器，发布时按镜像 digest 固定。缺省在 `127.0.0.1:4000` 提供明文 HTTP/WS，对外 WSS 需 TLS 边缘。`/health`、`/ready`、`/metrics` 支持存活、排空与容量监控。多节点需配置 BEAM 节点身份和 cookie、DNS 或静态发现，并让入口按 HTTP 409 / `x-reroute-target` 将升级请求转给拥有该 `serverId` 的节点。数据留在同一节点。网络分区可能临时有两个 owner，收敛后失去归属的一侧以 `1012` 关闭，需要重连。地区选择和路由归属需要分别运维。[部署契约](https://github.com/getpaseo/paseo-relay/blob/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2/README.md) · [监听实现](https://github.com/getpaseo/paseo-relay/blob/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2/lib/paseo_relay/listener.ex) |
| Cloudflare 实现 | `packages/relay/src/cloudflare-adapter.ts` 用每 `serverId` 一个 Durable Object、可休眠 WS 和按连接的短暂缓冲。等待桌面数据连接时最多保留 200 帧，超出会丢弃最旧帧。仓库的 `wrangler.toml` 配置了原项目的 `PASEO_RELAY_UPSTREAM` 代理转发，选择自建时须取消它或指定自己的上游。这一部署入口依赖 Workers/Durable Objects。端点库及其测试向量可单独使用。[Cloudflare 适配器](https://github.com/getpaseo/paseo/blob/1c479d7b3d651004279abf653c37453a9792f3c3/packages/relay/src/cloudflare-adapter.ts) · [Wrangler 配置](https://github.com/getpaseo/paseo/blob/1c479d7b3d651004279abf653c37453a9792f3c3/packages/relay/wrangler.toml) |

**选型建议。** 以固定 Elixir 版本建立小型分支，保留 v2 控制与数据转发，在官方与自建共用镜像中加入匿名安装凭证、连接准入和实际传输字节的计量。若选兼容实现，需要用同一组握手、帧大小、断线与配额测试覆盖两种部署。按周期限制流量还需要在数据转发路径统计字节，握手计数只能约束连接。两端的配对码、RACP 设备令牌和会话授权都在已验证的 Noise 通道内处理。现有回环 RACP 把 bearer 放在 WS upgrade，MR1 需定义加密通道内的认证步骤，才能复用 `DeviceTokenAuthenticator` 与 `RacpServer.accept`。匿名配额凭证只管理中继用量。[现有回环绑定](../../app/packages/racp/src/ws-binding.ts) · [设备凭证](../../app/packages/racp/src/auth.ts)

**再分发义务。** 两份代码均使用 Apache-2.0。Elixir 版权标注为 `Copyright 2026 Paseo contributors`，TS 包及其仓库标注为 `Copyright (c) 2025-present Mohamed Boudra`。发布镜像或打包端点库时须附许可证，修改过的文件须显著注明改动，分发衍生源码须保留适用的版权、专利、商标及归属声明。若输入发行物含 `NOTICE`，须再现适用的归属通知。本轮 `git ls-files` 在 Elixir 树、TS 仓库根及 `packages/relay` 内未发现独立 `NOTICE`。第三方依赖与测试向量仍按各自声明核对，最终发行物尚未生成。[Elixir 许可证](https://github.com/getpaseo/paseo-relay/blob/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2/LICENSE) · [TS 包许可证](https://github.com/getpaseo/paseo/blob/1c479d7b3d651004279abf653c37453a9792f3c3/packages/relay/LICENSE) · [Apache-2.0 第 4 条](https://www.apache.org/licenses/LICENSE-2.0)

没有安装、构建或运行两份参考树中的脚本，也没有部署或连通中继。上文的容量是配置参数。实际吞吐、延迟、内存、区域成本、跨区行为、端点密码实现的独立审计和最终依赖清单仍待相应阶段验证。

## 命令与退出状态

从本工作树根目录运行。Node 命令先加载 `$HOME/.nvm/nvm.sh` 并执行 `nvm use 24`。pnpm 使用 `$HOME/Library/pnpm/.tools/pnpm/10.34.5/bin`。准备方式见[环境说明](../07-environment-and-upstream.md)、[R21 环境记录](Sidebar-menu-viewport-20261105.md)与 [R27 环境记录](Upstream-PI-Desktop-port-20261116.md)。

| 检查 | 实际命令 | 退出码和关键输出 |
| --- | --- | --- |
| 依赖与制品 | `cmp app/pnpm-lock.yaml ../update-dismiss/app/pnpm-lock.yaml`。`cd app && pnpm --filter '@pi-desktop/desktop^...' --fail-if-no-match build` | 均为 0。复用相同锁文件的依赖缓存，从当前源码构建 9 个包 |
| 既有真实 OMP E2E | `cd app && OMP_E2E_PACKAGED_RESOURCES='/Applications/OMP Desktop.app/Contents/Resources' PI_DESKTOP_HOST_BIN='/Applications/OMP Desktop.app/Contents/Resources/bin/pi-desktop-host-core' node --test --test-name-pattern='valid, schema-rejected, mixed-batch' apps/desktop/test/omp-plan-submit-e2e.test.mjs` | 首次 1，沙箱禁止本地 `listen`（`EPERM 127.0.0.1`）。授权回环后同命令退出 0，匹配的 1 个用例通过，0 跳过 |
| 临时探针 | `node --check app/.cache/mr0/probe.mjs`。`node app/.cache/mr0/probe.mjs` | 均为 0。九场景运行两轮，增强后的末轮含冷 broker、不同 epoch、计划拒绝和子历史读取。末轮输出见第 1、2 项。早期调试曾退出 1，分别修正 MemoryLink 加载编译入口、HostProcess 的 stderr 回调和描述符所在字段后重跑。探针 SHA-256 为 `60accb50e6b76a204bf0f6aab0b609b7adadc2e10b351bc12d227f1ae455bf36` |
| 事件日志与审批单元测试 | `cd app && pnpm --filter @pi-desktop/agent-host exec vitest run src/event-log.test.ts src/approvals.test.ts` | 0，Vitest 4.1.12，2 个文件、14 个测试通过 |
| RACP / IPC / 组件 | `cd app && node --input-type=module -e 'import {RACP_OPERATIONS,IPC} from "./packages/shared/dist/index.js"; console.log([RACP_OPERATIONS,IPC.invoke,IPC.event].map(o=>Object.keys(o).length))'`。用 `rg` 核对 operations、Agent Host、主进程 handlers、渲染入口及 hooks | 0，三项计数为 `40 / 241 / 24`。按直接 API 导入和 `window.piDesktop` 检索 `apps/desktop/src` 的 TypeScript/TSX 得 82 个文件。第 3、4 项列有每条路径的源码 |
| Paseo 只读审阅 | 对两目录分别执行 `git --no-optional-locks -C <目录> rev-parse HEAD`、`status --short`、`ls-files`，以 `rg`、`sed`、`cat` 读取第 5 项的协议、配置和许可证 | 均为 0，两次 `status --short` 无输出。固定提交、版本、行为和署名见第 5 项 |
| 核对观测与引用 | Python 标准库复算 `observations.ndjson`，逐场景断言游标、回放量、历史量、待审批数和真实文件效果记录。对变更文段的工作区链接检查文件存在，对固定 Paseo 链接执行 `git cat-file -e <commit>:<path>` | 0，9 例合计 `198/214/137`。检查到 51 个文档内本地引用（按文档和链接去重）、14 个固定提交的上游文件，均可定位 |
| 文档与工作树 | `cd app && pnpm docs:check`。工作树根执行 `git diff --check`、`git status --short --branch`、`git submodule status`，另检查新证据文件行末空白 | 均为 0。81 对中英文规格和 527 个文档页面通过检查，另有 5 条既有 ADR 格式提示。Git 变更为本证据及 3 处文档更新，两个参考子模块仍为原 gitlink |

## 复审与交接

R30/MR0 五项已完成，当前分支等待用户复审。复审需确认规划第 5 节的首版范围，以及官方中继采用小型分支还是兼容实现。匿名配额的核算主体由 MR1 规范定义。区域预算、具体额度和分发账号可在相应的实施或上线阶段定值。

下一阶段为 **R30/MR1 协议与安全规范**，用户确认后使用新的专用分支与 worktree。MR1 应给出中继帧、Noise 身份绑定、配对/吊销、断线恢复与历史分页的契约，定义双端答复的唯一终态与 OMP 回合权限上限，修订远程控制安全规范、ADR 0205 和威胁模型。本轮产生的仓库交付物为这份证据、ADR 0334 的证据小节、任务看板 R30 行和交接 R30 条目。

## 规划模型复审（2026-11-21）

由规划模型复审，没有重跑真实运行时。

- 复算 `app/.cache/mr0/observations.ndjson`：9 例回放合计 137 条、RACP 实时 214 条、桌面 198 条；5 个审批点的 host-core 待审批数均为 0、热 broker 均为 1、冷 broker R20 重发前 0 后 1，与第 1、2 项一致。
- 用 `Object.keys` 读取 `packages/shared/dist` 复核 `40 / 241 / 24`。规划阶段按源码行统计得 240 个调用，少数一个；已更正规划第 2 节、规划证据和 ADR 0334 背景中的数字。
- 核对源码：`RACP_DEFAULT_POLICY` 中 `applyCeilingToPairedDevices: false`（`packages/shared/src/racp.ts:468`），设备令牌认证设 `pairedDevice: true`（`packages/racp/src/auth.ts:164`），`agent-ipc.ts:467` 起的 OMP `ompSessions.prompt` 调用不传 `permissionMode`。第 3 项“权限上限未贯通到 OMP gate”成立。
- ADR 0334 证据小节原有一个从 `app/docs/adr` 指向工作区根 `docs/` 的相对链接，超出 VitePress 站点范围，构建时可能被判为死链；已改为纯文本路径。
- 执行中从 `.worktrees/update-dismiss` 只读克隆依赖；该 worktree 的 `git status --short` 无输出，提交仍为 `ef93f842`。
- 复审后重跑：`node app/docs/scripts/check-docs.mjs` 退出 0（527 页），`check-locales.mjs` 退出 0（81 对），`git diff --check` 退出 0，本证据中的工作区相对链接全部存在。

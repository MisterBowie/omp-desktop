# R30/MR3b 手机数据与断线恢复

候选基线为 MR3a `4ee822cc` 和任务书 `565f2d68`，在 `codex/mobile-remote-mr3b` 专用工作树验证。产品对照为 `main@ef93f842`。

## 实现前核对的差异

- 安装包的 `plans.resolve` 已在同一事务中校验版本、决策并创建唯一执行行。提案表与该二进制返回的执行描述没有设备来源字段。桌面在提交和决策各自进入 host-core 事务前保存受信策略。提交记录按会话、持久回合和工具调用定位，执行记录按会话和提案定位。执行恢复和 gate 准入重新核验设备。决定、时限与执行行继续由 host-core 持有。
- 固定 OMP 的逐回合 gate 只在 prompt fence 确认不可变策略。没有可确认的运行中收窄接口。本机 v1 gate 还可能持有会话工具授权。因此手机只能向已确认且足够严格的中继 gate 送达引导，其他活动回合在注入前按第 7 节返回 `FORBIDDEN`。
- 原生父记录的消息持久 ID 来自 entry，唯一的工具调用使用 toolCallId。原生历史缺少逐条宿主 turnId。子记录一次读取返回整段的字节边界，没有每条消息的字节终点。手机游标在桌面保存原生起点、已返回行数及行前缀摘要，完整消费后才推进到 nextByte。
- 原生锚点送进 host-core 的 Pi 历史会导致 OMP 翻页失败。OMP 的 host 查询仅读会话元数据，锚点由活动分支上的原生读取处理。实时消息的临时 ID 与原生 entry ID 不同，限长终态携带可重算的会话内定位符。只有时间、角色、模型和内容前缀的摘要在原生分支上唯一时才返回对应的持久 ID。
- 授权范围可以在手机断线期间收紧后复原。设备记录持久化范围版本，移动事件视图在授权变化时换 epoch。冷 broker 使用仍在运行的 OMP 实例恢复活动工具、回合和 gate 模式。计划、会话、队列和原生页有各自的读取时点，组装后需复读并核对。
- MR3a 在基础 EventHub 分配序号之后过滤。MR3b 复用 EventHub 的保留、回放和背压规则，为授权视图单独生成 epoch 和序号。

## 第 13 节交付

| 编号 | 生产入口和数据责任 | 可观察结果 |
| --- | --- | --- |
| 1 原生历史 | `ipc/session-ipc.ts`、`mobile-relay/transcripts.ts`、`omp-runtime/src/session/history.ts` 读取当前 OMP 分支。`session/attach` 记录该连接快照的最老条目 ID。 | 默认翻到快照的前一页，显式 `beforeItemId` 不包含自身，页内正序，最多 200 条。`itemId` 独占单条读取。8 KiB 客户端得到标记摘要，普通客户端用同一定位符读得完整正文和相同的持久条目 ID。无效或歧义定位返回 `CURSOR_EXPIRED`。 |
| 2 子智能体 | `subagent/list` 和 `subagent/read` 从 OMP runner 枚举和读取。桌面把不透明游标绑定到父会话、child、原生文件身份和字节位置。 | 实测真实子任务的 `read` 结果、父工具 ID、agent 名和行序。替换文件或缩短文件均返回 `reset:true`。跨会话请求被拒绝，客户端附加路径被拒绝，结果中的 `approval/respond` 文本没有触发审批。 |
| 3 计划 | `mobile-relay/plans.ts` 和 `runtime/plans.ts` 连接 `plans.pending/resolve`、执行队列与实际 gate。策略文件归主进程，决定和唯一执行行归 host-core。 | 审批与原始提交来自两个不同设备。Markdown 按完整字符分页，客户端重算整体 SHA-256。旧版本和越界模式都保留待决版本。重复批准仍指向同一个执行 ID。获批执行中的写入触发 ask，拒绝后文件不存在。过期时两端收到终态，持久行没有执行 ID。 |
| 4 追加引导 | `turn/steer` 在 Agent Host 解开队列回合别名，再由 `agent-ipc → ompSessions.steer → runner` 在送达处核对当前回合和已确认策略。 | 同一幂等键的并发重送返回同一回合。每个后续模型请求上下文里只有一条引导。旧回合返回 `CONFLICT`。较宽的本机回合在注入前返回 `FORBIDDEN`。同一策略也约束送回模型的自定义提问答案。 |
| 5 模型 | `mobile-relay/models.ts` 从桌面模型目录投影显示字段，`session/configure` 使用本机会话配置入口按会话串行校验版本和可选项。 | viewer 可读，controller 可改。两个夹具绑定可以切换，模型请求进入所选绑定。秘密标记、base URL 与原始配置没有出现在响应。旧版本、无法使用的模型、直接写权限和忙碌变更分别被拒绝。桌面本机改模式会通知手机刷新。 |
| 6 恢复 | `racp/src/mobile-events.ts` 先筛选 OMP 会话、角色与事件，再分配序号。`mobile-operations.ts` 在移动游标处核对原生页、Agent Host 状态与队列、开放请求和 host-core 待决版本。`mobile-recovery.ts` 在客户端安装快照、顺序应用、保存游标、确认。 | 子调用期间掉线后，回放与持续在线观察者逐事件相等。隐藏会话和目标事件没有占用可见序号。淘汰、重建 Agent Host、设备断线期间收紧后复原授权都会要求重同步。冷 broker 看见同一个运行回合、ask gate、开放提问和活动工具。快照读取期间桌面解答提问会触发重试，返回快照与随后订阅都不含已关闭卡。实时增量没有进入回放。 |
| 7 MR3a 遗留 | `ipc/register.ts` 的两个渲染进程注册入口调用 `ipc/renderer-arguments.ts`，主进程内部调用保留受信来源。新方法在 `racp/src/mobile-profile.ts` 和方法参数 schema 中逐项准入。 | 普通提示、引导、提问答复和计划答复均有渲染进程归属回归。计划按钮需要 approver，数据读取需要可见会话，模型变更和引导需要 controller。`connection/pair` 继续由 MR3c 实现。 |

共享协议增加了有类型的待决计划、截断和临时行替换字段。原生条目的 `turnId` 为可选，冷记录没有可靠的宿主回合编号。共享 schema fixture 按实际导出重新生成。[协议定义](../../app/packages/shared/src/racp.ts) · [原生定位器](../../app/packages/shared/src/history-locator.ts) · [中英文规范](../../app/docs/spec/03-runtime/23-mobile-remote-relay.md)

MR0 曾测得 OMP 历史有行而手机历史为空，子调用和计划通知也各有自己的所有者。本轮在同一组真实入口比对原生行、子记录与计划事务。MR3a 复审要求的 IPC 归属隔离，以及白名单、唯一终态、权限上限、回合控制和断线恢复的延期子项，已在双语 E2E 清单标为已验收。[MR0 实测](Mobile-remote-MR0-20261121.md) · [MR3a 延期子项](Mobile-remote-MR3a-20261123.md) · [英文验收清单](../../app/docs/spec/06-delivery/04-e2e-test-plan.md#r30-mobile-remote-control) · [中文验收清单](../../app/docs/zh-CN/spec/06-delivery/04-e2e-test-plan.md)

## 环境和真实链路

Darwin 22.5.0 arm64，NVM Node v24.14.0，pnpm 10.34.5，Bun 1.4.2。`nvm use 24` 只作用于执行 shell。两次离线冻结安装因本机 store 缺包退出 1。确认 lockfile 与 MR3a 相同后，通过 APFS 将已安装依赖复制进本工作树，修正副本中的工作区路径，并从本工作树重新构建十个前置包。依赖清单没有增加依赖，锁文件没有差异。

OMP 18.3.0 和 host-core 均来自 `/Applications/OMP Desktop.app/Contents/Resources`。夹具核验 OMP fork `edec3898d44071206ec201beebea432a2786bd8c` 和制品 SHA-256。OMP 为 `98a005a6ad86001aaad0f970c281eb0f764984a615d6805831930fc536d69469`，host-core 为 `9b16d74e6f4def7bc8ee656ee544b3337e9e623af4a34f2c9d504c5e84c85d0b`。以本轮源文件编译的 gate 为 `fa503b7bc3c0511d5f6fb6673bde90fc0a8b8b0b0ab9982a0206cb673f9ade2a`。

CLI 使用测试签发的设备凭证，经回环 TLS、Docker 中继和全新 Noise 握手连接桌面。模型响应由本机 FakeProvider 提供，测试目录、SQLite、假凭证和运行时项目均隔离。模型目录用两个夹具绑定，配置写入、OMP 选模、原生记录和工具执行均走实际入口。验证中的 Host 重启是重建 Agent Host 和 relay broker，保留正在执行和等待的 OMP 进程。真实工具审批的 120 秒期限按墙钟经过。计划到期测试仅将专用测试库中该待决行的期限调到约 500 毫秒后，随后由正常 host-core 读取和事务结算。未使用付费模型、生产中继或用户会话。[夹具](../../app/apps/desktop/test/mobile-relay/fixture.mjs) · [计划与模型场景](../../app/apps/desktop/test/mobile-relay/data.test.mjs) · [恢复场景](../../app/apps/desktop/test/mobile-relay/resync.test.mjs)

## 实际命令与结果

以下命令从 `app/` 运行，Git 检查从工作树根运行。本机临时记录目录为 `/private/tmp/omp-mr3b-validation-20261124`。`R` 代表上述安装包 Resources 目录，`D` 代表本轮临时目录。包测试和桌面运行时回归设置 `OMP_SIDECAR_TEST_RESOURCES="$R"`、`OMP_E2E_PACKAGED_RESOURCES="$R"`、`PI_DESKTOP_HOST_BIN="$R/bin/pi-desktop-host-core"`、`OMP_E2E_GATE="$D/omp-desktop-gate.js"`。

```sh
bun build packages/omp-runtime/extensions/omp-desktop-gate.ts --target=bun --outfile "$D/omp-desktop-gate.js"
NODE_EXTRA_CA_CERTS="$D/loopback.pem" OMP_E2E_TLS_KEY="$D/loopback.key" OMP_E2E_RELAY_PORT=57326 OMP_E2E_GATE="$D/omp-desktop-gate.js" \
  node --test --test-reporter=tap --test-concurrency=1 apps/desktop/test/mobile-relay/{data,resync,scenarios}.test.mjs
pnpm -r --workspace-concurrency=1 --no-bail --filter @pi-desktop/shared --filter @pi-desktop/mobile-relay --filter @pi-desktop/agent-host --filter @pi-desktop/omp-runtime --filter @pi-desktop/racp --filter @pi-desktop/host-runtime test --maxWorkers=2
node --test --test-concurrency=2 apps/desktop/test/{agent-host-bridge-per-turn-ceiling,asktool-card-custom-answer,bootstrap-settings-resilience,composer-permission-mode,omp-host-tool-adapter,omp-host-tool-bridge,omp-only-remote-hosts,omp-session-bridge,omp-session-configure-ipc,omp-session-configure,omp-session-failclosed,omp-session-host-mutation-gates,omp-session-ipc-result,omp-session-ownership,omp-start-handler-semantics,omp-terminal-delivery,permission-inline,omp-session-concurrent-approval-e2e,racp-remote-host-client,mobile-relay-boundary}.test.mjs
node --test --test-name-pattern='valid, schema-rejected, mixed-batch' apps/desktop/test/omp-plan-submit-e2e.test.mjs
```

桌面回归沿用 MR3a 的 20 个文件，上面的文件集使用 zsh 的花括号展开。

| 验证 | 退出码与观测 |
| --- | --- |
| gate 构建、`pnpm --filter '@pi-desktop/desktop^...' --fail-if-no-match build` | 各 0。gate 和工作区包从候选源码生成。 |
| Docker 中继 + 真实 OMP 的手机 E2E | 0，**11/11**，跳过 0，289.48 秒。含 MR3a 的 7 项、版本计划、模型与引导、断线与快照、截断终态回读。见 `mobile-final.log`。 |
| 六包测试 | 0。shared 1012、mobile-relay 21、agent-host 49、omp-runtime 610、racp 21、host-runtime 36，共 **1749/1749**。MR3a 同口径为 1746。shared 的默认 Vitest 发现规则同时收集源码与构建目录，沿用基线计数。见 `packages-final.log`。 |
| 桌面 20 文件回归 | 0，**208/208**，跳过 0。MR3a 的同组基线为 206。新增原生页边界与 IPC 来源测试，并验证本机配置成功后发布会话变更。见 `desktop-reviewed.log`。 |
| 原生计划既有 E2E | 0，**1/1**，跳过 0。覆盖正常、schema 拒绝、混合批次、重复提交与版本。见 `native-plan.log`。 |
| `pnpm typecheck`、`pnpm lint`、`pnpm docs:check`、`node scripts/check-architecture.mjs` | 各 0。完整工作区构建与类型检查通过。双语规范 82 对，文档 529 页，旧 ADR 结构提示保留。见 `typecheck-final.log`、`lint-final.log`、`docs-final.log`、`arch-final.log`。 |
| 工作树和新增文件 | 根目录 `git diff --check` 退出 0。架构脚本在此嵌套工作树报告新 TS 文件 0 个，另用 `git ls-files --others --exclude-standard` 逐一计数，9 个新增 TS 文件中最长 195 行，均低于 800 行。检查新增文件尾随空格、末尾空行及本记录的相对链接。 |
| 两个依赖上游源码的旧 E2E | 候选与隔离的 `main@ef93f842` 均退出 1。`node --test apps/desktop/test/{omp-ask-custom-answer-e2e,omp-execution-policy-e2e}.test.mjs` 都在 `preparePatchedTree` 检查空 `upstream/oh-my-pi` 时失败，未进入断言。对照目录来自既有 `git archive` 导出，逐字节核对两份测试和 `scripts/omp-patch.mjs` 与 main 一致。见 `legacy.log`、`baseline-legacy.log`。 |

初跑曾暴露原生锚点误入 Pi 读取、重复输入响应标志、共享 schema fixture 和 IPC 夹具接线问题，均已修复并重跑。全套运行与桌面编译并发时也遇到过测试超时。最终手机套件串行，六包逐包、每包 2 个 worker。大消息夹具使用含多字节字符的独立摘要行，使运行时实际产生完整的长消息，再与两种手机帧预算下的原生结果比对。

Docker Desktop 使用 `DOCKER_CONTEXT=desktop-linux`。镜像 `omp-relay:mr2-dev` 为 `sha256:760331fe68edca27b5272287733cfed897ca73a2dd352792da561d139bbaba9b`，`docker inspect` 实测端口为 `127.0.0.1:57326 → 4000/tcp`。`DOCKER_CONTEXT=desktop-linux docker rm -fv omp-mr3b-20261124-validation` 退出 0。随后分别运行 `DOCKER_CONTEXT=desktop-linux docker container inspect` 和 `DOCKER_CONTEXT=desktop-linux docker volume inspect`，两者均退出 1 并分别返回 `No such container` 和 `No such volume`。核对的匿名卷为 `dbb28dd77a487ba1d346df5ecec17b891954e6d09b8f1b89d61e65be682f95d3`。

## 交接

MR3b 交付为 `codex/mobile-remote-mr3b` 上的工作树差异，等待复审。未产生提交、推送或部署。两个上游 gitlink 仍为本轮开始时的固定提交，产品核心补丁清单没有变动。只用 CLI 验证手机协议，系统钥匙串交互、二维码配对、设备列表与吊销和桌面设置由 MR3c 接续，移动端真机由 MR4 验收。下一任务是 **R30/MR3c**，前置条件为 MR3b 复审通过并确定基线，然后建立该阶段专用分支与工作树。本轮无需用户另行决定产品策略。

## 规划模型复审（2026-11-24）

由规划模型复审，未重跑 E2E。

- **范围**：41 个已跟踪文件修改，新增模块均在 200 行以内。`upstream/` 子模块、`patches/oh-my-pi/`、`pnpm-lock.yaml` 与 `electron/main/index.ts` 未改；新模块不引用 `electron/main/remote/` 或 `apps/pi-host`；没有新增依赖。
- **MR3a 遗留一（渲染进程伪造设备来源）**：`ipc/register.ts` 对 `handle` 与 `on` 两类渲染进程 IPC 统一经 `rendererArguments` 剥除 `relayOrigin`，只有主进程内部调用能携带。
- **MR3a 遗留二（计划）**：gate 对中继回合解除 `SubmitPlan` 禁止，继续拦截 `SubmitGoal`，并新增拦截 `EnterGoalMode`。`mobile-relay/plans.ts` 把每台设备的上限与身份随提案持久保存，执行时取最严并复核设备；`allowedPermissionModes` 已按上限过滤，越界选择返回 `FORBIDDEN`，提案保持待决。
- **白名单**：`mobile-profile.ts` 新增 `session/history`、`turn/steer`、`session/models`、`session/configure`、`plan/pending`、`subagent/list`、`subagent/read`；`connection/pair` 仍未开放（MR3c）。
- **模型视图**：`mobile-relay/models.ts` 只投影 `providerId`、`providerLabel`、`modelId`、`label`、`thinkingLevels`，不含密钥、地址或原始配置。
- **事件视图**：`racp/src/mobile-events.ts` 为每台设备单独建事件中心，先按授权过滤再分配顺序号；授权变化时作废旧视图并返回 `CURSOR_EXPIRED`，打开视图期间授权变化返回可重试的 `CONFLICT`。
- **复审记录（不阻断）**：
  1. `data.test.mjs` 为模拟计划到期，直接改写测试临时目录中 host-core 的 `pi.sqlite`。数据只在临时目录，没有安全问题，但绕过了 host-core 对 SQLite 的独占。建议后续改用 host-core 的测试接口或可注入时钟。
  2. 固定版本的 OMP 无法在回合运行中收窄已生效的工具权限，因此手机向比上限更宽的回合追加引导时，在送达前返回 `FORBIDDEN`（规范第 7 节允许）。手机只能引导自己发起的回合或本来就不比上限宽的回合；OMP 提供中途收窄能力后可放开。
  3. 两项依赖 OMP 源码的旧 E2E 在候选和 `main@ef93f842` 导出副本上都因子模块为空退出，属于环境问题。
- **复审后重跑**：`check-locales.mjs` 退出 0（82 对），`check-docs.mjs` 退出 0（529 页），`app/scripts/check-architecture.mjs` 通过，`git diff --check` 退出 0；未跟踪文件中没有 `node_modules`、`dist`、日志、证书、私钥或数据库文件，新文件无行尾空格。

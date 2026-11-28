# 交给执行模型的任务说明

建议始终让模型打开整个 `omp-desktop/` 工作区，以便同时访问计划、桌面源码和 OMP 参考源码。不要只打开 `app/` 而遗漏上层计划。

每一轮只执行一个阶段或明确的任务编号。用户可以调整优先级；任何会影响权限、会话或协议的改变需要同步设计和验证。

## 首轮：环境与基线

```text
请在当前 OMP Desktop 工作区执行 M0（T01-T03）。

先阅读 AGENTS.md、HANDOFF.md、docs/00-scope-and-decisions.md、
docs/01-source-audit.md、docs/03-implementation-plan.md 和
docs/07-environment-and-upstream.md，再阅读 app/ 的适用执行规范。

我已安装 NVM 和 Node 24，使用 nvm use 24，不要重复安装 Node，
不要更改全局默认版本。检查并准备锁定版本所需的 pnpm、Bun、Rust。
依赖按上游锁文件安装，先核对安装和构建脚本。

本轮目标是：原 PI-Desktop 可复现构建；开发数据、凭证存储、更新源
与现有应用隔离；OMP 能在隔离配置下完成无费用的协议启动。
记录原桌面代表性 UI 和测试基线。不开始全面替换引擎，不调用真实付费模型。

发现阻塞时先完成不依赖它的工作。将真实命令、结果及未完成项写入
docs/validation/M0-baseline.md，更新 docs/04-task-board.md 和 HANDOFF.md。
不要自动提交、推送、发布或修改 OMP 参考仓库。
```

## 第二轮：接入与权限实验

```text
请执行 M1（T04-T07），前置是 M0 已完成。

依据 docs/01-source-audit.md 定位真实 RPC、SDK、扩展事件、
host_tool_*、子代理、会话恢复和配置发现入口。
完成 docs/03-implementation-plan.md 的 E01-E09 实验。

使用隔离目录、本地 fake provider 和真实 OMP 内部工具链路验证；
普通 RPC 的交互提问不等于权限审批，set_host_tools 也不等于
所有原生工具均受宿主控制。必须证明拒绝发生在副作用之前。

优先验证 rpc-ui 加 OMP 原有审批 wrapper/受信扩展。输出真实脱敏协议 fixtures、RPC/rpc-ui/SDK/ACP 能力对照、
取消与恢复实验结果，并通过 ADR 选择一条主要生产接入路径。
如果原生 RPC 不足，完成独立 SDK bridge 的最小证明。
本轮不重写界面、不展开全部业务功能、不调用付费模型。

更新 docs/validation/M1-compatibility.md、docs/decisions/001-omp-transport.md、
任务看板和交接说明。不可把仅从代码推断的能力标为已运行验证。
```

## 第三轮：运行时边界

```text
请执行 M2（T08-T10），沿用已通过 M1 的 ADR。

保留现有 Pi 引擎行为，提取最小会话运行时边界；新增 OMP adapter、
进程监督、真实协议转换和必要能力字段。使用已有 shared/IPC/存储模式。
不要在 main/index.ts、app-store.ts、ChatTranscript.tsx 堆积新分支。

新会话能够选择引擎，既有会话仍归属 Pi。未支持能力不能进入旧引擎路径。
完成启动、超时、异常退出、挂起请求清理和应用数据隔离测试。
将改动和验证记录到 docs/validation/M2-runtime.md，更新看板及 HANDOFF.md。
```

## 第四轮：聊天、工具与停止

```text
请执行 M3（T11-T13）。保持 PI-Desktop 已有布局和交互风格。

接通 OMP 文本、思考、工具、用量、结束和错误事件；复用已有展示，
保留 OMP 原始结构的有类型扩展，对未知工具提供通用可展开结果。
接入已经证明的执行前权限桥和用户提问，区分这两种交互。

实现真正的后台取消和晚到事件隔离。按验收文档跑通
“读文件 -> 拒绝写入无副作用 -> 批准后写入 -> 测试 -> 停止长任务”。
添加代表性用户路径测试，以及跨进程边界需要的针对性 Electron E2E。
记录 docs/validation/M3-workflow.md，更新看板和交接。
```

## 第五轮：可靠会话与模型配置

```text
请执行 M4（T14-T16）。

明确 OMP 原生会话与桌面元数据的单一写入责任，实现版本化会话引用、
旧 Pi 会话兼容、恢复、命名、归档及已验证的分支操作。
接入桌面模型配置与受控认证注入，避免自动混用用户全局 OMP 配置。

验证两项目并发、侧栏切换、崩溃重启、文件缺失、迁移失败和晚到事件。
不得自动重放产生副作用的旧 prompt 或复用上次启动的审批。
记录 docs/validation/M4-persistence.md，更新看板和交接。
```

## 后续：逐项开放能力

```text
请执行 M5 的指定任务：<填 T17、T18、T19 或 T20>。

先核对当前能力表，明确此次功能由 OMP、桌面或宿主的哪一方负责。
不要重复注册 MCP、重复启动子代理或把 OMP 工具换成同名旧 Pi 工具。
先完成完整用户路径和失败状态，再开放入口。
所有专用 UI 沿用现有组件、图标与 i18n；同步规格、测试和兼容性说明。
完成后更新阶段验证文档、看板和 HANDOFF.md。
```

## 打包任务

```text
请执行 M6（先 T21-T22），目标是 macOS arm64 安装产物。

固定 OMP 与所需运行时/原生依赖，按 ADR 选择打包方式；生产启动不
依赖全局 Bun/OMP，也不在线下载 latest。核对 Resources、ASAR 外部资源、
路径中文和空格、进程树退出、独立 userData/凭证存储/appId 和更新源。

保留许可证与版权说明，在无全局 OMP/Bun 的环境测试实际安装产物。
没有签名证书时如实交付未签名的开发构建，不绕过系统安全设置。
不自动发布。更新打包验证记录、看板及交接。
```

## 手机远程 MR0：实测与评估（R30）

```text
请在 worktree .worktrees/mobile-remote-mr0（分支 codex/mobile-remote-mr0）执行 R30 的 MR0。
不要切换到其他分支，不要在根目录检出或 main 上工作。

先阅读 AGENTS.md、HANDOFF.md、docs/00-scope-and-decisions.md、
docs/08-mobile-remote-plan.md（重点第 5、9 节）、
app/docs/adr/0334-mobile-remote-through-blind-relay.md，
以及 app/AGENTS.md 和要读的源码所在目录的 AGENTS.md。
使用 nvm use 24（非交互 shell 先加载 $HOME/.nvm/nvm.sh），不要改全局默认版本。

按规划第 9 节完成 5 项：OMP 审批能否远程处理、OMP 事件能否补发、RACP 覆盖、
渲染组件复用、paseo-relay 评估。第 1、2 项必须用真实 OMP 运行时和本地脚本化模型
实测，参照现有真实运行时 e2e 的做法；worktree 中子模块缺依赖时，按
docs/07-environment-and-upstream.md 和已有证据（如 R21、R27）的处理方式准备，并记录。
不调用真实付费模型，不部署任何服务，不改产品行为。实验需要的临时脚本放在
worktree 内并在证据中说明；只有能长期保留的测试才加入仓库。

Paseo 源码已克隆在 /tmp/paseo-ref-r30（paseo、relay 两个目录），只读，不要在其中
安装依赖或运行脚本。

结果写入 docs/validation/Mobile-remote-MR0-<日期>.md：每项写结论、证据（命令、
退出码、运行时版本、关键输出）和未验证部分。用这些结论更新 ADR 0334 的
“Open evidence before acceptance”一节（英文），更新 docs/04-task-board.md 的 R30
和 HANDOFF.md。不得把未运行的测试写成通过。不要提交、推送或修改上游子模块。
```

## 手机远程 MR1：协议与安全规范（R30）

```text
请在 worktree .worktrees/mobile-remote-mr1（分支 codex/mobile-remote-mr1）执行 R30 的 MR1。
不要切换到其他分支，不要在根目录检出或 main 上工作。

先阅读 AGENTS.md、HANDOFF.md、docs/00-scope-and-decisions.md、
docs/08-mobile-remote-plan.md（重点第 5、10 节）、
docs/validation/Mobile-remote-MR0-20261121.md、
app/docs/adr/0334-mobile-remote-through-blind-relay.md、ADR 0205、
app/docs/spec/03-runtime/19-remote-agent-control-protocol.md、
app/docs/spec/05-security/02-remote-control-security.md，
以及 app/AGENTS.md、app/docs/spec/NAV.md 和 06-delivery 下的工作流、E2E 计划、变更清单。

按规划第 10 节写规范、修订安全规范、威胁模型、ADR 修订说明和 E2E 场景清单。
只改文档，不改产品代码，不建中继分支，不提交、推送，不启动其他代理，
不调用付费模型。规范和 ADR 用英文，规范按 check-locales 要求提供中文对照。
Paseo 参考源码在 /tmp/paseo-ref-r30，只读。

验收：pnpm docs:check 与 git diff --check 通过；结果写入
docs/validation/Mobile-remote-MR1-<日期>.md；更新看板 R30 和 HANDOFF.md。
```

## 手机远程 MR2：中继（R30）

```text
请在 worktree .worktrees/mobile-remote-mr2（分支 codex/mobile-remote-mr2）执行 R30 的 MR2。
不要切换到其他分支，不要在根目录检出或 main 上工作。

先阅读 AGENTS.md、HANDOFF.md、docs/08-mobile-remote-plan.md（重点第 11 节）、
app/docs/spec/03-runtime/23-mobile-remote-relay.md（重点第 1 节）、
app/docs/spec/05-security/02-remote-control-security.md 的中继与配额部分、
app/docs/spec/06-delivery/04-e2e-test-plan.md 的 R30 场景，以及 app/AGENTS.md。

按规划第 11 节把 paseo-relay@5f4b7636 复制到 app/apps/relay/ 并实现安装凭证、准入、
并发槽和流量配额；保留 Apache-2.0 许可和修改声明。只用 Docker（DOCKER_CONTEXT=desktop-linux）
构建和测试，本机不装 Erlang/Elixir，不改用户 Docker 配置，不推送镜像。
不改桌面和手机代码，不部署服务，不提交、推送，不启动其他代理，不调用付费模型。

验收：容器内单元测试与三个 E2E-MOBILE-relay-* 场景通过，上游 ci.sh 检查通过；
pnpm docs:check 与 git diff --check 通过；结果写入 docs/validation/Mobile-remote-MR2-<日期>.md；
更新看板 R30 和 HANDOFF.md。
```

## 手机远程 MR3a：通道与权限（R30）

```text
请在 worktree .worktrees/mobile-remote-mr3a（分支 codex/mobile-remote-mr3a）执行 R30 的 MR3a。
不要切换到其他分支，不要在根目录检出或 main 上工作。

先阅读 AGENTS.md、HANDOFF.md、docs/08-mobile-remote-plan.md（重点第 12 节）、
app/docs/spec/03-runtime/23-mobile-remote-relay.md 第 1、2、4、5、6、7 节、
docs/validation/Mobile-remote-MR0-20261121.md、app/AGENTS.md 及所改目录的 AGENTS.md。

按规划第 12 节实现加密通道包、桌面连中继、通道内认证与白名单、强制权限上限、
审批唯一终态。不做配对界面和新的数据操作。不改 OMP 核心，不依赖 electron/main/remote/
与 apps/pi-host。中继用本地 Docker 中的 omp-relay:mr2-dev（DOCKER_CONTEXT=desktop-linux）。
不调用付费模型，不提交、推送，不启动其他代理。

验收：单元测试；命令行测试客户端经本地中继驱动真实 OMP 运行时和本地脚本化模型，
完成 5 个 E2E-MOBILE 场景；桌面相关测试不回归；结果写入
docs/validation/Mobile-remote-MR3a-<日期>.md，更新看板 R30 和 HANDOFF.md。
```

## 手机远程 MR3b：手机数据与断线恢复（R30）

```text
请在 worktree .worktrees/mobile-remote-mr3b（分支 codex/mobile-remote-mr3b）执行 R30 的 MR3b。
不要切换到其他分支，不要在根目录检出或 main 上工作。

先阅读 AGENTS.md、HANDOFF.md、docs/08-mobile-remote-plan.md（重点第 13 节）、
app/docs/spec/03-runtime/23-mobile-remote-relay.md 第 5–8 节、
docs/validation/Mobile-remote-MR3a-20261123.md（含复审发现）、app/AGENTS.md 及所改目录的 AGENTS.md。

按规划第 13 节实现原生历史、子智能体、计划、追加引导、模型视图与配置、断线恢复，
并处理 MR3a 的两项遗留。沿用 MR3a 的夹具与本地中继 omp-relay:mr2-dev（DOCKER_CONTEXT=desktop-linux）。
不做配对和界面，不改 OMP 核心，不调用付费模型，不提交、推送，不启动其他代理。

验收：单元测试；E2E-MOBILE-versioned-plan-decision、resume-and-resync 及 MR3a 延期子项；
相关包测试与桌面回归不退步；结果写入 docs/validation/Mobile-remote-MR3b-<日期>.md，
更新看板 R30 和 HANDOFF.md。
```

## 手机远程 MR3c：配对与界面（R30）

```text
请在 worktree .worktrees/mobile-remote-mr3c（分支 codex/mobile-remote-mr3c）执行 R30 的 MR3c。
不要切换到其他分支，不要在根目录检出或 main 上工作。

先阅读 AGENTS.md、HANDOFF.md、docs/08-mobile-remote-plan.md（重点第 14 节）、
app/docs/spec/03-runtime/23-mobile-remote-relay.md 第 3、4 节、MR3a 与 MR3b 的验证记录、
app/AGENTS.md 与 apps/desktop/src、electron、packages/i18n 下的 AGENTS.md。

按规划第 14 节完成开启与同意、配对码与二维码、connection/pair、设备管理与吊销、
权限上限设置和多语言。不读写已安装 OMP Desktop 的钥匙串条目；需要真实钥匙串交互时停下说明。
沿用本地中继 omp-relay:mr2-dev（DOCKER_CONTEXT=desktop-linux）。不改 OMP 核心，
不调用付费模型，不提交、推送，不启动其他代理。

验收：单元与组件测试；E2E-MOBILE-pair-and-revoke；相关包测试与桌面回归不退步；
结果写入 docs/validation/Mobile-remote-MR3c-<日期>.md，更新看板 R30 和 HANDOFF.md。
```

MR3c 候选在原工作树等待规划方复审提交。11 月 25 日使用全新匿名卷复验，手机 E2E 12/12。[交付与复验记录](validation/Mobile-remote-MR3c-20261124.md)

## 手机远程 MR4a：Android 骨架与通道（R30）

MR3c 已于 2026-11-25 复审提交（`61f5be7a`），2026-11-27 交给 Codex `gpt-6.2-astra`，在 `codex/mobile-remote-mr4a`（`.worktrees/mobile-remote-mr4a`）执行。2026-11-24 用户决定：App 名 OMP Remote，`applicationId` 为 `net.misterbowie.ompremote`，测试设备为 Android 真机（USB 调试），不装模拟器。2026-11-27 用户决定：JDK 21 放项目专用目录，不改默认 `java`。

```text
在 codex/mobile-remote-mr4a 分支的 .worktrees/mobile-remote-mr4a 中执行，基线为 MR3c 提交 61f5be7a。
先读 AGENTS.md、HANDOFF.md、docs/08-mobile-remote-plan.md 第 5、7、15、16 节、MR3c 验证记录，
以及运行时规范第 2–4 节、安全规范、E2E-MOBILE-pair-on-device 和所改目录的 AGENTS.md。
按第 15 节第 1–9 项执行；工具链只装到其中规定的位置，下载只来自官方源并校验。

按规划建立 Capacitor Android 工程，在 Android 真机的 WebView 复验既有 Noise 通道向量。
用随包扫码器解析桌面 fragment，在设备上核对来源和公钥指纹。完成一次性兑换，将设备令牌
保存在 Android Keystore 密钥保护的存储中，按规范要求用户在场解锁。经本地中继以新通道重连，
验证桌面吊销后设备无法再接入。设备数据、证书和项目均隔离，模型使用本地夹具。

记录真机型号、Android 版本、实际版本、命令、退出码及可观察结果，更新 R30 看板和交接。
会话界面属 MR4b，签名 APK 和发布属 MR4c。
```

2026-11-28 已完成 Android 工程、共享 Noise/RACP 客户端、随包扫码及 Android Keystore 插件。Pixel 4 XL / API 29 使用系统 PIN 和 15 秒密钥时限。01:55 用户亲自授予相机权限，首次二维码在确认前过期。保留授权后复验，10:33 完成真机配对、锁屏断线、PIN 重连和桌面吊销，手机端的 Web 存储及受检日志通过泄漏检查。调试包已卸载。复审项 F1、F2 已加入八语验证重试及按设备名吊销的提示，手机单测 32/32。2026-11-28 规划方复审通过并提交（`ec0357c7`）。[MR4a 证据与实际退出码](validation/Mobile-remote-MR4a-20261127.md)

## 手机远程 MR4b：Android 会话界面（R30）

MR4b 基于 MR4a `ec0357c7`，在 `codex/mobile-remote-mr4b`（`.worktrees/mobile-remote-mr4b`）完成。2026-11-28 手机会话和关闭中继的桌面聊天验收通过。额外的完整主窗口启动探针在本轮及 MR4a 基线上均失败。以下为本阶段原始任务书。规划方复审提交后，由用户确认 MR4c 的签名密钥保管方式。[执行证据](validation/Mobile-remote-MR4b-20261128.md)

```text
在 codex/mobile-remote-mr4b 分支的 .worktrees/mobile-remote-mr4b 中执行，基线为 MR4a 提交 ec0357c7。
先读 AGENTS.md、HANDOFF.md、docs/08-mobile-remote-plan.md 第 5、7、16、17 节、MR4a 验证记录，
以及运行时规范第 5–8 节、安全规范、E2E-MOBILE-session-on-device 和所改目录的 AGENTS.md。
按第 16 节第 1–11 项执行。真机步骤沿用 MR4a 的进度文件方式，由规划方转达用户操作。
记录命令、退出码及可观察结果，更新 R30 看板和交接。签名 APK 和发布属 MR4c。
```

## 手机远程 MR4c：签名候选与发布流水线（R30）

MR4b 已于 2026-11-28 复审提交（`2790a383`），同日交给 Codex `gpt-6.2-astra`，在 `codex/mobile-remote-mr4c`（`.worktrees/mobile-remote-mr4c`）执行。

```text
在 codex/mobile-remote-mr4c 分支的 .worktrees/mobile-remote-mr4c 中执行，基线为 MR4b 提交 2790a383。
先读 AGENTS.md、HANDOFF.md、docs/08-mobile-remote-plan.md 第 17、18 节、MR4a 和 MR4b 的验证记录、
根目录 .github/workflows 中现有的发版工作流，以及所改目录的 AGENTS.md。
先完成第 17 节第 1–5 项，交回规划方复审并推送；CI 运行后再做第 6、7 项。
密钥库和口令不得进入 Git、日志或证据。外部操作（建 Environment、写 Secret）严格限于第 17 节列出的范围。
```

## 每轮结束时要求模型回答

```text
1. 已完成的任务编号及可观察结果。
2. 修改文件和关键接口/数据责任的变化。
3. 实际执行的验证、结果与证据文件。
4. 尚未完成的内容及原因。
5. 下一轮应执行的任务编号和前置条件。
```

上述任务书不会授权模型替用户开通付费服务、提交远程 PR 或公开发布。若用户另行明确授权，按实际授权继续。

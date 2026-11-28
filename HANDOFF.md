# OMP Desktop 开发交接

本文件只记录**当前状态、进行中的工作和下一步**。2026-09-21 至 2026-10-21 的完整过程记录原样归档在
[docs/history/HANDOFF-20260921-20261021.md](docs/history/HANDOFF-20260921-20261021.md)。
任务状态见[任务看板](docs/04-task-board.md)，范围与决定见[范围与决策](docs/00-scope-and-decisions.md)，
证据见 `docs/validation/`。

## 当前状态（2026-11-16）

| 项 | 值 |
| --- | --- |
| 正式版本 | **0.1.8**：[GitHub Release v0.1.8](https://github.com/MisterBowie/omp-desktop/releases/tag/v0.1.8)（`releases/latest`），产品源码 `a746e7b7`，2026-11-11 18:43（北京时间）发布，更新源已指向 0.1.8（[发布证据](docs/validation/Release-018-20261110.md)）。含 R16、R24、R25、R26。此前版本：[v0.1.7](https://github.com/MisterBowie/omp-desktop/releases/tag/v0.1.7)（`60cf1aab`，R17–R22，[证据](docs/validation/Release-017-20261109.md)）、[v0.1.6](https://github.com/MisterBowie/omp-desktop/releases/tag/v0.1.6)（`f0c9399a`，R15，[证据](docs/validation/Release-016-20261024.md)）、[v0.1.5](https://github.com/MisterBowie/omp-desktop/releases/tag/v0.1.5)（`4194e804`，R09–R11，[证据](docs/validation/Release-015-20261023.md)）、[0.1.4 同版本修订](https://github.com/MisterBowie/omp-desktop/releases/tag/v0.1.4%2Bchatfix.852ca1b952ae64e0bcc660ffe89a3c0da06867d9)（`852ca1b9`，[证据](docs/validation/Chatfix014-release-20261022.md)）与 [v0.1.4](https://github.com/MisterBowie/omp-desktop/releases/tag/v0.1.4)（`87894e73`，[证据](docs/validation/Unified-014-release-20261021.md)），标签与资产均未改动 |
| 主线 | `main` 指向已验证并发布的最新代码（含 0.1.8 发布分支），已推送 `origin/main`。根目录检出固定在 `main`，只作协调，不在其中开发 |
| 执行引擎 | OMP 是唯一执行引擎（2026-10-21 决定）。Pi 执行入口已关闭，遗留代码待删除（看板 R12） |
| OMP 运行时 | 上游 OMP 18.3.0（`62bc57be`）+ 受控 fork `MisterBowie/oh-my-pi@edec3898`，补丁 `62bc57b+omp-desktop.7`；以 `app/patches/oh-my-pi/manifest.json` 为准 |
| 数据 | 存储 schema 22；数据目录 `~/.omp-desktop`；全局能力目录 `~/.agents` 与 PI-Desktop 等工具有意共享（2026-10-22 决定） |
| 安装包 | macOS arm64/x64、Windows x64、Linux x64，由 `.github/workflows/release.yml` 构建 |

## 进行中

R17–R22 与 0.1.7 版本面（`codex/release-017`）已随 0.1.7 发布并入 `main` 并推送。各项证据：R17 [上下文圆环](docs/validation/Context-ring-usage-20261026.md)、R18 [插件市场](docs/validation/OMP-marketplace-20261027.md)、R19 [生成速度](docs/validation/Token-throughput-20261027.md)、R20 [P0 差距修复](docs/validation/P0-gap-fixes-20261028.md)、R21 [侧栏菜单](docs/validation/Sidebar-menu-viewport-20261105.md)、R22 [审阅改动](docs/validation/OMP-review-changes-20261105.md)。

- R23 README 截图：已完成。用 0.1.7 安装包驱动真实 OMP 会话（只有模型是本机假服务）截取审阅、审批、子智能体、插件市场四个场景的中英文截图，脚本 `app/scripts/readme-screenshots.mjs` 可重复生成（[证据](docs/validation/Release-017-20261109.md)）。
- R24 `codex/omp-stream-start-text`：审批等待期间回复文字重复显示已修复，并入本地 `main`（[证据](docs/validation/OMP-stream-start-text-20261110.md)）。
- **0.1.8 已发布**（`codex/release-018`，`.worktrees/release-018`）：R16 + R24 + R25 + R26。前两次候选因 R26 所修的竞态失败，未发布任何内容；第三次候选 run42998711279 整轮通过后，经 run43005740813 发布。公开资产、更新源和旧版本已核对（[证据](docs/validation/Release-018-20261110.md)）。远端 `codex/release-018` 经用户同意已强制更新到发布后的提交。
- R25 `codex/omp-ask-custom-answer`：用户 2026-11-11 反馈回答提问后整轮“失败”。原因是提问卡的“输入其他答案”在 OMP 侧被回成取消，OMP 按用户中止结束回合。已改为经运行时 `Other (type your own)` → `editor` 两步投递（`e52961dc`），测试与本地包真实窗口验证通过（[证据](docs/validation/OMP-ask-typed-answer-20261111.md)），已并入 `main`，随 0.1.8 发布。
- R26 `codex/omp-turn-failure-late-frames`：0.1.8 两次候选都失败在 T20-D 用例。查明是 0.1.7 已有的竞态：模式切换失败后紧接的下一条消息可能没送到模型却显示完成。用户 2026-11-11 决定先修好再发；runner 已改为等待失败回合的终止帧（`f0843924`），验证通过，已并入 `main`，随 0.1.8 发布（[证据](docs/validation/OMP-turn-failure-settle-20261111.md)）。
- 截图时发现、待处理：项目位于符号链接目录（如 `/tmp`）时“本轮改动”显示绝对路径、“审阅”行末尾多一个斜杠。
- R21 发现的遗留问题：`test:e2e:layout` 种子依赖已禁用的 `session.import`，整套布局 E2E 在 `main` 上无法运行，需另立任务。
- R16 `codex/omp-turn-feedback`：三项回合反馈修复，2026-11-10 变基复验通过后与 R24 一起并入本地 `main`（`d8bef50b`，未推送）（[证据](docs/validation/OMP-turn-feedback-20261026.md)）。
- R27 `codex/upstream-p1-port`（`.worktrees/upstream-p1-port`）：用户 2026-11-14 要求对比 PI-Desktop 上游并直接完成推荐项。已移植 22 个提交并验证（[证据](docs/validation/Upstream-PI-Desktop-port-20261116.md)），用户 2026-11-16 决定并入，已快进并入本地 `main`（未推送）。未移植 7 项：最近使用的模型、更新提示可关闭、无密钥自定义端点需要用户决定；公式按 TeX 复制、`path:line` 跳行需单独任务；两项芯片换行在本仓库不适用。
- R28 `codex/file-line-jump`（`.worktrees/file-line-jump`）：用户 2026-11-16 要求补上 R27 未移植的 `path:line` 跳到指定行。已实现并验证（[证据](docs/validation/File-ref-line-jump-20261116.md)），用户 2026-11-16 决定并入并推送，已快进并入 `main` 并推送（`1907fc0b`）。
- R29 `codex/update-dismiss`（`.worktrees/update-dismiss`）：用户 2026-11-16 选择先做 R27 列出的“更新提示可关闭”。已实现并验证（[证据](docs/validation/Update-dismiss-20261117.md)），未并入 `main`。与上游的差异：显式检查更新会清除关闭记录（本仓库设置页没有下载按钮）；macOS 上已交给 Squirrel 的更新无法撤回。
- R30 手机远程控制采用方案 A，ADR 0334 于 2026-11-22 改为 Accepted。各阶段分支依次叠加，均已复审提交、未推送：规划（`9569d1c9`）、MR0（`68cfa932`）、MR1（`ce9361ca`）、MR2 中继（`85a5dde9`，本地镜像 `omp-relay:mr2-dev`）、MR3a 通道与权限（`4ee822cc`）、MR3b 手机数据与断线恢复 `codex/mobile-remote-mr3b`（`95521103`，E2E 11/11）。MR2 复审发现计量路径吞吐受限，列为 MR6 前置条件。MR3c 在 `codex/mobile-remote-mr3c`（`.worktrees/mobile-remote-mr3c`）完成桌面设置、一次性二维码兑换、设备重连与吊销、权限上限及八语界面。11 月 25 日全新 Docker 卷上的手机 E2E 12/12，六包 1750/1750，桌面 20 文件 210/210。规划方复审通过并提交（`61f5be7a`）。MR4a（`codex/mobile-remote-mr4a`）已实现 OMP Remote（`net.misterbowie.ompremote`）。11 月 28 日 Pixel 4 XL 经扫码和系统 PIN 配对，锁屏关闭数据通道，重新解锁读到桌面会话，吊销后回到配对页。调试包已卸载。复审项 F1、F2 的八语提示已补齐，手机单测 32/32，离线严格构建通过，规划方复审通过并提交（`ec0357c7`）。MR4b（Android 会话界面）已在 `codex/mobile-remote-mr4b` 完成，规划方复审通过并提交（`2790a383`）。11 月 28 日 16:20，Pixel 4 XL 通过中文输入、历史及子智能体翻页、三类卡片、引导与停止、模型切换和流式断线恢复。调试包已卸载，本轮中继已移除。关闭中继的桌面聊天回归通过。额外的完整主窗口启动探针在 MR4b 和重建的 MR4a 基线均因 ESM 主入口的 `__dirname` 未定义而失败。[MR4b 证据](docs/validation/Mobile-remote-MR4b-20261128.md)。[规划](docs/08-mobile-remote-plan.md) · [ADR 0334](app/docs/adr/0334-mobile-remote-through-blind-relay.md) · [MR3a 证据](docs/validation/Mobile-remote-MR3a-20261123.md) · [MR3b 证据](docs/validation/Mobile-remote-MR3b-20261124.md) · [MR3c 证据](docs/validation/Mobile-remote-MR3c-20261124.md) · [MR4a 证据](docs/validation/Mobile-remote-MR4a-20261127.md)

- R30 MR4c 第一部分（`codex/mobile-remote-mr4c`）已完成，待规划方复审提交。GitHub 环境 `omp-remote-release` 已配置 MisterBowie 审核及三项签名机密。用户确认密钥库与口令均已离线备份，临时正式密钥库与本地测试密钥已删除。测试签名 APK 通过离线严格构建及包内容检查，手机测试 44/44。正式签名证书指纹、测试包摘要和复现命令见[验收记录](docs/validation/Mobile-remote-MR4c-20261128.md)。

发版方式：正式版按 `v<版本>` 发布并推送更新源；同版本修订按 `0.1.4+<名称>.<完整源码 SHA>` 发布，原稳定标签与
资产保持不变，已安装用户需手动覆盖。固定 `release-check-*` 远端候选整轮通过、用户本地测试确认后才由
`publish-*` 控制标签晋升原始制品。
2026-10-22 修复分支的原始过程记录见 [docs/history/fix-branch-notes-20261022.md](docs/history/fix-branch-notes-20261022.md)。

## 2026-11-28 用户决定

1. MR4a 复审通过（`ec0357c7`），开始 MR4b（Android 会话界面）。
4. MR4b 复审通过（`2790a383`），开始 MR4c。Android 发布签名密钥存放在 GitHub Actions，由用户另做离线备份。
5. 允许把 R30 分支推送到公开仓库 `MisterBowie/omp-desktop`，CI 只产出签名候选 APK，不创建 Release。正式发布等 R30 并入 `main` 后，与带手机远程功能的桌面版一起进行。
6. 主窗口不打包启动时报 `__dirname is not defined` 的问题，在 MR4c 之后另开任务处理。
2. 删除 MR3c、MR4a 的临时验证目录 `/private/tmp/omp-mr3c-validation` 和 `/private/tmp/omp-mr4a-I86qd6QR`。
3. Docker Desktop 继续运行，供 MR4b 的本地中继使用。

## 2026-11-27 用户决定

1. MR3c 复审通过（`61f5be7a`），开始 MR4a（Android 骨架与通道）。设备使用现有的 Pixel 4 XL（Android 10 / API 29），验收通过 USB 进行。
2. MR4a 的 JDK 21 放在项目专用目录 `~/.cache/omp-desktop/jdk-21`，只在构建脚本中设置 `JAVA_HOME`，不改默认 `java`。Android SDK 36 装进现有 `~/Library/Android/sdk`，Gradle 缓存在 `~/.gradle`，均从官方源下载并校验。
3. Pixel 4 XL 未录入人脸。用户决定保留现有设备设置，接受系统 PIN、图案或密码。配对要求安全锁屏。API 30 起使用强生物识别或设备凭据的逐次 CryptoObject。API 24–29 在配对时固定模式：已录入强生物识别使用逐次 CryptoObject，其余每次通过系统设备凭据确认，密钥时限最长 15 秒。本次选用 15 秒。弱生物识别单独使用时无法授权。
4. 下载可跟随 Gradle 的官方发行及校验跳转、Adoptium 的 GitHub Release 和两者的 GitHub 制品地址。Gradle 发行包及 wrapper JAR 与官方校验端点、发布校验页交叉核对。JDK 与 Adoptium API 的校验值核对。最终制品路径和摘要见 [MR4a 验证记录](docs/validation/Mobile-remote-MR4a-20261127.md)。

## 2026-11-24 用户决定

1. MR3a 复审通过（`4ee822cc`），开始 MR3b（手机数据）。
2. MR3b 复审通过（`95521103`），开始 MR3c（配对与界面）。
3. 手机 App 先做 Android，iOS 放到后面；Android 第一版先在 GitHub Releases 发 APK。
4. Android App 名为 OMP Remote，`applicationId` 为 `net.misterbowie.ompremote`，与桌面应用标识分开。用 Android 真机经 USB 调试测试，不装模拟器。MR4a 在 MR3c 复审提交后开始；发布签名密钥的保管在 MR4c 前再定。

## 2026-11-23 用户决定

1. MR2 复审通过（`85a5dde9`），开始 MR3；规划方将 MR3 拆为 MR3a（通道与权限）、MR3b（手机数据）、MR3c（配对与界面）。
2. 保留 Docker 中导入的 `hexpm/elixir` 与 `debian:bookworm-slim` 基础镜像，删除 MR2 的临时文件。

## 2026-11-22 用户决定

1. 确认 MR1 规范，ADR 0334 改为 Accepted。
2. MR2（中继）交给 Codex `gpt-6.2-astra`，只用 Docker Desktop 构建和测试，本机不装 Erlang/Elixir。

## 2026-11-21 用户决定

1. MR0 复审通过（`68cfa932`），进入 MR1。
2. 中继基于 Paseo 的 Elixir 中继 v2 建小分支，加入匿名安装凭证与流量配额。
3. 手机第一版可以批准或驳回计划。
4. 手机上的工具审批最多等 120 秒。

## 2026-11-20 用户决定

1. 手机和 Paseo 一样只做远程控制和显示，不在手机上调用模型。
2. 采用方案 A（自建协议、中继和 App），不采用 OMP Collab。
3. 规划由规划模型写，各阶段交给 Codex `gpt-6.2-astra` 执行，每个阶段新建分支。

## 2026-11-19 用户决定

1. 增加手机远程控制，所有用户开箱即可使用，也可以自建服务器做中间连接（R30）。
2. 项目运营官方中继，部署香港/海外节点和中国大陆节点。
3. 手机客户端用 Capacitor App，功能目标与桌面相同。
4. R12 保留 `packages/agent-host` 与 `packages/racp`。

## 2026-11-14 用户决定

1. 继续对比 PI-Desktop 上游，推荐项直接完成（R27）。
2. 2026-11-16：与 `main` 基线对照确认全量中的 45 项失败都来自缺依赖的 OMP 子模块后，提交文档并把 R27 并入 `main`。
3. 2026-11-16：R27 未移植的 `path:line` 跳到指定行需要移植（R28）。
4. 2026-11-16：R28 快进并入 `main` 并推送；R27 列出的三项中先做“更新提示可关闭”（R29）。

## 2026-11-11 用户决定

1. R25（OMP 提问卡输入其他答案后整轮中止）合入 `main`，与 R16、R24 一起进 **0.1.8**。
2. 用户试用 R25 本地包后确认“可以发布”。候选失败后，在“先发后修”和“先修好再发”中选择后者：R26 修复后随 0.1.8 发布。

## 2026-11-10 用户决定

1. R16 变基到 0.1.7 之后的 `main`，与 R24（审批等待时回复文字重复）一起以 **0.1.8 正式版**发布。
2. 先交本地测试包由用户用真实模型试用（R16 未做过真实窗口验证），用户确认后再推送远端候选并发布。
3. 符号链接项目目录的路径显示问题不进 0.1.8，单独处理。

## 2026-11-09 用户决定

1. R22、R21 合并进 `main`，0.1.6 之后的全部改动（R17–R22）以 **0.1.7 正式版**发布到 GitHub。
2. README 等按正式项目重写：根目录 README 为产品主页（英文、简体中文），`app/README` 为源码说明，`SECURITY.md` 改用本仓库私密漏洞报告。
3. README 需要 OMP Desktop 自己的截图，重点展示特有功能。

## 2026-10-22 用户决定

1. 主线：`main` 指向已发布版本并推送；修复从 `main` 建分支，验证后再并入。
2. 发版：保持同版本修订（`0.1.4+chatfix`）。
3. OMP fork：承认受控 fork；新增或扩大补丁须先有 ADR 并取得用户授权，不再把桌面业务逻辑放进 OMP
   核心；上游升级与补丁精简另立阶段（R13）。
4. `~/.agents`：继续与 PI-Desktop 等工具共享，属有意设计；其余数据、凭证与更新源保持隔离。
5. 对 OMP 无效的设置能接通的就接通：图片附件接入 OMP；全局指令改存 OMP Desktop 数据目录并注入
   OMP，不再写 `~/.pi/agent/AGENTS.md`，不自动迁移；OAuth 登录入口先隐藏（R09–R11）。
6. Pi 遗留代码下一阶段单独删除（R12）。

## 2026-10-23 用户决定

R09–R11 以 **0.1.5 正式版**发布，不走同版本修订：版本面、Cargo 与 `APP_VERSION` 已升到 0.1.5，新增 0.1.5
更新记录（R09–R11 六项，八种语言），0.1.4 条目恢复为已发布内容。正式版更新源会向已安装用户推送。

## 2026-10-24 用户决定

R15 并入 `main` 后以 **0.1.6 正式版**发布：版本面、Cargo 与 `APP_VERSION` 升到 0.1.6，新增 0.1.6 更新记录
（R15 一项，八种语言）。正式版更新源会向已安装用户推送。

## 下一步

1. R29 是否并入 `main` 待用户决定。R27、R28 已并入 `main` 并推送（`1907fc0b`）；是否进下一个版本待用户决定。R27 列出的另外两项（最近使用的模型、无密钥自定义端点）尚待用户决定。建议先用本地包看一眼停靠插件页字号、消息时间和侧栏圆点。
2. 下一阶段做 R12（删除 Pi 遗留代码）；从 `main` 新建分支和工作树。
3. R13（OMP 上游升级与 fork 精简）单独立项。
4. 已合并的 `.worktrees/omp-turn-feedback`（R16）、`.worktrees/omp-stream-start-text`（R24）、`.worktrees/release-018` 暂保留（用户 2026-11-12 决定先不处理）。
5. R30 MR4c 由规划方复审、提交并推送分支，以 `omp-remote-check-0.1.8-1` 触发候选。待 MisterBowie 审批、CI 产物可下载后，执行第 6、7 项并补录运行 ID、正式签名 APK 摘要和 Pixel 验收结果。正式发布与支持手机远程的桌面版同步。MR4a 基线上的 Electron 主窗口启动错误另案跟踪。[MR4c 验收](docs/validation/Mobile-remote-MR4c-20261128.md)

## 工作约定

- 每个请求从 `main` 建 `codex/<name>` 分支和 `.worktrees/<name>` 工作树；验证后并入 `main`，再移除
  工作树和已合并分支。完整规则见根目录 `AGENTS.md` 与 `app/AGENTS.md`。
- Node 使用 `nvm use 24`。构建运行时需要 `OMP_SIDECAR_SOURCE` 指向与清单一致的 fork 检出。
- 普通测试使用 mock，不调用真实付费模型。证据写入 `docs/validation/`，状态写入看板。
- 已移除工作树的未提交改动归档在 `refs/archive/worktrees/*`，被替代的旧分支归档在
  `refs/archive/branches/*`。取回方法：`git worktree add <path> refs/archive/worktrees/<name>`。

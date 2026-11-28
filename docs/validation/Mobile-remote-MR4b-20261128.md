# R30 / MR4b Android 会话界面验收

2026-11-28，分支 `codex/mobile-remote-mr4b`，MR4a 基线 `ec0357c7`，任务书 `4bec7b8c`。测试对象是该任务书提交之上的未提交工作树。北京时间 16:20，Pixel 4 XL 完成从配对到流式断线恢复、停止回合的测试。正式客户端、手机组件、既有中继场景以及关闭中继后的桌面聊天回归均通过。额外的完整 Electron 主窗口探针在本轮和独立重建的 MR4a 基线上均失败，见下文。

## 环境和隔离

| 项目 | 实测环境 |
| --- | --- |
| 手机 | Pixel 4 XL，Android 10 / API 29，USB 调试。系统设备凭据为 PIN，Keystore 授权窗口为 15 秒。包名 `net.misterbowie.ompremote`。 |
| JavaScript | 在脚本内加载 NVM Node 24.14.0，pnpm 10.34.5，Bun 1.4.2。Electron 43.6.0 来自本工作树的依赖。 |
| Android | Temurin 21.0.13.1+2，Gradle Wrapper 8.14.8，compile/target SDK 36，Build Tools 36.0.0，adb 37.0.1。JDK 路径只在 Android 构建脚本内设置。 |
| 中继 | Docker Desktop 服务端 20.10.17，context 为 `desktop-linux`。本地镜像 `omp-relay:mr2-dev`，ID 为 `sha256:760331fe68edca27b5272287733cfed897ca73a2dd352792da561d139bbaba9b`。用 `--pull=never` 和回环端口启动，本轮端口 53767，开始前 `/ready` 返回 HTTP 200。 |
| 桌面和模型 | 每个场景创建临时项目、桌面数据目录、授权存储和本地脚本化 FakeProvider。OMP 启动器和 host-core 取自本机安装包只读 Resources，夹具校验 OMP fork 提交和二进制 SHA-256。gate 由本工作树源码构建。图形测试使用临时 Electron profile 和模拟钥匙串。 |

当轮临时目录为 `D=/private/tmp/omp-mr4b-CvCkX4N8`。以下应用命令从 `app/` 运行，先执行 `source "$D/env.sh"`。每次重新做中继或真机实验，都需要生成新 CA 和 127.0.0.1 叶证书，并把新的中继端口、证书路径和 gate 路径传给夹具。长测试使用 `caffeinate -i`。[隔离夹具](../../app/apps/desktop/test/mobile-relay/fixture.mjs) · [MR4a 工具链和证书设置](Mobile-remote-MR4a-20261127.md)

## 实现与依赖

- 手机经共享的 RACP 客户端读取有权访问的会话、创建时绑定的项目、状态和队列。历史用独占的 `beforeItemId` 往前翻，截断条目按 ID 读取。流式更新复用 shared 的消息合并函数。结构化工具结果保留参数、结果和错误，子智能体保留父工具归属，游标重置时界面给出提示。[会话状态](../../app/apps/mobile/src/conversation.ts) · [对话条目](../../app/apps/mobile/src/transcript.ts)
- 工具卡提供单次允许或拒绝。提问卡支持单选、多选、允许的自定义值和显式跳过。计划卡逐页验证提案版本、连续的 UTF-8 字节偏移和完整 SHA-256，只呈现桌面允许的执行模式。决定携带对应版本和幂等键。模型页面以桌面确认结果更新模型、模式和思考级别。[卡片](../../app/apps/mobile/src/cards.tsx) · [决定校验](../../app/apps/mobile/src/decisions.ts) · [模型和子智能体](../../app/apps/mobile/src/session-panels.tsx)
- 输入框区分发送、排队、引导和停止，组字期间屏蔽提交。一个前台重连循环负责带抖动的退避，主机和会话分别保存已应用游标，按需读快照。断线显示可能遗漏的实时内容。授权范围内的排队与待决定状态通过主机事件刷新列表。锁定会释放授权和内存中的会话数据。[输入框](../../app/apps/mobile/src/composer.tsx) · [前台连接](../../app/apps/mobile/src/remote-sessions.ts) · [事件恢复](../../app/packages/racp/src/mobile-recovery.ts) · [移动端事件](../../app/packages/racp/src/mobile-events.ts)
- Markdown 经净化，远程图片只显示替代文字。用户确认外部网页地址后，Android 插件调用系统浏览器。手机使用八种语言的界面文案。[内容渲染](../../app/apps/mobile/src/content.tsx) · [Android 外链](../../app/apps/mobile/android/app/src/main/java/net/misterbowie/ompremote/ExternalLinks.kt) · [会话文案](../../app/packages/i18n/src/mobile-session.ts)

手机新增的三个直接依赖都复用桌面锁定版本。逐个对照官方 npm 发布包与 `pnpm-lock.yaml` 的 SHA-512，再逐字节比较 tar 内常规文件和手机实际解析到的安装目录，检查退出 0。Gradle 继续使用 MR4a 的离线严格校验清单，本轮 Maven 新增依赖为 0。[手机依赖](../../app/apps/mobile/package.json) · [锁文件](../../app/pnpm-lock.yaml)

| 依赖、用途 | 与锁文件一致的归档 SHA-512（Base64） | 核对文件数 |
| --- | --- | ---: |
| react-markdown 10.1.0，渲染对话和计划 | `qKxVopLT/TyA6BX3Ue5NwabOsAzm0Q7kAPwq6L+wWDwisYs7R8vZ0nRXqq6rkueboxpkjvLGU9fWifiX/ZZFxQ==` | 9 |
| remark-gfm 4.0.1，表格、清单等 GFM 语法 | `1quofZ2RQ9EWdeN34S79+KExV1764+wCUGop5CPL1WGdD0ocPpu91lzPGbwWMECpEpd42kJGQwzRfyov9j4yNg==` | 8 |
| rehype-sanitize 6.0.0，过滤不可信 Markdown 生成的节点及属性 | `CsnhKNsyI8Tub6L4sm5ZFsme4puGfc6pYylvXo1AeqaGbjOYyzNv3qZPwvs0oMJ39eryyeOdmxwUIo94IpEhqg==` | 7 |

## 手机和中继

| 命令 | 退出码 | 可观察结果 |
| --- | ---: | --- |
| `pnpm --filter @pi-desktop/mobile test`，`pnpm --filter @pi-desktop/mobile typecheck` | 各 0 | 2 个测试文件，44/44。覆盖分页、稳定 ID 去重、乱序到达的订阅响应、过期卡片、重复点击、游标重置、中文计划分片、拨号互斥和中断写请求。 |
| `caffeinate -i node --experimental-transform-types --test --test-reporter=tap apps/desktop/test/mobile-relay/session-client.test.mjs` | 0 | 1/1，17.60 秒。正式手机客户端经中继连接真实 OMP 会话。8 KiB 帧上限迫使原生历史和长计划翻页，子智能体每页读取 3 条。验证运行中追加、排队计数、提问、拒绝工具后文件仍不存在、计划驳回、模型确认、流中断线后补回终态。统计到该回合只发送一次 `turn/start`。 |
| `caffeinate -i node --experimental-transform-types --test --test-reporter=tap apps/desktop/test/mobile-relay/session-renderer.test.mjs` | 0 | 1/1，30.58 秒。390 像素宽 Chromium 挂载手机 React 界面。通过输入法组字事件，在候选阶段按 Enter 再点击发送，FakeProvider 请求数维持原值。提交完成后收到桌面提问卡。验证分页、卡片、模型、断线提示、恢复以及无横向溢出。 |
| `caffeinate -i node --test --test-concurrency=1 --test-reporter=tap apps/desktop/test/mobile-relay/{pair,data,resync,scenarios,device-client}.test.mjs` | 0 | 既有中继场景 13/13，328.67 秒，跳过 0。含版本化计划决定、桌面抢先裁决、审批到期、权限上限、受保护通道、吊销和游标恢复。 |

初次 Node 场景因首屏历史没有更早一页而退出 1。调整夹具种子和分页条件后实测翻页。另一次联调发现排队和等待卡变化仅触发会话事件，手机列表未及时刷新。移动端事件边界现为可见会话补发列表变更，正式客户端断言桌面入队后列表出现队列计数。[客户端验收](../../app/apps/desktop/test/mobile-relay/session-client.test.mjs) · [窄屏验收](../../app/apps/desktop/test/mobile-relay/session-renderer.test.mjs)

## APK 和 Pixel 4 XL

```sh
pnpm --filter @pi-desktop/mobile build
pnpm --filter @pi-desktop/mobile exec vite build --mode device-test --outDir build/device-test
caffeinate -i apps/mobile/scripts/android-build.sh --offline --dependency-verification strict --console=plain \
  -PdeviceFixture=true :app:assembleDebug :app:processReleaseResources
OMP_MR4B_PROGRESS="$D/device.progress" caffeinate -i node apps/desktop/test/mobile-relay/session-device.mjs
```

最终两次 Web 构建和 Gradle 构建各退出 0。debug APK 的 SHA-256 为 `df24dc77b255341e21418ed368e2d5def221ca429e7f0e1d0a5bcc5f1f8620bb`。从 APK 解出的 CA DER 与当轮公开 CA 逐字节一致。release 已链接资源内测试 CA 条目为 0，合并清单中的 debuggable、cleartext、backup 均为 false。上述制品检查退出 0。

| 北京时间 | 真机观察 |
| --- | --- |
| 16:01、16:04 | 前两次尝试在系统 PIN 前遇到 WebView 评估错误，驱动退出 1，每次均卸载。修正驱动给扫描器提供二维码像素的方式。 |
| 16:05:40–16:05:58 | 再次全新安装，通过 adb 授予相机权限、建立当轮 USB reverse 和 WebView CDP forward。驱动在内存中生成二维码，将像素送入实际扫码器，核对桌面指纹及中继地址。用户在系统界面输入 PIN 后认证成功。物理相机对屏扫码记录见 MR4a。 |
| 16:05:58–16:19:58 | 选会话，翻历史，展开工具详情，查看子智能体并翻到下一页。用户用真机 IME 输入一句中文，驱动等到组字结束后发送。桌面收到请求，随后接受引导、接受提问作答并处理工具拒绝。 |
| 16:19:59–16:20:04 | 计划正文通过分页和哈希检查后驳回。桌面回读确认模型和模式。夹具在流式输出中切断该会话的回环 TLS 连接，手机显示离线和内容缺口，桌面在断线期间完成回合。连接恢复后手机读到终态，随后按当前回合 ID 停止另一个回合，待答卡消失。 |
| 16:20:04–16:20:05 | 布局无横向溢出，localStorage、sessionStorage、IndexedDB、CacheStorage、Cookie 五项计数均为 0。驱动报告 `PASS_DEVICE_JOURNEY` 和 `PASS_UNINSTALL`，清理自己的端口映射，退出 0。 |

驱动将 `NEED_PIN_PAIR`、`NEED_IME_CHINESE` 及相应的取消标记写入权限为 0600 的进度文件，规划方据此转达操作。每次等待最多 20 分钟，配对页重新出现时生成新要约。运行期间抽查的 72 行应用进程日志中，敏感标记命中 0。本轮断线场景使用 USB 映射端口上的真实连接，手机系统网络开关保持原设置。[真机驱动](../../app/apps/desktop/test/mobile-relay/session-device.mjs) · [界面操作和断言](../../app/apps/desktop/test/mobile-relay/session-ui-driver.mjs) · [MR4a 光学扫码、锁屏和吊销验收](Mobile-remote-MR4a-20261127.md#11-月-28-日真机结果)

## 关闭中继后的桌面回归

移除本轮中继容器及其匿名卷后，回归脚本先确认回环 `/ready` 已无法访问。以下命令均经 `caffeinate -i` 运行，退出码均为 0。七包及桌面文件名沿用 MR4a 的比较范围。

```sh
node --test --test-reporter=tap apps/desktop/test/mobile-relay/session-desktop.test.mjs
pnpm -r --workspace-concurrency=1 --no-bail \
  --filter @pi-desktop/shared --filter @pi-desktop/mobile-relay --filter @pi-desktop/agent-host \
  --filter @pi-desktop/omp-runtime --filter @pi-desktop/racp --filter @pi-desktop/host-runtime \
  --filter @pi-desktop/i18n test --maxWorkers=2
node --test --test-concurrency=2 --test-reporter=tap apps/desktop/test/{agent-host-bridge-per-turn-ceiling,asktool-card-custom-answer,bootstrap-settings-resilience,composer-permission-mode,omp-host-tool-adapter,omp-host-tool-bridge,omp-only-remote-hosts,omp-session-bridge,omp-session-configure-ipc,omp-session-configure,omp-session-failclosed,omp-session-host-mutation-gates,omp-session-ipc-result,omp-session-ownership,omp-start-handler-semantics,omp-terminal-delivery,permission-inline,omp-session-concurrent-approval-e2e,racp-remote-host-client,mobile-relay-boundary}.test.mjs
node --test --test-reporter=tap apps/desktop/test/{mobile-relay-boundary,mobile-remote-settings,settings-developer-only-destinations}.test.mjs apps/desktop/test/mobile-relay/settings-process.test.mjs
```

| 范围 | 结果 |
| --- | --- |
| 桌面独立聊天 | 1/1，11.61 秒。以关闭远程的配置，从桌面 `agentPrompt` IPC 驱动真实 OMP，终态为 `completed`，FakeProvider 请求 1 次，测试 TLS 入口连接数 0。[断言](../../app/apps/desktop/test/mobile-relay/session-desktop.test.mjs) |
| 七个包 | 1775/1775，与 MR4a 数量一致。 |
| 指定 20 个桌面文件 | 210/210，26.75 秒，跳过 0。 |
| 设置、Electron IPC、移动端边界 | 12/12，2.13 秒，跳过 0。与 20 文件组有重叠。 |
| 静态检查 | `pnpm typecheck`、`pnpm lint`、`pnpm docs:check` 和 `node scripts/check-architecture.mjs` 各退出 0。校验 82 对中英规格、529 页文档。手机产品 TS/TSX 模块最大 222 行。 |

### 额外的完整主窗口探针

在临时数据目录和模拟钥匙串中，从 `apps/desktop` 运行工作树里的 Electron，以 `.` 载入 package 的正式入口 `./out/main/index.js`，设置 `PI_DESKTOP_BOOT_PROBE=1`。外层命令为 `caffeinate -i node "$D/boot.mjs"`。探针退出 **1**，没有收到 `BOOT_PROBE`。临时 profile 的 runtime.log 显示 `createWindow` 在解析 preload 路径时抛出 `__dirname is not defined`。

为确定基线行为，用 `git archive ec0357c7 app` 从当前仓库对象导出 MR4a 到本轮临时目录，通过工作树已有的第三方依赖重新编译基线工作区包。首次构建因临时目录缺少 qrcode.react 依赖入口退出 1，补齐该入口后，`pnpm --filter @pi-desktop/desktop build` 退出 0。用第二个全新 profile 复跑同一主窗口探针，同样退出 **1**，同一调用点出现相同错误。两份 ESM 产物均含 `join(__dirname, "../preload/index.cjs")`，主入口内未找到对应的变量声明。此问题交规划方单独跟踪，完整桌面窗口启动验收仍未通过。[桌面构建配置](../../app/apps/desktop/electron.vite.config.ts) · [主窗口创建](../../app/apps/desktop/electron/main/bootstrap/window.ts)

## 交接

真机调试包、本轮 USB 映射、中继容器及其匿名卷均已清理。本轮 CA 和 TLS 叶证书的两份私钥已删除。

`git diff --check` 退出 0。另行检查未跟踪文件的行尾和文件末尾，错误数为 0。扫描待交接差异及新增文件，完整配对链接、设备或配对令牌、私钥头各命中 0，暂存文件数为 0。

规划方复审并提交 MR4b 后，MR4c 需由用户确认 Android 发布签名密钥的保管人及存放位置。[任务看板](../04-task-board.md) · [阶段交接](../../HANDOFF.md) · [任务书](../06-executor-prompts.md#手机远程-mr4bandroid-会话界面r30)

## 规划模型复审（2026-11-28）

结论：通过，提交。

### 规划方独立核对

**手机代码**

- `apps/mobile/src` 共 984 行，最大的模块 `conversation.ts` 222 行。没有引用 `apps/desktop`，也没有使用 localStorage、sessionStorage、IndexedDB、Cache 或 Cookie，对话只保存在内存中。
- Markdown 使用 `skipHtml` 加 `rehype-sanitize`，图片只显示 alt 文本，不加载远程图片。
- 外部链接：
  - 网页端只放行 http 和 https，并拒绝带用户信息的 URL；打开前要用户确认。
  - 原生插件 `ExternalLinks` 再检查一次协议、主机和用户信息，确认 App 在前台后才交给系统浏览器。
- 输入框在三种情况下都不会发送：`compositionstart` 到 `compositionend` 之间、`isComposing` 为真、键码为 229。

**生产包与依赖**

- 生产包 `dist/` 晚于全部源码，不含 `ompVectorResult` 或 `runDeviceVectors`。`import.meta.env.MODE === "device-test"` 只出现在 `main.tsx`。
- 扫码器源码本轮没有修改。真机把二维码像素送入扫码器，由测试驱动经 CDP 完成，产品代码里没有对应钩子。
- 新增的三个依赖都是锁文件中已有的版本：react-markdown 10.1.0、rehype-sanitize 6.0.0、remark-gfm 4.0.1。锁文件只多了 importer 条目。

**桌面侧共享改动**

- `MobileEvents.deliver` 在已通过授权过滤的会话事件之后，追加一条只含 sessionId 的主机 `session.changed`，范围不超出该设备的视图。
- `MobileSessionStream` 保留为 `MobileEventStream` 的子类，`resync.test.mjs` 不用改。13 个中继场景已通过。

**真机进度**

逐行读了 `device.progress`，结果如下：

| 时间 | 事件 |
| --- | --- |
| 08:05:57 | `PASS_DEVICE_PAIRING`，用户输入 PIN |
| 08:19:58 | 收到用户的中文输入 |
| 08:20:04 | `PASS_DEVICE_JOURNEY` |
| 08:20:05 | `PASS_UNINSTALL` |

前两次运行失败在测试驱动：一次是 SVG 二维码被 WebView 拒绝，一次是 PIN 前的断言。两次都没有用户操作，原因已记录。

### 不阻塞、留作后续

1. **主窗口启动报错。** 不打包、直接启动完整主窗口时，`createWindow` 报 `__dirname is not defined`。重建的 MR4a 基线也复现，因此不是本轮引入的。安装版 OMP Desktop 运行正常，所以这可能只影响不打包的启动方式。需要另开任务，在 `main` 上确认它是不是产品缺陷，不归入 R30。
2. **扫码方式。** 本轮二维码由测试经 CDP 注入，用物理相机对着屏幕扫码的方式在 MR4a 验证过。MR4c 签名包验收时，再用真实相机扫码一次。
3. **离开 App 后需重新解锁。** 打开外部链接会把 App 切到后台，按 MR4a 的安全规则会关闭通道，回来时要重新解锁。目前不改这个行为，在 MR4c 的说明里告诉用户。

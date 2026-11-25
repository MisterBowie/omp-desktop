# R30 / MR3c 桌面侧配对与设备管理

2026-11-24 实现，2026-11-25 在全新中继卷上复验。工作树为 `.worktrees/mobile-remote-mr3c`，分支为 `codex/mobile-remote-mr3c`。候选是规划提交 `1ddf12a7` 上的未提交差异，基于已复审的 MR3b `95521103`。环境问题对照 `main@ef93f842` 的独立导出副本。

## 实现前核对与取舍

- 第 3 节原先要求展示运营方及地区。自定义中继没有可信地区目录，首版在同意页面展示规范 URL 的来源，并披露 IP、匿名路由标识、公开握手、时序和流量。消息、工具结果及手机凭证受端到端加密保护。中英文规范同步调整，官方节点由 MR6 提供。
- MR3a 按中继 URL、路由和桌面静态公钥指纹隔离授权。MR3b 的白名单、准入和事件视图使用显式会话 ID。**扫码签发的 owner 覆盖本桌面现有和今后创建的全部 OMP 会话**，保留已有授权的显式范围。在宿主确认新会话的引擎后才为其事件分配移动端顺序号。
- 通用 RACP 配对分两步消费令牌、保存设备。移动通道在同一主进程临界区再次核对配对摘要与有效期，通过原子文件替换保存 owner，再使待用码失效。进程退出会一并清除待用码；若响应丢失，桌面仍可查看和吊销已签发的设备。
- 基础 RACP 初始化响应要求包含能力、限制和策略对象。待配对连接通告移动协议版本、空角色、关闭的应用能力及保守的 `ask`。设备使用新通道重新认证后才通告实际策略。
- 实现前发现锁文件只把 `qrcode` 列为可选 peer，已安装的工作区没有可复用的二维码编码器。为在本地编码完整的 URL fragment，选用精确版本 `qrcode.react@4.2.0`。它复用现有 React，无需新增传递依赖。

## 第 14 节交付

| 编号 | 实现位置 | 可观察行为与规范 |
| --- | --- | --- |
| 1 开启与同意 | [设置页](../../app/apps/desktop/src/features/settings/MobileRemoteSettings.tsx)、[界面状态](../../app/apps/desktop/src/features/settings/use-mobile-remote.ts)、[主进程服务](../../app/apps/desktop/electron/main/mobile-relay/service.ts)、[出站连接](../../app/apps/desktop/electron/main/mobile-relay/connection.ts) | 默认关闭。设置仅接受规范 `wss://host[:port]/ws`。取消同意时，夹具记录的中继连接和密钥存储访问均为零。同意后申请或恢复安装凭证，控制连接注册成功才出码。关闭访问会作废待用码、断开所有连接并中止正在进行的注册。对应运行时规范第 1、3 节。 |
| 2 配对码和二维码 | [设备授权与出码](../../app/apps/desktop/electron/main/mobile-relay/devices.ts)、[共享契约](../../app/packages/shared/src/mobile-remote.ts) | 24 个随机字节的 `ppt1.`，期限 300 秒。二维码查询串为空，`omp-desktop://pair#offer=` 后只有 UTF-8 JSON 的无填充 base64url。七个字段为 `v`、`relayUrl`、`serverId`、`desktopPublicKey`、`pairingToken`、`expiresAt`、`minimumSecurityMode`。公钥为标准带填充 Base64，模式为 `protected`。展示来源、到期时间及原始公钥的 SHA-256。换码立即使旧码失效。对应第 3 节。 |
| 3 兑换与重连 | [通道认证](../../app/apps/desktop/electron/main/mobile-relay/data-channel.ts)、[RACP 服务](../../app/packages/racp/src/server.ts)、[会话范围](../../app/packages/racp/src/mobile-profile.ts)、[事件过滤](../../app/packages/racp/src/mobile-events.ts) | 先在 Noise 内认证、初始化，再兑换一次。配对连接只可执行初始化流程和兑换，响应送出后关闭。两个已认证连接同时兑换只产生一个 owner，签发 32 随机字节的 `pdt1.`。新建的 OMP 会话出现在已有 owner 的列表和事件订阅中。对应第 4、5 节。 |
| 4 设备管理与吊销 | [本机管理 IPC](../../app/apps/desktop/electron/main/mobile-relay/settings-ipc.ts)、[Agent Host](../../app/packages/agent-host/src/agent-host.ts)、[持久队列](../../app/packages/agent-host/src/turn-queue.ts) | 可离线查看设备 ID、名称、角色、中继来源、创建时间、最近连接和吊销时间。先落盘吊销，再释放该设备的所有连接、订阅及授权视图，按来源和设备取消排队回合。清理等待已进入准入的队列写入，持久删除失败可重试。进程退出后，在恢复队列时补完清理；其他设备和队列项继续可用。对应第 4 节和安全规范的设备吊销要求。 |
| 5 权限上限 | [设置 IPC](../../app/apps/desktop/electron/main/mobile-relay/settings-ipc.ts)、[设置持久化](../../app/apps/desktop/electron/main/mobile-relay/storage.ts)、[主进程接线](../../app/apps/desktop/electron/main/bootstrap/startup.ts) | 默认 `ask`。本机调高到 `accept-edits` 或 `auto` 时显示对应后果并确认，降低后立即写入。复用 MR3a 的准入和派发复核；E2E 实测后续排队回合分别捕获新值。仅桌面主窗口顶层页面可使用管理 IPC。对应第 7 节。 |
| 6 八种语言 | [设置导航](../../app/apps/desktop/src/lib/settings-search.ts)、[i18n 目录](../../app/packages/i18n/src/locales) | `de`、`en`、`es`、`fr`、`ko`、`tr`、`zh-CN`、`zh-TW` 均提供同意、换码、期限、权限提示、设备管理与错误文案。设置复用现有导航、按钮和表单。 |
| 7 钥匙串 | [RelayVault](../../app/apps/desktop/electron/main/mobile-relay/storage.ts)、[CLI 夹具](../../app/apps/desktop/test/mobile-relay/fixture.mjs) | 生产使用 Electron `safeStorage` 保护静态私钥和安装凭证。授权文件只记录设备令牌的 SHA-256。CLI 以临时 AES-GCM 存储实现同一接口。Electron 权限测试使用临时 profile、模拟钥匙串及内存服务。已安装产品的钥匙串从未参与验证。 |
| 8 依赖完整性 | [桌面清单](../../app/apps/desktop/package.json)、[锁文件](../../app/pnpm-lock.yaml) | 三方核对如下。原有锁条目按结构逐项比对一致。 |

既有授权文件在匹配到原中继时补记来源 URL，保留显式会话范围；尚未打开的旧格式离线记录以固定配对来源摘要标识。管理 IPC 只投影公开设备字段。`app-store.ts`、`Composer.tsx`、OMP 核心、补丁清单及中继源码均无本轮差异。行为与验收步骤已同步到中英文运行时、安全规范和 E2E 文档。[运行时规范](../../app/docs/spec/03-runtime/23-mobile-remote-relay.md) · [安全规范](../../app/docs/spec/05-security/02-remote-control-security.md) · [E2E 场景](../../app/docs/spec/06-delivery/04-e2e-test-plan.md#e2e-mobile-pair-and-revoke)

## 环境、依赖和制品

macOS 13.4 arm64，Darwin 22.5.0。NVM Node `v24.14.0`、pnpm `10.34.5`、Bun `1.4.2`、Vitest `4.1.12`，隔离 Electron `43.6.0`。Docker 引擎在 11 月 25 日通过 `DOCKER_CONTEXT=desktop-linux docker info --format '{{.ServerVersion}}'` 核对为 `20.10.17`，退出 0。测试目录为 `/private/tmp/omp-mr3c-validation`；下文的 `D` 表示该目录，`R` 表示 `/Applications/OMP Desktop.app/Contents/Resources`。命令从 `app/` 运行，Git 检查在 worktree 根运行。

工作区依赖以 APFS 复制 MR3b 的已安装依赖，将副本中启动器的工作区路径重定向到本工作树，再用固定 pnpm 重新构建候选包。新增依赖的官方元数据、下载包和锁文件的完整性均为 `sha512-QpgqWi8rD9DsS9EP3z7BT+5lY5SFhsqGjpgW5DY/i3mK4M9DTBNz3ErMi8BWYEfI3L0d8GIbGmcdFAS1uIRGjA==`。11 月 25 日重新计算压缩包 SHA-512，核对元数据中的下载 URL 和锁文件的 `resolution.integrity`，退出 0。将新 importer 依赖、package 记录和 snapshot 各移除一项后，`assert.deepEqual` 核对整个 YAML 与 `git show 1ddf12a7:app/pnpm-lock.yaml` 相等。文本差异为新增 12 行、删除 0 行。[npm 官方元数据](https://registry.npmjs.org/qrcode.react) · [npm 官方压缩包](https://registry.npmjs.org/qrcode.react/-/qrcode.react-4.2.0.tgz)

| 实际加载的制品 | SHA-256 |
| --- | --- |
| `$R/omp-runtime/omp`，OMP 18.3.0，fork `edec3898d44071206ec201beebea432a2786bd8c` | `98a005a6ad86001aaad0f970c281eb0f764984a615d6805831930fc536d69469` |
| `$R/bin/pi-desktop-host-core` | `9b16d74e6f4def7bc8ee656ee544b3337e9e623af4a34f2c9d504c5e84c85d0b` |
| 本 worktree 的 `packages/omp-runtime/extensions/omp-desktop-gate.ts` 经 Bun 构建 | `fa503b7bc3c0511d5f6fb6673bde90fc0a8b8b0b0ab9982a0206cb673f9ade2a` |
| Docker `omp-relay:mr2-dev` 镜像 ID | `sha256:760331fe68edca27b5272287733cfed897ca73a2dd352792da561d139bbaba9b` |

## 实际命令与结果

`D/env.sh` 在测试 shell 内加载 NVM 24 和固定的 pnpm，并设置 `OMP_SIDECAR_TEST_RESOURCES="$R"`、`OMP_E2E_PACKAGED_RESOURCES="$R"`、`PI_DESKTOP_HOST_BIN="$R/bin/pi-desktop-host-core"` 和 `OMP_E2E_GATE="$D/omp-desktop-gate.js"`。OMP 只访问临时项目及回环 FakeProvider。

```sh
bun build packages/omp-runtime/extensions/omp-desktop-gate.ts --target=bun --outfile "$OMP_E2E_GATE"
pnpm --filter '@pi-desktop/desktop^...' --fail-if-no-match build
pnpm -r --workspace-concurrency=1 --no-bail --filter @pi-desktop/shared --filter @pi-desktop/mobile-relay --filter @pi-desktop/agent-host --filter @pi-desktop/omp-runtime --filter @pi-desktop/racp --filter @pi-desktop/host-runtime test --maxWorkers=2
node --test --test-concurrency=2 apps/desktop/test/{agent-host-bridge-per-turn-ceiling,asktool-card-custom-answer,bootstrap-settings-resilience,composer-permission-mode,omp-host-tool-adapter,omp-host-tool-bridge,omp-only-remote-hosts,omp-session-bridge,omp-session-configure-ipc,omp-session-configure,omp-session-failclosed,omp-session-host-mutation-gates,omp-session-ipc-result,omp-session-ownership,omp-start-handler-semantics,omp-terminal-delivery,permission-inline,omp-session-concurrent-approval-e2e,racp-remote-host-client,mobile-relay-boundary}.test.mjs
node --test apps/desktop/test/{mobile-relay-boundary,mobile-remote-settings,settings-developer-only-destinations}.test.mjs
pnpm --filter @pi-desktop/i18n test --maxWorkers=2
OMP_E2E_ELECTRON="$D/electron/Electron.app/Contents/MacOS/Electron" node --test apps/desktop/test/mobile-relay/settings-process.test.mjs
pnpm typecheck
pnpm lint
pnpm docs:check
node scripts/check-architecture.mjs
```

| 验证 | 退出码 | 数量与观测 |
| --- | --- | --- |
| gate 构建及桌面前置包构建 | 各 0 | 候选源码产物，用于后续测试。`deps-final.log`。 |
| 六包回归 | 0 | **1750/1750**。shared 1012、mobile-relay 21、agent-host 50、omp-runtime 610、racp 21、host-runtime 36。相对 MR3b 增加 1 项，验证吊销与持久队列写入重叠、持久删除失败后重试。shared 沿用基线的源码和构建目录发现规则。`packages-accepted.log`。 |
| 桌面 20 文件回归 | 0 | **210/210**，跳过 0。MR3b 同组 208，通过的新用例覆盖配对码生命周期及关闭访问时迟到的注册响应。`desktop-accepted.log`。 |
| 边界、设置页交互及导航 | 0 | **11/11**，其中 6 项边界与上述 20 文件重叠。真实挂载组件并操作同意、取消、生成与替换二维码、调高与降低上限、吊销、关闭远程访问。`focused-review.log`。 |
| i18n 包 | 0 | **25/25**，`i18n-review.log`。 |
| 隔离 Electron IPC | 0 | **1/1**。配对码可跨进程签发，因而单测真实生产 preload 的调用方身份。主窗口顶层调用成功，其子帧和另一窗口均获 `FORBIDDEN`，服务实际签发一次。`electron-ipc.log`。 |
| 类型、构建、lint、文档、架构 | 各 0 | `typecheck` 包含桌面生产构建。双语规范 82 对、文档 529 页。架构脚本通过，在嵌套 worktree 中报告新增 TS 文件 0；另按 Git 未跟踪清单核实新增 TS/TSX 共 5 个，最长 126 行。日志为 `{typecheck,lint,docs,arch}-review.log`。 |
| 两项依赖 OMP 源码的既有 E2E | 候选与 main 各 1 | `node --test apps/desktop/test/{omp-ask-custom-answer-e2e,omp-execution-policy-e2e}.test.mjs` 均为 0/2。两边都在 `preparePatchedTree` 的源码目录检查处退出，尚未执行运行时断言。独立的 `git archive main app` 导出副本复现同一错误；核实这两个测试和 `scripts/omp-patch.mjs` 与 main 逐字节相同。`legacy.log`、`baseline-legacy.log`。 |

11 月 24 日首轮沙箱测试遇到回环监听和安装包二进制临时硬链接的 `EPERM`；用隔离夹具和所需系统权限重跑后得到表中结果。新增竞态测试初次使用超出仓库 TS lib 的 `Promise.withResolvers`，改用普通 Promise 后前置构建及完整类型检查通过。最后修改的产品或测试源文件时间为 11 月 24 日 19:36:15（北京时间），六包和桌面 20 文件的最终日志分别在 19:43:13、19:43:16 完成。11 月 25 日为直接记录宿主重启后的命令退出码，再用同一候选串行运行六包、20 文件和隔离 Electron 测试，分别输出 `packages exit 0`、`desktop exit 0`、`electron exit 0`，数量与上表一致。三份日志为 `resume-packages.log`、`resume-desktop.log` 和 `resume-electron.log`。

## Docker 故障与复验

11 月 24 日初次验收曾通过 12/12（`mobile-e2e.log`）。该成绩在队列竞态覆盖补齐、Docker 虚拟机重启后作废。规划方在宿主机确认虚拟机于 11:35:10 UTC 停止，随后由 Docker Desktop supervisor 重启。本轮直接观察到专用容器退出 255；原端口 60415 的复跑在控制注册前失败。以原卷重启后映射到 55228，`/health` 为 200，`/ready` 为 503，响应 `{"status":"unready"}`。匿名安装注册返回 503 和 `busy`。规划方确认非正常退出后 DETS 账本未通过打开校验，中继按设计拒绝准入。上述两次复跑分别记录于 `mobile-final.log` 和 `mobile-accepted.log`，均未通过。11 月 24 日执行 `DOCKER_CONTEXT=desktop-linux docker rm -f -v omp-mr3c-20261124-validation`，退出 0。故障处理只涉及本轮测试资源。

11 月 25 日用新匿名卷重建 `omp-mr3c-20261124-validation-2`。实际映射为 `127.0.0.1:55100 → 4000/tcp`，先从回环读取 `{"status":"ready"} 200`，再运行测试。测试 TLS 边缘、FakeProvider、host-core 数据和模型配置均隔离。匿名卷为 `f70b67a2e5606648261f4442e42df7910f822800f0fab51bbc603f565e92b895`。

```sh
DOCKER_CONTEXT=desktop-linux docker run --pull=never -d --name omp-mr3c-20261124-validation-2 -p 127.0.0.1::4000 -e OMP_RELAY_ISSUE_LIMIT=64 -e OMP_RELAY_WINDOW_BYTES=1073741824 omp-relay:mr2-dev
DOCKER_CONTEXT=desktop-linux docker port omp-mr3c-20261124-validation-2 4000/tcp
curl --noproxy '*' --fail --retry 8 --retry-all-errors --retry-delay 1 --max-time 3 --silent --show-error --write-out ' %{http_code}\n' http://127.0.0.1:55100/ready
NODE_EXTRA_CA_CERTS="$D/loopback.pem" OMP_E2E_TLS_KEY="$D/loopback.key" OMP_E2E_RELAY_PORT=55100 node --test --test-reporter=tap --test-concurrency=1 apps/desktop/test/mobile-relay/{pair,data,resync,scenarios}.test.mjs
```

**最终手机 E2E 为 12/12，退出 0，失败和跳过均为 0，用时 248.87 秒。** 就绪探测在容器冷启动时收到过一次空响应，重试取得 200 后才开始测试。`fresh-ready.txt`、`fresh-port.txt`、`fresh-volume.txt` 及 `fresh-mobile.log` 记录本轮运行。验收容器 ID 为 `be993ebdd4a3d35511ba7e555bb41eb67da440b54224f226f2b291060a592e64`。

`E2E-MOBILE-pair-and-revoke` 从设置服务生成的链接提取七个字段，经真实中继和 Noise 兑换。实测拒绝旧码、过期码、初始化前的兑换、待配对主体调用会话或 ping。两次同时兑换只成功一次；成功后原通道关闭。第一台设备以同一长期凭证建立两条新连接，第二台设备在配对后观察到新建 OMP 会话。吊销第一台将其两条活动连接关闭，其排队回合进入 `canceled`，host-core 的持久队列只剩第二台设备的项目。第一台重连被拒，第二台仍可操作。再验关闭访问、恢复有效设备及在持久吊销和队列清理之间重启。过期子项只推进配对时钟 300 秒，端到端传输和其余运行时使用实际时钟。[场景代码](../../app/apps/desktop/test/mobile-relay/pair.test.mjs)

退出处理执行 `DOCKER_CONTEXT=desktop-linux docker rm -fv omp-mr3c-20261124-validation-2`，返回容器名，组合命令退出 0。对两个验收容器分别执行 `DOCKER_CONTEXT=desktop-linux docker container inspect`，均退出 1 并返回 `No such container`。对旧卷 `fd8038d5cbf478561bcf40b635100247393dbe2e5f46fe0521b6d47c74e13505` 和上列新卷分别执行 `DOCKER_CONTEXT=desktop-linux docker volume inspect`，均退出 1 并返回 `No such volume`。

工作树根目录 `git diff --check` 退出 0。另检查全部新增文件的尾随空白、文件结尾及本记录的相对链接。Git 暂存区为空。

## 2026-11-25 规划复审 F1

手机远程设置 IPC 的处理函数抛错时，主进程调用一次 `report(channel, error)`。`startup.ts` 在 `runtime` 分类写入 `warn`，诊断字段仅含 `channel`、`name`、`message`。抛出值不属于 `Error` 时使用固定名称和消息。隔离 Electron 通过生产 preload 发起吊销，断言上报只含 `omp-desktop/mobileRemote/revoke` 和原异常对象，渲染进程收到通用的 `INTERNAL` 和 `mobile remote operation failed`。[IPC 处理](../../app/apps/desktop/electron/main/mobile-relay/settings-ipc.ts) · [日志接线](../../app/apps/desktop/electron/main/bootstrap/startup.ts) · [跨进程断言](../../app/apps/desktop/test/mobile-relay/settings-process.cjs)

| 在 `app/` 加载 `$D/env.sh` 后执行的命令 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm --filter @pi-desktop/desktop typecheck` | 0 | 桌面 TypeScript 检查通过。 |
| `pnpm lint` | 0 | Biome 检查 96 个文件，桌面样式令牌检查通过。 |
| `node --test apps/desktop/test/{mobile-relay-boundary,mobile-remote-settings,settings-developer-only-destinations}.test.mjs` | 0 | 11/11，跳过 0。 |
| 上文列出全部 20 个文件的 `node --test --test-concurrency=2` 命令 | 0 | 210/210，跳过 0。 |
| `OMP_E2E_ELECTRON="$D/electron/Electron.app/Contents/MacOS/Electron" node --test apps/desktop/test/mobile-relay/settings-process.test.mjs` | 0 | 1/1，跳过 0，使用临时用户目录和模拟钥匙串。 |

首次 Electron 复验的 CommonJS 夹具用 `require` 加载了仅提供 ESM 导出的共享包，打包退出 1（0/1）。改为直接断言协议通道名称后复验通过。运行日志在 `$D/f1-*.log`，Electron 首次和最终结果分别为 `f1-electron.log`、`f1-electron-final.log`。手机 E2E 夹具直接加载中继服务，未经过 `settings-ipc`，本次沿用同日新卷上的 12/12 验收结果。

## 交接

R30/MR3c 第 1–8 项已交付，规划方复审通过后提交。手机配对验收采用命令行客户端；手机摄像头扫码、Android Keystore 和生物识别属于 **R30/MR4a** 的设备验收。真实系统钥匙串交互未运行，两个依赖上游源码的旧 E2E 已记录与 main 相同的环境失败。MR3c 没有待用户选择的权限策略。MR4a 以复审后的 MR3c 提交为基线。2026-11-24 用户已决定：App 名 OMP Remote，包名 `net.misterbowie.ompremote`，用 Android 真机经 USB 调试验收。发布签名在 MR4c 前落实。官方节点的运营决定留在 MR6。[任务看板](../04-task-board.md) · [交接](../../HANDOFF.md) · [下轮任务书](../06-executor-prompts.md)

## 规划模型复审（2026-11-25）

结论：通过，F1 修复后提交。

规划方独立核对了以下几项：

- **新依赖。** 本机用 `npm view qrcode.react@4.2.0 dist.integrity` 查询 npm 官方，并重新计算 `$D/qr.tgz` 的 SHA-512。两者与锁文件三处一致。许可证为 ISC，除 React peer 外没有运行时依赖。
- **测试计数。** 逐份读取原始日志：
  - `fresh-mobile.log` 为 12/12。
  - `resume-packages.log` 各包合计 1750。
  - `resume-desktop.log` 和 `f1-desktop.log` 均为 210/210，`f1-focused.log` 为 11/11，`f1-electron-final.log` 为 1/1。
  - 最后修改的是 `settings-process.cjs`，晚于 `f1-typecheck.log`。lint 与 Electron 测试在它之后重跑，其余测试不加载该文件。
- **Docker 故障。** Docker Desktop 后端日志记录驱动在 11:35:10Z 报告 `docker state stopped`，随后由 supervisor 重启。原卷重启后 `/ready` 为 503，账本的存储打开校验失败，中继按设计拒绝准入。验收容器之外的容器未被操作。

代码审查要点：

- **认证类型。** 移动 RACP 只接受 `device` 和 `pairing` 两种认证。`pairing` 只能完成初始化并兑换一次，兑换后连接关闭。
- **兑换竞态。** `exchange` 在同一同步段内核对摘要和期限、写入 owner 并作废配对码，所以并发兑换只有一个成功。
- **设备名称。** 校验非空、不超过 80 个码点、不含控制字符。
- **管理入口。** 配对、权限上限和吊销的 IPC 只接受桌面主窗口的顶层页面。
- **吊销顺序。** 先持久写入吊销，再断开该设备的连接和事件视图，最后在准入锁后清理排队回合。启动时补完被中断的清理，派发前再次核对授权。
- **关闭访问。** 关闭后授权查询返回空，残留的手机排队回合在派发时被拒。
- **运行中回合。** 吊销不打断正在运行的手机回合，与安全规范第 527 行一致，桌面可手动停止。

不阻塞、留作后续：

1. **授权目录。** `MobileDeviceStore` 不自行创建 `mobile-relay/` 目录，依赖 `RelayVault` 构造时以 0700 创建。现有调用路径都先构造 vault，没有失败场景。今后单独使用时需要补建目录。
2. **中继日志。** 存储不可用时只返回 503/unready，日志里没有原因，这次排障只能读代码判断。列为中继改进，在 MR6 官方节点上线前完成。
3. **设置页轮询。** 设置页打开期间每秒查询一次状态，每次都读取授权文件。规模很小，可以接受。


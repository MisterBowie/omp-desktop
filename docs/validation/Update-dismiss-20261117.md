# 更新提示关闭后按版本保持（R29）验证记录

日期：2026-11-16 至 2026-11-17

## 来由

R27 对比上游时列为“需要单独设计”的第 2 项。用户 2026-11-16 选择先做这一项。

此前行为：更新提示的关闭按钮只写在组件内存里（`useState`），按“版本＋状态”记忆。同一版本一进入下一个阶段（比如下载完成）或应用重启，提示就再次出现；
应用内更新模式下，关掉提示后仍会继续下载，并在退出时安装。

上游提交：`1f51acd6`（#1317，持久化关闭的版本）和 `e356fb34`（关闭后取消下载、不在退出时安装）。本仓库的更新器已重写（361 行，上游 605 行），
没有“自动/手动”偏好、不读设置、没有持久化，补丁无法直接套用，按现有结构重新实现。

## 做法

- 新增 IPC `pi-desktop/updates/dismiss`（无参数，Main 关闭它当前提供的版本）和 `UpdateState.dismissed`。
- 关闭的版本存为 Host 应用设置键 `updateDismissedVersion`，只有 Main 写。新模块 `electron/main/update-dismissal.ts` 负责读写；
  `settings-ipc.ts` 在渲染进程的设置读写两侧都剥掉这个键。原因：渲染进程保存设置时会把上次读到的整份对象写回，
  如果它持有这个键，Main 刚写入的新记录会被旧值覆盖。host-core 的 `settings.set` 是顶层合并，单键写入不会动其他设置。
- host-core 校验该键只能是 `null` 或 1–128 字符的字符串。
- 更新器：
  - 首次检查前读出已存的关闭记录；读取失败（Host 还在启动）不拖住检查，下次检查重读。
  - `update-available` 时按版本设置 `autoDownload` / `autoInstallOnAppQuit`。electron-updater 6.8.9 在发出这个事件后才读取 `autoDownload`（`AppUpdater.doCheckForUpdates`），所以已关闭的版本不会再下载。
  - 关闭时取消进行中的下载（保存 `checkForUpdates` 返回的 `cancellationToken`），状态退回 `available`，并关掉退出时安装。
    退出时安装开关在退出那一刻才读（`BaseUpdater` 第 79 行、`MacUpdater` 第 248 行）。
  - 下载在关闭后仍然完成时，`update-downloaded` 先于交给平台安装程序发出（`MacUpdater` 第 219–224 行），在这里关掉开关就不会交出去。
  - 发现更新的版本时清除记录；写入串行，“清除”不会先于它要清除的“记录”落盘。
- 横幅：读到 `dismissed: true` 时不显示；点关闭时先在本地隐藏，再通知 Main。

与上游不同之处：

- 显式点击“检查更新”会清除关闭记录。上游保持关闭，但本仓库设置 → 信息的更新行没有“下载”按钮，照搬会让误关的版本在新版本发布前无法安装。
  定时检查仍遵守关闭。
- 关闭记录由 Main 独占、从渲染进程设置读写中剥离；上游没有处理“渲染进程写回旧值”的问题。

## 验证

环境：macOS arm64，Node v24.14.0，pnpm 10.34.5，Rust（工作区工具链），Electron 43.6.0（从本机缓存解压）。全部使用夹具，没有访问真实更新源。

红绿对照：把 `updater.ts`、`UpdateBanner.tsx`、`settings-ipc.ts`、`app-ipc.ts`、`api.ts` 临时换回 `main` 后运行新增测试，13 项失败，恢复后全部通过。

| 命令 | 结果 |
| --- | --- |
| `updater-controller.test.mjs`（新增 9 项，假更新源按 electron-updater 6.8 的事件时序：先发 `update-available` 再读 `autoDownload`，下载带取消令牌） | 14/14：下载中关闭会取消并不在退出时安装；重启后同版本不再下载；更新的版本清除关闭并恢复自动下载；显式检查清除关闭；关闭后才完成的下载不交给安装程序；通知模式按版本关闭；读取失败不阻塞并在下次重读；写入失败只记录不抛出；慢写入时“清除”排在“记录”之后 |
| `update-dismissal.test.mjs`（加载真实 `settings-ipc.ts`，Host 按顶层合并） | 6/6：渲染进程读不到该键；渲染进程带旧值保存后，Main 写入的新值仍在 |
| `update-banner-dismiss.test.mjs`（挂载横幅） | 3/3：关闭后隐藏并调用 `updatesDismiss`；Main 报告已关闭时不显示；更新的版本重新显示 |
| `cargo test -p host-core --locked update_dismissal_settings` | 2/2 |
| `auto-update.test.mjs`、`update-timeout.test.mjs`（既有，IPC 白名单加入 `updatesDismiss`） | 通过 |
| `pnpm build:js`、`pnpm typecheck`、`pnpm lint`、`pnpm docs:check`、`node scripts/check-architecture.mjs`、`cargo fmt --check`、`cargo clippy -p host-core --all-targets`、`git diff --check` | 全部 exit 0 |
| `cargo test -p host-core --locked`（全量） | 655 通过、0 失败 |

### 桌面全量

`node --test --test-concurrency=4 test/*.test.mjs`：3405 项，3334 通过、33 失败、38 跳过。

- 1 项是 `file-manager-theme-user-path`：新工作树还没解压 Electron 二进制。解压后单独重跑通过。
- 32 项在 16 个 OMP 文件里：工作树的两个子模块是空目录。临时链接到根检出同一 SHA 后重跑这 16 个文件：49 项，19 通过、30 失败，
  文件集合与数字都和 `main` 基线一致（30 项是 OMP 源码未安装依赖、启动器起不来）。随后恢复为空目录。

## 未验证与风险

- 打包后的真实升级旅程没有跑（需要签名构建和夹具更新源），`E2E-UPDATE-dismissed-version-stays-quiet` 标为草稿。
- macOS：关闭时如果下载已完成并交给了 Squirrel，系统仍会在下次启动时应用，无法撤回；下载中关闭可以取消。已写入规格与 ADR。
- `appDismissOnboarding` 先读最新设置再整体写回，与一次关闭写入恰好在这几毫秒内交错时，理论上会覆盖关闭记录。窗口极小，未改动。
- `download()`（显式下载）会清除关闭记录，但渲染层目前没有调用它的入口。

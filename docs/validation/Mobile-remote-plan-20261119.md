# R30 手机远程控制规划：证据（2026-11-19，2026-11-20 修订）

只改文档，不改代码，没有运行运行时测试。分支 `codex/mobile-remote-plan`，基线 `ef93f842`（与
`origin/main` 相同）。环境：macOS（Darwin 22.5.0），Node v24.14.0（`nvm use 24`）。

## 改动

- 新增 [08-mobile-remote-plan.md](../08-mobile-remote-plan.md)；2026-11-20 按方案 A 修订，增加参考实现对照、
  第一版范围和 MR0 执行说明。
- 新增 [ADR 0334](../../app/docs/adr/0334-mobile-remote-through-blind-relay.md)（Proposed），并加进
  `app/docs/adr/README.md` 索引；2026-11-20 改为 Noise NK 加设备令牌，手机只做控制和显示。
- 修订 [00-scope-and-decisions.md](../00-scope-and-decisions.md)：第 4 节加修订说明，新增 2026-11-19 用户决定，
  并补充 2026-11-20 决定。
- [04-task-board.md](../04-task-board.md)：新增 R30；R12 注明保留 `agent-host` 与 `racp`。
- [06-executor-prompts.md](../06-executor-prompts.md)：新增 MR0 执行说明。
- `HANDOFF.md`：新增 R30 条目和 2026-11-19、2026-11-20 用户决定。

## 核对的源码事实（本仓库）

| 事实 | 命令或位置 | 结果 |
| --- | --- | --- |
| RACP 操作数 | 统计 `app/packages/shared/src/racp.ts` 中 `RACP_OPERATIONS` 的键 | 40 |
| 桌面 IPC 通道数 | 统计 `app/packages/shared/src/protocol.ts` 中 `IPC.invoke` 与 `IPC.event` 的键 | 当时按源码行计为 240 + 24 = 264，漏了一个调用。2026-11-21 MR0 用 `Object.keys` 读取构建产物得 241 + 24 = 265，以此为准 |
| 渲染层直接使用桌面 API 的文件 | `grep -rlE "window\.piDesktop\|lib/api['\"]" app/apps/desktop/src` | 82（其中 77 个导入 `lib/api`，9 个使用 `window.piDesktop`，有重叠） |
| OMP 会话经 `agent-host` 排队与结束 | `app/apps/desktop/electron/main/bootstrap/omp-sessions.ts:83`、`:91` | 是 |
| `agent-host` 审批恢复读取 host-core 待审批表 | `agent-host-bridge.ts:234`（`listPendingToolRequests`） | 是。OMP 审批是否在这张表里**未验证**，列为 MR0 实测项 |
| 桌面审批走 OMP `select`/`confirm` 扩展弹窗 | `app/packages/omp-runtime/src/session/approval-protocol.ts` 文件头注释 | 是 |
| RACP 传输层可替换、设备令牌只存哈希 | ADR 0285 第 1、3 条；`app/packages/racp/src/auth.ts` | 是 |
| 项目不运营共享网关（D385） | 远程控制安全规范 §3.1、§8 | 是，由 ADR 0334 修订 |

## 参考实现核对（2026-11-20）

Paseo 源码以 `git clone --depth 1` 克隆到 `/tmp/paseo-ref-r30`（`getpaseo/paseo`、`getpaseo/paseo-relay`），
只读，没有安装依赖或运行。OMP Collab 读的是固定运行时子模块 `upstream/oh-my-pi`（`62bc57be`）。

| 事实 | 位置 | 结果 |
| --- | --- | --- |
| Paseo 的手机、命令行、桌面窗口用同一套 WebSocket 协议连 daemon | `paseo/docs/architecture.md` | 是 |
| Paseo 桌面窗口经本机 socket/命名管道连自带 daemon | `paseo/packages/desktop/src/daemon/local-transport.ts` | 是 |
| daemon 与代理工具的连接各用各的接口（Claude Agent SDK、Codex app-server 子进程、ACP） | `paseo/packages/server/package.json:110`、`providers/codex-app-server-agent.ts` | 是 |
| 默认中继 `relay.paseo.sh:443` | `paseo/packages/server/src/server/config.ts:39` | 是 |
| 配对链接内容（v2：serverId、daemon 公钥、中继地址、TLS、最低安全模式） | `paseo/packages/protocol/src/connection-offer.ts` | 是 |
| 加密为 `Noise_NK_25519_ChaChaPoly_SHA256` | `paseo/docs/relay-endpoint-security.md` | 是 |
| 推送直接调用 Expo 推送服务，内容为明文 | `paseo/packages/server/src/server/push/push-service.ts:24`、`websocket-server.ts` | 是 |
| 许可证 | 两个仓库的 `LICENSE` | Apache-2.0 |
| OMP Collab 只接在终端交互模式 | `upstream/oh-my-pi/packages/coding-agent/src/collab/host.ts:230`；`modes/rpc/` 无 collab 引用 | 是 |
| Collab 把 `select`/`editor` 请求转发给持完整链接的人 | `upstream/oh-my-pi/docs/collab.md`（Guest permission model） | 是 |
| Collab 正式中继不提供自建 | `upstream/oh-my-pi/docs/collab.md`（Self-hosting the relay） | 是 |

## 检查

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `node app/docs/scripts/check-docs.mjs` | 0 | `Verified 527 documentation pages.`，只有 5 条既有 ADR 缺少 Consequences 的提示，与本次改动无关 |
| `git diff --check` | 0 | 无输出 |
| 新增文件行尾空格检查（`grep -nE ' +$'`） | — | 无匹配 |
| 改动的根目录文档中的相对链接逐条检查是否存在 | — | 全部存在 |

## 未做

- 没有运行构建、单元测试或 E2E：本阶段没有改代码。
- 没有构建 VitePress（它会检查死链），根目录 `docs/` 不在 VitePress 范围内；根目录文档中的相对链接已逐条手动核对。

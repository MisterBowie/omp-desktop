# R30 / MR2 中继分支验证记录

**2026-11-23 验收通过，待用户复审。** 分支 `codex/mobile-remote-mr2` 的最终 Docker CI 退出 0，ExUnit 120/120，三项中继镜像 E2E、健康与就绪、真实容器重启计量均通过。11 月 22 日的记录保留首次验收的现场状态。

## 基线与协议差异

- 分支 HEAD 为 `c0ac0e733613566ab90c6c6f627891deaa4235b8`，MR1 为 `ce9361cab721cb0f12c5c5299cd3820adaed6f7d`。本次候选在工作树内，尚无独立提交。
- 上游 `getpaseo/paseo-relay@5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2` 的工作树干净。复制其 45 个受控条目，包括隐藏文件、CI 工作流、可执行位和 CLAUDE.md 符号链接。根工作树及参考仓库均无 CodeGraph 索引。两个参考子模块保持未初始化。
- 上游曾允许 v1、缺省 C、广播和替换现有对端。采用规划方允许的第一种做法，将原升级入口放入仅 Mix test 编译的测试适配器，保留上游回压、故障和集群测试。产品入口使用独立的准入判断和每个 C 一对的路由表，复用 Cowboy、Capacity、Writer 和发送屏障。产品反向测试见 `test/mobile/relay_e2e_test.exs`，运行状态见下表。
- MR1 规定换证和吊销效果，但未给出 HTTP 路径。为使 MR3 有可调用的接口，补齐同源 `POST /v1/installations/{installationId}/rotate` 和 `DELETE /v1/installations/{installationId}`，分别返回 200 和 204。管理请求携带当前安装 bearer。MR2 的单节点范围来自规划第 11 节；在中英文协议补充该交付边界，保留多节点整体要求。
- MR1 的“控制重连后 sync 匹配在线 C”与“控制离开释放所有槽位”共同要求新一代控制先收到空列表。原控制在任时，第二个控制升级得到 409。相同安装的流量与尝试次数跨控制代际保留。
- 15 秒从手机预留槽位时起算，即使手机未发消息也会到期。配对中的桌面数据腿复用该槽位。候选测试将时限缩到 1 秒。测试用的 12 字节窗与其他配置默认值均不代表官方运营额度。

## 11 月 22 日的镜像与依赖快照

Dockerfile 保留构建标签 `hexpm/elixir:1.20.2-erlang-29.0.2-debian-bookworm-20260623-slim`。Elixir 为 1.20.2，Docker 的 Erlang 为 29.0.2，上游 `.tool-versions` 为 29.0.3。11 月 22 日未取得容器内运行时版本读数。Docker Hub 的标签 API 返回以下 registry 元数据。[Docker Hub 标签](https://hub.docker.com/v2/namespaces/hexpm/repositories/elixir/tags/1.20.2-erlang-29.0.2-debian-bookworm-20260623-slim)

| 对象 | SHA-256 |
| --- | --- |
| 构建镜像的多平台 manifest list | `2f7018f129c268e439a4e4054d9487a85ad4c2f05141e9347a4442e8a4b3712c` |
| 构建镜像 linux/arm64/v8 manifest | `c2b628cf7846b2f05a9d49b0afccbb9311ee3265176464ee3f3d3acab9a6a10d` |
| 构建镜像 linux/amd64 manifest | `7a7a90875e073c773c0fbefa479470d4c6730e55374d3196a2819e81e2ba678e` |
| 本地 MR2 release 镜像 | **NOT RUN**，没有构建产物、image ID 或 digest |
| `mix.lock` | `7d20808bbaa1f9d873e7314334a4d07e5f2c97ee6aba98968f75ee407a909398`，与上游逐字节相同，新增持久层仅用 OTP |
| `LICENSE` | `04b6a26eaa3aad76b8966cc389f668319fa86c2b67b683c6728a1ea814d52369`，与上游逐字节相同 |

端点参考提交为 `1c479d7b3d651004279abf653c37453a9792f3c3`。密文样本来自 MR1 的项目 prologue 和固定 fixture 第一组参数。仓库内仅有公开握手和样本密文。手机认证记录长度为 179，SHA-256 为 `974e656fd9c3279da23cfe8cdc01dc144599ce45339f7fa515b65dc79f9e5eac`。

## 11 月 22 日的命令与实际结果

目录默认为本 worktree。Node 检查使用 `source "$HOME/.nvm/nvm.sh" && nvm use 24`，Node v24.14.0。获得 Docker 套接字访问权限后仍连不上服务端，未启动或安装任何运行时。

| 命令 | 退出码 | 观察 |
| --- | ---: | --- |
| `pwd`、`git status --short --branch`、`git log -3 --format='%h %H %s'` | 各 0 | 指定 worktree 和分支，起始工作树干净，HEAD 与 MR1 构成直接父子关系 |
| `git submodule status` | 0 | 两个固定参考子模块前缀均为 `-` |
| `git -C /tmp/paseo-ref-r30/relay rev-parse HEAD`、`status --short`、`ls-files` | 各 0 | 提交匹配、状态无输出、45 条 |
| `git -C /tmp/paseo-ref-r30/paseo rev-parse HEAD` | 0 | 与上述端点参考提交相同 |
| `python3 -`，按 `git ls-files -z` 逐条 `copy2(..., follow_symlinks=False)` | 0 | 复制 45 个条目至新目录 |
| `python3 -`，比较上游与候选的文件、可执行位、链接目标、锁文件、许可证及修改声明 | 0 | 45 个条目均可被根 Git 收录，13 个原文件有修改，每项均已登记，保留 32 个原样条目 |
| `python3 -`，用 MR1 独立向量脚本的握手和记录函数生成并复算测试夹具 | 0 | 两条公开握手逐字节匹配，双向记录离线解密匹配夹具，认证记录摘要匹配 MR1 |
| `DOCKER_CONTEXT=desktop-linux docker version`，沙箱内 | 1 | 套接字 `operation not permitted` |
| 同一条 `docker version`，批准访问后 | 1 | 客户端 20.10.17 / darwin-arm64，API 1.41，仅有 Client 区段，无法连接 `~/.docker/run/docker.sock` |
| `app/apps/relay/scripts/ci.sh`，批准访问后 | 1 | 第一条 `DOCKER_CONTEXT=desktop-linux docker version` 仍未取得 Server；构建、运行和镜像发布次数均为零 |
| `DOCKER_CONTEXT=desktop-linux docker manifest inspect --verbose hexpm/elixir:1.20.2-erlang-29.0.2-debian-bookworm-20260623-slim`，沙箱内 / 批准网络后 | 1 / 1 | 首次 DNS 失败，重试在 Docker Hub 的 token 请求遇到 EOF |
| `curl -L --fail --silent --show-error --max-time 12` 读取上表 Docker Hub 标签 API | 0 | 取得 registry manifest 元数据；本地拉取为 NOT RUN |
| `bash -n app/apps/relay/scripts/ci.sh`、`sh -n app/apps/relay/entrypoint.sh` | 各 0 | 两个 shell 脚本语法检查通过 |
| `cd app && pnpm docs:check`，使用 NVM 默认 pnpm 启动器 | 1 | 启动器获取项目锁定版本时 `fetch failed` |
| `cd app && node docs/scripts/check-locales.mjs`、`node docs/scripts/check-docs.mjs` | 各 0 | 82 对中英文规范、529 页文档，5 个既有 ADR 提示 |
| `cd app && PATH="$HOME/Library/pnpm/.tools/pnpm/10.34.5/bin:$PATH" pnpm docs:check` | 0 | 使用本机已有的项目锁定 pnpm 10.34.5，两项检查均通过 |
| 同一 PATH 下 `pnpm -r list --depth -1 --json`，断言项目路径 | 0 | 13 个 workspace 项目，包含桌面与 docs，relay 在列表之外 |
| `cd app && node scripts/check-architecture.mjs` | 0 | 1,668 个源文件，架构检查通过 |
| `git diff --check`，另检查新增文件 | 0 | 根工作树差异及待加入文件均无空白错误 |

## 2026-11-23 镜像来源与恢复

14:17:30（UTC+8）再次读取 Docker Hub 官方标签 API。规划方同日还直接从 `registry-1.docker.io` 核对了两个索引的 `Docker-Content-Digest`。浮动的 `debian:bookworm-slim` 本次按下表索引固定。[Debian 官方标签](https://hub.docker.com/v2/namespaces/library/repositories/debian/tags/bookworm-slim) · [Elixir 官方标签](https://hub.docker.com/v2/namespaces/hexpm/repositories/elixir/tags/1.20.2-erlang-29.0.2-debian-bookworm-20260623-slim)

| 镜像 | 索引 digest | linux/arm64 manifest digest |
| --- | --- | --- |
| Elixir | `sha256:2f7018f129c268e439a4e4054d9487a85ad4c2f05141e9347a4442e8a4b3712c` | `sha256:c2b628cf7846b2f05a9d49b0afccbb9311ee3265176464ee3f3d3acab9a6a10d` |
| Debian | `sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc` | `sha256:ec8534cda2cb30f29f44f23e135297af7a1496f2990fd8e4e84aa36b081a757a` |

`scripts/ci.sh` 首次运行的 `docker version` 退出 0，得到 Docker Desktop 4.11.1、Engine 20.10.17、API 1.41、linux/arm64；随后的 `docker pull hexpm/elixir:…` 退出 1（Docker Hub manifest 请求 EOF）。引擎从指定缓存 `mirror.gcr.io` 按同一索引拉取也退出 1（token 请求 EOF）。宿主机从同一缓存读到的索引 SHA-256 与官方一致。

经规划方批准使用的临时脚本为 `/private/tmp/omp-mr2-20261123.OoA2RD/read-cache.py`，SHA-256 为 `3210b22b43317400b6a905fdac1cf86949317e018c5eef22a32ca503ca60d827`。该脚本从 `mirror.gcr.io` 按 digest 取索引、平台 manifest、config 和各层，逐项检查 SHA-256 和描述符长度，并将各层解压后的 SHA-256 与 config 的 `rootfs.diff_ids` 比较。宿主机只处理归档，Elixir 与 Mix 运行在 Docker 内。

两张镜像的 linux/arm64 config ID 分别为 `sha256:e76b55bf6eb4213201b3eeb03b2aa0d2989006b21876cc54c6ac54420224df8a` 和 `sha256:5b6c2c6cbc90b6085e3f9b3086110b1eccedb643374137bfdcd1d2f5c78f6cd1`。临时目录 `/private/tmp/omp-mr2-20261123.OoA2RD` 下的 `python3 read-cache.py elixir`、`python3 read-cache.py debian` 最终各退出 0，Elixir 的一次超时重试仍取同一摘要。随后 `import-bases.sh elixir debian` 的每张镜像依次执行 `DOCKER_CONTEXT=desktop-linux docker load -i <name>.tar`、`docker tag omp-mr2-validated-<name>:20261123 <上游名称:标签>`、`docker image inspect <上游名称:标签>`，均退出 0。每条 Docker 调用都使用同一上下文。两个上游标签导入前均不存在。旧引擎加载归档后基础镜像的 RepoDigests 为空，表中索引和平台摘要来自经过校验的 registry 原始数据。Dockerfile 和 CI 使用上游名称。

## 11 月 23 日依赖审计和产品协议测试

| 核验 | 命令与退出码 | 结果 |
| --- | --- | --- |
| 旧锁 | `scripts/ci.sh` 1，容器内 `mix deps.get` 0，`mix hex.audit` 1 | EEF-CVE-2026-115701 影响 Cowboy 2.18.0 至 2.21.0 之前的 HTTP/1.1 请求处理路径，产品使用该协议。EEF-CVE-2026-113431 影响 cowlib 2.7.0 至 2.22.0 之前的 HTTP/2 头解码 |
| 修复版本 | 容器内 `mix deps.update cowboy` 0 | Cowboy 2.18.0 → 2.21.0，cowlib 2.19.0 → 2.22.0。Hex 首次求解同时选中 Ranch 2.4.0。Cowboy 包声明 Ranch `>= 1.8.0 and < 3.0.0`，最终锁和实测保留 2.2.1，其余五项也沿用上游版本 |
| 最终锁 | `mix deps.get` 0，再次执行 0，前后 `shasum -a 256 app/apps/relay/mix.lock` 各 0 | 两次摘要均为 `226bed857fe2f8394ee4cb47416c1c2ac7a5821d52de6125af3e84ab213079ee`。生成的锁文件无手工注释，修改说明见 UPSTREAM.md |
| 最终审计 | `mix hex.audit` 0 | 移除全部 ignore_advisories 后，Hex 报告无退役包、无安全公告 |
| 监听端口红绿 | `mix test test/mobile` 2（13/14），`mix test test/mobile/relay_e2e_test.exs:41` 0（1 项） | 原有 `protocols: [:http]` 已阻止 HTTP/2 前言（501），但 Cowboy 忽略 h2c 请求头，将请求交给 /health，返回 200。新增分发前检查后，h2c 返回 400、前言仍为 501。两条路径均无法进入 HPACK 解码。一次使用格式化前行号的过滤运行选中 0 项，未计作通过 |

两条 HIGH 的受影响范围和修复来自 Erlang Ecosystem Foundation CNA，Hex 上的平台正式发布与容器求解一致。[Cowboy 公告](https://cna.erlef.org/cves/CVE-2026-115701.html) · [cowlib 公告](https://cna.erlef.org/cves/CVE-2026-113431.html) · [Cowboy 发布](https://hex.pm/packages/cowboy/2.21.0) · [cowlib 发布](https://hex.pm/packages/cowlib/2.22.0)

| 上游原豁免 | 产品调用与处置 |
| --- | --- |
| CVE-2026-43969，LOW | `cow_cookie:cookie/1` 编码客户端请求 Cookie。中继只接收入站 HTTP，凭证检查读取 Authorization，产品和已锁定 Cowboy 服务端源码没有调用该编码器。2.21.0 修复，已移除豁免。[公告](https://cna.erlef.org/cves/CVE-2026-43969.html) |
| CVE-2026-43966，MEDIUM | `cow_http_struct_hd:escape_string/2` 用于结构化响应头编码。中继发送固定子协议、Cache-Control、Content-Type 和整形秒数的 Retry-After，未向该编码器传入用户字符串。2.22.0 修复，已移除豁免。[公告](https://cna.erlef.org/cves/CVE-2026-43966.html) |
| CVE-2026-43971，MEDIUM | `cow_link:link/1` 生成 Link 响应头。中继没有输出 Link 的处理器，WebSocket 数据腿只写帧。2.20.0 修复，已移除豁免。[公告](https://cna.erlef.org/cves/CVE-2026-43971.html) |

## 上游回压用例的失败定位

`ci-fixed-lock.log` 的种子为 914203。格式、审计、测试环境 warnings-as-errors 编译和依赖锁检查均退出 0。全套 `mix test` 返回 2，116/120 通过，三个 MR2 场景与 HTTP/2 反向用例在该套件中均通过。四个红例均通过仅测试可用的 UpstreamSocket 连接。该状态没有 Ledger，Writer 走普通帧分支。它们发起普通 HTTP/1.1 WebSocket 升级，产品 h2c 拒绝分支同样不参与。以下记录先于采纳任何上游测试夹具改动。隔离对照将干净的原提交归档复制到同一容器的 /tmp/pinned，使用相同的安全依赖锁，独立编译上游应用和测试。

| 原用例 | 失败点与需核对的环境条件 | 必须保留的观察 |
| --- | --- | --- |
| unread control socket | 慢端读到 TCP 关闭，未读到预期的 1013。原夹具先串行建立 1,000 个连接，再并发建立 100 个连接，最后才读有 1 秒 TCP 发送期限的控制连接。HTTP 101 也早于 Owner 附着 | 仍须看到 Writer 的 1013 Slow consumer、全部连接及最终零占用 |
| suspended source reads | 反向正文已准确抵达，健康 WebSockex 客户端在清理时未在 5 秒内结束。另一腿一直在发大帧，原夹具先直接断其 TCP 再关闭健康端 | 保留真实回压、两个方向的正文、同样的期限和关闭后的容量核对 |
| strict node byte budget | 4 条最大消息占满加权预算、第 5 条 1013 拒绝均已观测。等待健康端返回完整消息的 SHA-256 时超出 30 秒。夹具同时发送 4 条近 32 MiB 的消息，测试监听器默认发送缓冲仅 1 KiB | 相同字节边界、相同第 5 条关闭码、4 条完整消息的长度与摘要，及归零 |
| unread fanout with healthy order | 8 条 8 MiB 顺序消息的健康端接收未在 45 秒总期限内完成。健康端和故意不读的端共享测试监听器的 1 KiB 发送缓冲 | 保留逐帧字节和顺序、慢端驱逐计数、0.5 秒 Writer 和 1 秒 TCP 期限、幸存端继续工作及归零 |

相同依赖的原版对照在这台 Docker Desktop（5 核、约 8 GB，BEAM 4 个调度器、100,000 个文件描述符）执行 `mix test test/relay_backpressure_test.exs:186:223:485:1018 --seed 914203`，退出 2，2/4 通过。控制测试实际得 1012 Session expired，且预算测试同样卡在健康端的 30 秒摘要断言。全双工、顺序测试在此定向运行通过，单次对照不足以归因于硬件。按 (b) 排查测试中各端的缓冲和握手先后，只采用能保留原有行为断言和期限的修正。若发现产品语义回归则按 (a) 修复实现。


### 同容器、同种子三组对照

三个目录互相独立。A 从上游归档解包，含原始 mix.lock。B 同样使用上游归档，替换为最终安全锁。C 使用 MR2 代码和最终锁，并从 A 复制原样测试文件。Elixir 1.20.2、ERTS 17.0.2、ERL_FLAGS=+S 4:4、网络、VM 和文件描述符上限相同。旧依赖只在临时容器内供对照。每组都执行 `mix test test/relay_backpressure_test.exs:186:223:485:1018 --seed 914203`。测试数包含这四项，另外 37 项被该定向命令过滤。

| 原用例 | A 上游代码＋原锁 | B 上游代码＋新锁 | C MR2＋新锁 | 同种子单项复跑与归因 |
| --- | --- | --- | --- | --- |
| 慢控制端 | 通过 | 1012 | 1012 | 单跑原行 485 各三次。A 的结果依次是 TCP 提前关闭、通过、1012。B 是通过、通过、1012。C 是通过、TCP 提前关闭、1012。两种旧夹具时序故障在原依赖均重现，归 (b)。Cowboy 2.21 的 HTTP/1.1 变更在处理请求期间遇到额外流水线数据时暂停输入，此处每条 TCP 连接只送一个升级请求。三版均先发 HTTP 101 再执行 websocket_init，1012 来自中继初始化分支 |
| 全双工 | 通过 | 通过 | 通过 | C 全套的红例发生在反向正文已收到之后的关闭阶段。调整健康端的关闭先后，使其在原路由仍存活时完成同一握手，归 (b) |
| 最大消息 | 摘要超时 | 摘要超时 | 摘要超时 | 4 条近 32 MiB 消息同时送到 WebSockex。三组均通过了达到加权预算和拒绝第 5 条的断言，但 30 秒内未收到 4 个完整摘要。仅调大发送缓冲后仍失败。候选让 4 个真实 TCP 读端各自接收完整 WebSocket 二进制帧，并计算长度与 SHA-256，归 (b) |
| 健康端顺序 | 通过 | 通过 | 45 秒超时 | 首轮仅 C 出现，继续按 (a) 跟踪。独立单跑原行 1018 时三组全部通过，含框架开销的总时长依次为 44.9、45.6、45.3 秒。原用例比对 8 条各 8 MiB 的 WS 帧并追踪慢端逐出，不访问 /health。工作树保留上游测试体、顺序、1 KiB 发送缓冲及 45 秒期限 |
| 通过数 / 退出码 | 3/4，2 | 2/4，2 | 1/4，2 | 单项通过退出 0，断言或超时失败退出 2 |

### 修改前后的断言

| 用例或读端 | 修改前 | 修改后 |
| --- | --- | --- |
| 慢控制端 | 建立 1,000 个连接和 100 个并发连接后读取 1013 Slow consumer，再检查活动连接归零 | 同一连接波次、关闭码、理由及归零。先等控制已附着，独立读端在 Writer 实际记录慢端驱逐后立即读取关闭帧 |
| 全双工 | 先验证 8 MiB 正向、反向正文及持续回压，然后关闭原始 TCP 和受管客户端，检查回压与预留归零 | 相同载荷、顺序和回压观察。健康端先在仍然在线的路由上完成同一个最多 5 秒的关闭握手。测试模拟健康接收端时发送缓冲为 256 KiB，不读端仍以实际回压计数证明已阻塞 |
| 最大消息 | 第 5 个源在预留上限得到 1013。校验 4 个 WebSockex 回调的长度、SHA-256 和最终零占用 | 同一阈值、恰好 4 个最大完整二进制帧、同样的长度及 SHA-256、30 秒等待和零占用。128 MiB 数据由 4 个并行的真实套接字接收。TCP 上先读完 HTTP 头，再按 WS 帧长度读取 |
| 节点内存压力 HTTP 拒绝 | 同时断言 HTTP 503 和正文 Relay memory pressure | 两条原断言都保留。第一次按行读头的夹具漏读 HTTP 正文，导致第二轮全套 119/120。读端现按 Content-Length 读足非升级响应正文，101 后的帧仍留在套接字 |
| 健康端顺序 | 前向 8 帧逐字节比对、慢端逐出 1、健康端继续收到末帧并归零 | 使用相同测试体；试验中过的一次 256 KiB 缓冲未作为该项最终验收证据 |

第三轮全套 `ci-wire.log` 保留了上游健康端顺序用例，四个回压用例及 HTTP 503 正文断言均通过。唯一失败发生于 ListenerTest 故障注入后的下一项测试。新的 Capacity 已经注册，Ranch 尚未将监听端口写入 ETS，立即取端口抛出 ArgumentError。原水位变更测试校验替代 Capacity 已放开准入；现额外断言替代 Ranch 已注册端口，再结束这次故障注入。原计量和终止断言均保留。

## 最终容器验收

2026-11-23 在指定 worktree 执行 `app/apps/relay/scripts/ci.sh`，退出 **0**。Elixir 1.20.2、OTP 29 / ERTS 17.0.2、Hex 2.7.0，linux/arm64。全套 ExUnit 种子 **577713**，**120/120**，228.0 秒。原有 106 项回归均参加，MR2 新增 14 项。容器环境内的测试与生产编译均使用 `--warnings-as-errors`。第三方 syn / WebSockex 编译时发出弃用提示。release RPC 辅助 VM 有 latin1 文件名编码提示，其探针退出 0。

| 边界 | 观测结果 |
| --- | --- |
| 真实产品路由 | v1、缺省版本、错/缺子协议、重复 ID、额外控制与数据腿均在升级前拒绝。错安装返回 401，重复腿返回 409，原先两对仍能双向交换各自的字节。产品镜像没有 UpstreamSocket BEAM，镜像内保留 LICENSE |
| 官方与自建两套配置 | 同一镜像，各运行 2 项路由与协议拒绝测试、1 项内容盲性测试。每侧 WS 边界比对两条公开握手和两条固定密文，确认进出正文与摘要。候选日志扫描同时要求能检出 HTTP 101 和已触发的运行时错误类别，并检查安装 bearer 与 3 个标记均未出现。两套配置各重启后再次探测 health、ready 和 metrics |
| 配额 | 镜像执行 1 项 quota E2E。12 字节、10 秒固定 UTC 窗、2 个槽和 1 个待握手槽。并发准入只有 1 个待握手成功，超时回收；双向已用 9 字节时，4 字节整条拒绝，另一个安装仍可发送，原安装跨窗恢复 |
| 单节点重启 | 独立镜像配置在同一长 UTC 窗内用满 12 字节，重启前再申请得 429。真实 `docker restart` 后持原 bearer 可收到空 sync，新手机仍得 429 和 Retry-After。两次独立驱动均退出 0 |
| release | 运行器中构建并启动 prod release，以及独立 release 镜像。所有探针核对 /health、/ready 的 JSON 正文及指标 paseo_relay_ready=1 |
| 构建与测试记录 | `ci-listener.log` 先完成一轮 120/120 与镜像验收（种子 902515）。随后 `ci-final.log` 得 119/120，RouterIntegrationTest 的原始 TCP 读一次可同时读走 101 与首帧 sync，第二次读超时。改用共用的边界读取器，原 2 秒、帧数、字节数和活动会话断言均保留。`ci-verified.log` 在 Hex registry 连接关闭时于 deps.get 退出 1；同一来源的最终重试 `ci-acceptance.log` 全部通过 |

<details>
<summary>最终 CI 的逐条命令与退出码</summary>

以下为实际命令记录，方括号内为退出码。`d` 展开为 `DOCKER_CONTEXT=desktop-linux docker`，`mix_in` 展开为 `d exec -w /work omp-mr2-tmpjuvfa3e8-build`。`ops` 含三个 HTTP 探针，`check_logs` 检查该容器的日志。容器、网络和镜像临时名称保留本次实值。

```text
[0] d version
[0] d image inspect --format \{\{.Id\}\}\ \{\{json\ .RepoDigests\}\} hexpm/elixir:1.20.2-erlang-29.0.2-debian-bookworm-20260623-slim
[0] d build --target toolchain -t omp-relay-toolchain:omp-mr2-tmpjuvfa3e8 .
[0] d network create omp-mr2-tmpjuvfa3e8-net
[0] d run -d --name omp-mr2-tmpjuvfa3e8-build --network omp-mr2-tmpjuvfa3e8-net --ulimit nofile=100000:100000 -e ERL_FLAGS=+S\ 4:4 -e ERL_CRASH_DUMP=/dev/null -p 127.0.0.1::4400 omp-relay-toolchain:omp-mr2-tmpjuvfa3e8 sleep infinity
[0] d cp .formatter.exs omp-mr2-tmpjuvfa3e8-build:/work/
[0] d cp mix.exs omp-mr2-tmpjuvfa3e8-build:/work/
[0] d cp mix.lock omp-mr2-tmpjuvfa3e8-build:/work/
[0] d cp config omp-mr2-tmpjuvfa3e8-build:/work/
[0] d cp lib omp-mr2-tmpjuvfa3e8-build:/work/
[0] d cp test omp-mr2-tmpjuvfa3e8-build:/work/
[0] mix_in elixir --version
[0] mix_in mix deps.get
[0] mix_in mix hex.audit
[0] mix_in mix format --check-formatted
[0] mix_in env MIX_ENV=test mix compile --warnings-as-errors
[0] mix_in mix deps.unlock --check-unused
[0] mix_in mix test
[0] mix_in env MIX_ENV=prod mix compile --warnings-as-errors
[0] mix_in env MIX_ENV=prod mix release --overwrite
[0] d exec -d -e PASEO_RELAY_HOST=0.0.0.0 -e PASEO_RELAY_PORT=4400 -e OMP_RELAY_STORE_DIR=/tmp/relay-ci-store omp-mr2-tmpjuvfa3e8-build /work/_build/prod/rel/paseo_relay/bin/paseo_relay start
[0] ops omp-mr2-tmpjuvfa3e8-build 4400
[0] d buildx build --load --metadata-file /var/folders/sy/dfvmk27d1hdbrm5h8p4qwm3m0000gn/T/tmp.jUVFa3e8/release.json -t omp-relay:omp-mr2-tmpjuvfa3e8 .
[0] awk -F\" /\"containerimage.digest\"/\ \{print\ \"Buildx\ local\ export\ digest\ \"\ \$4\;\ found=1\}\ END\ \{exit\ \!found\} /var/folders/sy/dfvmk27d1hdbrm5h8p4qwm3m0000gn/T/tmp.jUVFa3e8/release.json
[0] d image inspect --format \{\{.Id\}\}\ \{\{json\ .RepoDigests\}\} omp-relay:omp-mr2-tmpjuvfa3e8
[0] d image inspect --format \{\{.Id\}\}\ \{\{json\ .RepoDigests\}\} debian:bookworm-slim
[0] d run -d --name omp-mr2-tmpjuvfa3e8-official --network omp-mr2-tmpjuvfa3e8-net --ulimit nofile=100000:100000 -p 127.0.0.1::4000 -e ERL_FLAGS=+S\ 2:2 -e OMP_RELAY_SLOTS=2 -e OMP_RELAY_PENDING=1 -e OMP_RELAY_ATTACH_MS=1000 -e OMP_RELAY_WINDOW_BYTES=65536 -e OMP_RELAY_WINDOW_SECONDS=86400 -e PASEO_RELAY_OWNERSHIP_TARGET=official omp-relay:omp-mr2-tmpjuvfa3e8
[0] ops omp-mr2-tmpjuvfa3e8-official 4000
[0] d exec omp-mr2-tmpjuvfa3e8-official test \! -e /app/lib/paseo_relay-0.1.0/ebin/Elixir.PaseoRelay.UpstreamSocket.beam
[0] d exec omp-mr2-tmpjuvfa3e8-official test -s /usr/share/doc/omp-relay/LICENSE
[0] d exec -w /work -e OMP_RELAY_CANDIDATE_HOST=omp-mr2-tmpjuvfa3e8-official -e OMP_RELAY_CANDIDATE_PORT=4000 -e OMP_RELAY_MARKER_FILE=/tmp/mr2-test-markers omp-mr2-tmpjuvfa3e8-build mix test --no-start --only scenario:route test/mobile/relay_e2e_test.exs
[0] d exec -w /work -e OMP_RELAY_CANDIDATE_HOST=omp-mr2-tmpjuvfa3e8-official -e OMP_RELAY_CANDIDATE_PORT=4000 -e OMP_RELAY_MARKER_FILE=/tmp/mr2-test-markers omp-mr2-tmpjuvfa3e8-build mix test --no-start --only scenario:blindness test/mobile/relay_e2e_test.exs
[0] d exec omp-mr2-tmpjuvfa3e8-official /app/bin/paseo_relay rpc :logger.error\(\"fixture-racp-content-only\"\)
[0] check_logs
[0] d restart omp-mr2-tmpjuvfa3e8-official
[0] ops omp-mr2-tmpjuvfa3e8-official 4000
[0] d run -d --name omp-mr2-tmpjuvfa3e8-self-hosted --network omp-mr2-tmpjuvfa3e8-net --ulimit nofile=100000:100000 -p 127.0.0.1::4000 -e ERL_FLAGS=+S\ 2:2 -e OMP_RELAY_SLOTS=2 -e OMP_RELAY_PENDING=1 -e OMP_RELAY_ATTACH_MS=1000 -e OMP_RELAY_WINDOW_BYTES=32768 -e OMP_RELAY_WINDOW_SECONDS=86400 -e PASEO_RELAY_OWNERSHIP_TARGET=self-hosted omp-relay:omp-mr2-tmpjuvfa3e8
[0] ops omp-mr2-tmpjuvfa3e8-self-hosted 4000
[0] d exec omp-mr2-tmpjuvfa3e8-self-hosted test \! -e /app/lib/paseo_relay-0.1.0/ebin/Elixir.PaseoRelay.UpstreamSocket.beam
[0] d exec omp-mr2-tmpjuvfa3e8-self-hosted test -s /usr/share/doc/omp-relay/LICENSE
[0] d exec -w /work -e OMP_RELAY_CANDIDATE_HOST=omp-mr2-tmpjuvfa3e8-self-hosted -e OMP_RELAY_CANDIDATE_PORT=4000 -e OMP_RELAY_MARKER_FILE=/tmp/mr2-test-markers omp-mr2-tmpjuvfa3e8-build mix test --no-start --only scenario:route test/mobile/relay_e2e_test.exs
[0] d exec -w /work -e OMP_RELAY_CANDIDATE_HOST=omp-mr2-tmpjuvfa3e8-self-hosted -e OMP_RELAY_CANDIDATE_PORT=4000 -e OMP_RELAY_MARKER_FILE=/tmp/mr2-test-markers omp-mr2-tmpjuvfa3e8-build mix test --no-start --only scenario:blindness test/mobile/relay_e2e_test.exs
[0] d exec omp-mr2-tmpjuvfa3e8-self-hosted /app/bin/paseo_relay rpc :logger.error\(\"fixture-racp-content-only\"\)
[0] check_logs
[0] d restart omp-mr2-tmpjuvfa3e8-self-hosted
[0] ops omp-mr2-tmpjuvfa3e8-self-hosted 4000
[0] d run -d --name omp-mr2-tmpjuvfa3e8-quota --network omp-mr2-tmpjuvfa3e8-net --ulimit nofile=100000:100000 -p 127.0.0.1::4000 -e ERL_FLAGS=+S\ 2:2 -e OMP_RELAY_SLOTS=2 -e OMP_RELAY_PENDING=1 -e OMP_RELAY_ATTACH_MS=1000 -e OMP_RELAY_WINDOW_BYTES=12 -e OMP_RELAY_WINDOW_SECONDS=10 -e PASEO_RELAY_OWNERSHIP_TARGET=quota omp-relay:omp-mr2-tmpjuvfa3e8
[0] ops omp-mr2-tmpjuvfa3e8-quota 4000
[0] d exec -w /work -e OMP_RELAY_CANDIDATE_HOST=omp-mr2-tmpjuvfa3e8-quota -e OMP_RELAY_CANDIDATE_PORT=4000 -e OMP_RELAY_MARKER_FILE=/tmp/mr2-test-markers omp-mr2-tmpjuvfa3e8-build mix test --no-start --only scenario:quota test/mobile/relay_e2e_test.exs
[0] d run -d --name omp-mr2-tmpjuvfa3e8-persistence --network omp-mr2-tmpjuvfa3e8-net --ulimit nofile=100000:100000 -p 127.0.0.1::4000 -e ERL_FLAGS=+S\ 2:2 -e OMP_RELAY_SLOTS=2 -e OMP_RELAY_PENDING=1 -e OMP_RELAY_ATTACH_MS=1000 -e OMP_RELAY_WINDOW_BYTES=12 -e OMP_RELAY_WINDOW_SECONDS=2000000000 -e PASEO_RELAY_OWNERSHIP_TARGET=persistence omp-relay:omp-mr2-tmpjuvfa3e8
[0] ops omp-mr2-tmpjuvfa3e8-persistence 4000
[0] d exec -w /work -e MIX_ENV=test -e OMP_RELAY_CANDIDATE_HOST=omp-mr2-tmpjuvfa3e8-persistence omp-mr2-tmpjuvfa3e8-build sh -ec umask\ 077\;\ exec\ mix\ run\ --no-start\ test/mobile/restart_probe.exs\ \"\$1\" _ before
[0] d restart omp-mr2-tmpjuvfa3e8-persistence
[0] ops omp-mr2-tmpjuvfa3e8-persistence 4000
[0] d exec -w /work -e MIX_ENV=test -e OMP_RELAY_CANDIDATE_HOST=omp-mr2-tmpjuvfa3e8-persistence omp-mr2-tmpjuvfa3e8-build sh -ec umask\ 077\;\ exec\ mix\ run\ --no-start\ test/mobile/restart_probe.exs\ \"\$1\" _ after
```

</details>

原始脱敏日志 `/private/tmp/omp-mr2-20261123.OoA2RD/ci-acceptance.log`，SHA-256 为 `fb6560591cc66a71e7ea1f869e3fe23de4df835e9fd45fc15afb44eea1e26d99`。最终 CI 逐项记录 55 条，均退出 0。

## 本地交付镜像与摘要

`omp-relay:mr2-dev` 是本机保留的 linux/arm64 镜像。`docker image inspect` 的 ID 与最终 CI 在两套产品配置、配额配置和重启配置上实际运行的 ID 完全相同。Docker Desktop 4.11.1 / Engine 20.10.17 的经典镜像存储在本地加载时返回空 RepoDigests。Buildx 0.8.2 的本地导出元数据在这次构建中返回 config ID；CI 已将该行标为 Buildx local export digest。

| 制品 | SHA-256 |
| --- | --- |
| 本机 Docker image ID / config | `sha256:760331fe68edca27b5272287733cfed897ca73a2dd352792da561d139bbaba9b` |
| Docker schema 2 manifest，引用上述原始 config | `sha256:496011e90621fb224c18033ff9ec9fae216d41847a43a29df165aa523b52ec91` |
| OCI 归档内 linux/arm64 manifest | `sha256:8365e2546492ae713d657f8c74ba5cc36b8a7bee3952b8d69c2a09ede407fe85` |
| OCI config | `sha256:bfa2d34e92c33e9bf5fc2fa1bd1f4c3e735df5caf918ab3be549d87687d8341b` |
| 离线文件 export-final/omp-relay-mr2.oci.tar | `e7641993f30752e0fb7111c59e6f2eeaaaa74c7c385f8008d9d4b86315d389f3` |

- `export-final.sh <CI image ID>` 在本机重新打标签，检查实际 ID，再执行 `DOCKER_CONTEXT=desktop-linux docker image save`。临时 Debian 容器从官方软件源安装 Skopeo 1.9.3，直接在本地归档间复制。首次安装有一个包返回 HTTP 502，退出 100；对同一源重试退出 0。
- `skopeo copy docker-archive:/input.tar oci-archive:/out/omp-relay-mr2.oci.tar:mr2-dev` 与 `skopeo inspect --raw` 各退出 0。Skopeo 转为 OCI 时省略了空的 Docker 专用 OnBuild 字段。两种 config 的执行配置、架构、历史和 rootfs 已核对。
- 初次 schema 2 目录导出的层为原始 tar、描述符却声明 gzip，独立校验因不匹配退出 1。改为 `skopeo copy --dest-compress --format v2s2 docker-archive:/input.tar dir:/out/schema2-compressed`，退出 0。对最终两个 manifest、config 和全部 6 层执行 `python3 check-artifact.py`，退出 0，每个压缩层的摘要、长度和解压后 diff_id 均匹配。上述 digest 属于本地制品。
- 脚本和产物位于 `/private/tmp/omp-mr2-20261123.OoA2RD`。CI、导出及清理命令仅连接 desktop-linux。CI 自动移除各次测试容器、匿名数据卷、网络和运行用的临时标签。`cleanup-owned.sh` 退出 0，删除本轮独立调试容器、其匿名卷与两个有创建记录的导入别名。保留本地交付镜像、两个已验证的官方基础标签及证据归档。

## 仓库验收与交接

- `cd app && pnpm docs:check` 退出 0。NVM Node 24.14.0，pnpm 10.34.5，82 对中英文规范、529 页文档，5 个既有 ADR 提示。
- `cd app && node scripts/check-architecture.mjs` 退出 0，共检查 1,668 个源文件。`pnpm -r list --depth -1 --json` 及路径断言退出 0，共 13 个 workspace 项目，relay 在工作区之外。
- 根目录 `git diff --check` 退出 0。逐文件检查新增文件空白、脚本语法、上游来源和权限。45 个受控条目完整，18 个修改、27 个原样。逐个比对修改清单和声明，mix.lock 按规划方要求保持生成格式。许可证及链接保留。
- 中继代码负责安装凭证、路由和计量。桌面及手机持有端到端密钥和操作授权。单节点 DETS、限流设置、多节点共享存储和 owner fencing 的设计见[中继说明](../../app/apps/relay/README.md)。改动记录见[上游清单](../../app/apps/relay/UPSTREAM.md)。
- 待用户复审后进入 **R30 / MR3 桌面接入与配对**，使用 MR1 的 wire/Noise 向量、MR2 的本地验收镜像和安装凭证接口。分支为未提交候选。多节点共享额度和跨节点故障转移为设计项，区域正式额度留给 MR6。健康端顺序测试在本机接近原 45 秒期限，最终全套使用原始测试体通过，单项重复也未显示稳定的 MR2 顺序回归。

## 规划模型复审（2026-11-23）

由规划模型复审，未重跑容器验收。

- **核对过的内容**：`UPSTREAM.md` 的来源、锁文件 SHA-256 与逐文件修改原因；安装凭证用 `:crypto.strong_rand_bytes(32)` 生成，只存 SHA-256，比对用 `:crypto.hash_equals`；来源地址哈希后存储；轮换使旧凭证失效且保留已用额度，吊销会断开该安装的连接；`Store` 拒绝修复损坏的数据库并在每次读写前核对 inode，存储不可用时一律拒绝。两条 HIGH 公告按 OSV 记录核对（cowlib 2.22.0、cowboy 2.21.0 修复）。两个基础镜像的 index digest 由规划模型直接向 `registry-1.docker.io` 查询，结果与锁定值一致。四个回压用例保留了关闭码、理由、字节边界、摘要和期限，三组对照的归因与原始日志一致。
- **复审发现（不阻断 MR3，须在 MR6 之前解决）**：所有安装的每一条数据消息都要经过同一个 Ledger 进程扣账，`handoff` 时执行一次 `:dets.insert` 和 `:dets.sync`；准入限流计数也在每次请求时同步落盘。功能上正确，但整个节点的吞吐受这一个进程和每条消息一次落盘限制。代理流式输出时小消息很多，官方中继在线用户增多后会先在这里饱和，也可能被人用大量小消息拖慢整个节点。建议改为按块预扣（先持久记一整块额度，内存里逐条消耗，崩溃时整块按已用计，额度不会因重启被重置），并按安装分片 Ledger；加一项吞吐基准，作为 MR6 的验收项。
- **网络**：本机 Docker 引擎访问 Docker Hub 与 `mirror.gcr.io` 均出现 EOF，容器访问 `repo.hex.pm` 也曾中断。MR6 部署与自建用户需要安排镜像和依赖的分发方式。
- **本地遗留**：`/private/tmp/omp-mr2-20261123.OoA2RD` 约 600 MB 临时文件（基础镜像包、导出结果、CI 日志与本轮脚本）；Docker Desktop 中保留 `omp-relay:mr2-dev` 和两个导入的基础镜像。
- **复审后重跑**：`check-locales.mjs` 退出 0（82 对），`check-docs.mjs` 退出 0（529 页），`app/scripts/check-architecture.mjs` 退出 0，`git diff --check` 退出 0；待提交文件中没有构建产物、依赖目录、额度数据库或日志，新文件无行尾空格，未发现形似真实设备令牌的字符串。

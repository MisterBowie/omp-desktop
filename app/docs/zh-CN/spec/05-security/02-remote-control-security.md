# 远程 Agent 控制安全规格

- 状态：目标规格，属于 MVP 之后
- 决策：D373 / ADR 0205，经 D374 与 D375 修订
- 英文源规格：[英文源规格](/spec/05-security/02-remote-control-security)

## 1. 安全目标

远程控制必须提供身份认证、会话级授权、TLS、撤销、审计、资源上限、
无重放保证，以及远程权限上限，使远程 controller 无法把会话变成无人值守
执行。prompt、tool result、附件和模型输出均是不可信数据，不能凭自身内容
提升权限。

```text
Remote Client ── HTTPS/WSS ── Gateway
                                  │ outbound mTLS Host link
                                  ▼
                             Agent Host
                             ├── pi sidecar
                             └── Rust host-core
```

## 2. 信任区

R30 的手机和桌面都主动以 WSS 连接所选官方或自建中继。两段 TLS 在中继终止，
Noise 只在内置手机 App 和桌面终止。中继能观察对端地址、路由编号、用于计量的
匿名安装标识、公开握手信息、大小和时序。桌面负责设备认证、操作过滤、工具策略和
会话审计。运营方没有 RACP 角色。上图描绘的是单独的 Gateway 拓扑。[手机线协议](/zh-CN/spec/03-runtime/23-mobile-remote-relay)

| Zone | Trust assumption | Required boundary |
|---|---|---|
| Remote Client | 已认证但 UI 和 prompt 不可信 | 有范围的 session 或 bearer 凭据，不默认给 secret 权限 |
| Gateway | 用户自托管的中继，暴露在网络边界 | auth、授权、限流、审计、仅瞬态缓冲，不访问 raw host RPC |
| Agent Host | 工作区旁的本地权威 | mTLS/device identity、签名 route context、Host policy、远程权限上限 |
| Node sidecar | Agent runtime，不拥有 policy | Main/Host proxy allowlist |
| Rust host-core | 工作区、存储、工具、权限、secret 权威 | 仅 stdio，无公网监听 |

```ts
type HostRouteContext = { tenantId: string; hostId: string; subject: string; clientConnectionId: string; sessionScopes: string[]; roles: string[]; expiresAt: string }
```

## 3. 身份、授权与边界

D385 将 Gateway 的控制身份限定在用户自己的 Host。链路中没有项目方运营的身份或账号服务，
客户端持有的唯一凭据是用户自己的 Host 在配对时签发的设备 token；Gateway 若由用户
自托管，也只以这些 Host 签发的设备凭据准入，并在路由前校验其 Host id、有效期与撤销
状态。OIDC 联合与 pi-backend 账号服务不在远程控制范围内，该模型中不存在 refresh token。
浏览器无法在 WebSocket/EventSource 上设置请求头，因此 Gateway 提供两种认证
profile：非浏览器客户端用 `Authorization` 头（header profile）；浏览器客户端用
HttpOnly、Secure、SameSite cookie + 按租户的 Origin 白名单 + 每次 mutation 的
CSRF token（cookie profile），也可改用带头部认证的 `fetch` 流式读取。两种
profile 都禁止把 token 放进 URL。Gateway 与 cookie profile 属于不排期的
Gateway 与浏览器里程碑（D375）；首个远程拓扑使用 header profile，设备 token
来自 SSH 引导配对。Host 通过出站 mTLS Host link 连接 Gateway，link 只认证
Gateway，用户权限只来自每个逻辑连接的签名 route context；一次性 enrollment
credential 必须短期、单次使用。

签名 route context 只用于 Gateway。手机入口拒绝中继提供的用户身份、角色、
会话范围及审批决定。

SSH 引导配对（首个远程拓扑）：桌面经用户自己的 SSH 会话在远端启动 `pi-host`，
SSH 登录已证明对该机器的 shell 访问，配对只是把一个桌面设备绑定到它启动的
Host。配对 token 由 Host 启动时生成，单次使用，在引导窗口内过期，只经 SSH 通道
传递，绝不写入可读文件或 URL；桌面在转发的 loopback 端口上用它一次性换取设备
token 并存入安全存储，Host 把该设备记为 `owner`。Host 只绑定 loopback，只接受
loopback 对端出示的设备 token；非 loopback 绑定要求 TLS 与同样的设备 token。引导脚本经 SSH 上传后，从 GitHub
Releases 下载与桌面同版本、对应远端平台的 `pi-host` 包，校验随发布公布的 SHA-256 后
安装到用户主目录；桌面自身从不上传可执行字节。首版无法引导没有 GitHub 出网能力的
机器。
在 Host 上撤销设备 token 或在桌面移除该 Host 即结束配对，重新配对需要重新
经 SSH 引导。远端 Host 的 provider 配置由引导步骤经 SSH 通道写入为 Host 本地
配置，绝不经过 RACP。

手机远程默认关闭，桌面在首次登记安装前请求用户同意。二维码只在片段中携带中继、
路由、桌面静态公钥和五分钟有效的一次性配对码。桌面验证握手后的第一条加密记录。
待配对主体只可初始化和兑换。手机须重连并在加密通道内出示 Host 签发的设备令牌。
桌面只存令牌的 SHA-256 摘要。手机用 Keychain 或 Keystore 保护 bearer。Android 配对要求安全锁屏，解锁接受强生物识别或设备凭据，系统支持时逐次绑定密钥操作。API 24–29 未录入强生物识别时，每次使用系统设备凭据确认，在最长 15 秒的密钥时限内立即解密。移除安全锁屏或密钥失效后须重新配对。
仅桌面与所选中继持有匿名安装凭证，权限限于中继路由与配额。

只有桌面本地控件可列出或吊销设备授权。吊销会关闭该设备的全部连接、阻断后续准入、
取消其排队工作，并在实际派发前复查。其他设备独立。关闭远程访问即关闭路由并作废待配对码。

| Operation | Viewer | Controller | Approver | Owner |
|---|---:|---:|---:|---:|
| List/get/subscribe/history | yes | yes | yes | yes |
| Create/attach as viewer | yes | yes | yes | yes |
| Start or queue a turn | no | yes | optional | yes |
| Stop/interrupt/cancel a turn | no | yes | optional | yes |
| Resolve tool approval (`allow-once`, `deny`) | no | no by default | yes | yes |
| Resolve tool approval with `allow-session` | no | no | policy | yes |
| Resolve Plan/Goal approval with permission mode | no | no by default | explicit policy | yes |
| Answer an input request | no | yes | optional | yes |
| Upload attachment | no | yes | optional | yes |
| Revoke membership | no | no | no | yes |
| Archive session | no | no | no | yes |
| Provider secrets | no | no | no | no |
| Raise the remote permission ceiling | no | no | no | no |
| Open or use a session terminal | no | policy | policy | yes |
| Advertise relayed tools | no | no | no | yes |

客户端不能通过字段指定 workspaceRoot、permissionMode（Plan/Goal `approve`
上的显式选择除外，且须在 `allowedPermissionModes` 内）、toolName、provider
secret 或其他 principal / clientConnectionId；`admission: "queue"` 只能进入有界、
可取消的 Host 队列。远程主体发起的回合运行在会话模式与 Host
`remoteMaxPermissionMode`（默认 `ask`，顺序 `ask` < `accept-edits` < `auto`）中
较低者之下。Gateway 入口可按策略给予 `approver` 例外。上限也适用于手机中继设备。
经 SSH 引导配对的桌面设备持有该 Host 的 `owner` 并豁免，因为 SSH
登录已授予该机器的 shell 访问，上限无可限制；Host 策略 `applyCeilingToPairedDevices`
（默认关闭）可对配对设备重新施加上限。`allow-session` 只在
Host 策略允许远程会话授权时出现在 `allowedDecisions` 中。所有工具继续走
Host 的 workspace、permission、secret 和 approval 边界；不得暴露 `host.proxy`、
raw IPC 或任意命令执行。

经中继配对的所有设备（含 owner、approver）一律受桌面上限约束，默认 `ask`，
只能在桌面本地调高。可信入口与权限上限须随队列、引导、模型/模式配置和计划批准
传到 OMP 工具 gate，在产生副作用前复核。向权限较宽的回合追加引导前须收紧该回合
剩余执行，否则拒绝投递。手机只可单次允许或拒绝工具，不能直接写会话权限模式。

## 4. 网络、附件和多租户

手机拓扑的桌面升级请求只向中继出示匿名安装 bearer。RACP 凭证必须在 WSS 内完成
强制保护模式的 Noise NK 握手后才可发送，任一记录无效即关闭。路由编号或 TLS 升级
成功不能认证 RACP 请求。手机首版拒绝附件及回合内嵌附件。将来开放时，字节须在
端到端加密通道中分块传输，中继不提供上传地址或暂存副本。

公网 HTTP、SSE 和 WebSocket 必须使用 TLS，保留的 gRPC 同样适用；绑定 loopback
并经 SSH 端口转发访问的 `pi-host`，在绑定地址与对端地址都是 loopback 且出示
有效设备 token 时可接受明文 `ws://`，SSH 通道提供机密性，与 ADR 0203 的 loopback
规则一致，任何非 loopback 绑定都要求 TLS；生产 Host link 必须双向认证。Origin、CORS、CSRF、cookie、WebSocket upgrade、token URL 和
SSRF 都要在边界处校验。附件使用大小、hash、MIME 和过期时间校验，不能接受
本地路径；经 Gateway 时 Gateway 只校验大小、分块中继到 Host，并在
`attachment/complete` 成功或过期后删除副本。首个部署为单租户，路由已携带
`tenantId`，跨租户隔离测试在多租户 harness 就绪后执行。

ADR 0334 允许项目运营共享盲中继。官方与自建使用同一固定镜像，桌面明确选择运营方。
中继按安装保存路由和计量状态，没有账号会话授权或 Gateway 的签名权。

| Resource | Initial target |
|---|---:|
| Control requests per principal | 120/minute |
| Turn starts per Session | 20/minute |
| Queued turns per Session | 8 |
| Concurrent clients per Host | 16 |
| Concurrent subscriptions per connection | 8 |
| Request/event frame | 1 MiB |
| Prompt payload | 256 KiB |
| Attachment | 50 MiB |
| In-flight attachment uploads per principal | 4 |
| Event send queue | 4 MiB or 1,000 durable events |
| Open terminals per Session | 2 |

中继对匿名登记、来源及安装尝试速率、待配对槽位与期限、每个连接编号的唯一数据对、
双向字节时间窗和节点总资源分别设限。缓存和转发前即准入，设备认证前也须计量。
重连和归属节点变化不能重置配额，无法读取配额时拒绝。桌面独立限制认证前时长、
记录大小、发送队列和已认证操作。[中继计量规则](/zh-CN/spec/03-runtime/23-mobile-remote-relay)

## 5. 审计、撤销和验收

原 Host 路径的待处理审批由 host-core 保有待处理权限表和计时器，Agent Host 通过
`permissions.pending` 读取并脱敏，晚接入的客户端能看到已打开的请求；首个有效
决定生效。远程会话的目录包含远端 Host 的工具以及配对桌面通过中继公布的工具，即用户配置的
MCP 服务器和不需要会话工作区的插件工具；中继工具在桌面自身的插件权限与确认规则下
执行，绝不在 Host 运行、绝不针对远程工作区，Host 的权限决定先于中继请求，Host 只传
Agent 的参数不传 secret，中继连接丢失则工具失败而回合继续。会话终端是以 `pi-host`
用户身份在 Host 机器上运行的 shell，工作目录为会话根，只有 SSH 配对的 owner 设备或
持有显式 `terminal` scope 的主体可以打开。provider secret 在任何方向都不经过 RACP。审批寿命是 Host 策略：本地默认仍是 120 秒后拒绝，有远程订阅者接入时默认
30 分钟（D375），Host 可在上限内调整，被阻塞的工具在本地或远程任一决定先到之前
一直等待，断线不会延长它。

手机 OMP 路径由持有会话、代际及 frame 的实际等待方按会话提供工具和提问快照，
并立即向两端发布同一个已接受终态。工具期限从创建起最多 120 秒，运行时较早期限优先，
超时须实际回送拒绝。计划由 host-core 提案/版本拥有，使用自己的期限（当前 30 分钟）。
第一个有效答复生效，重复或迟到的答复不能再次执行工具或计划。[手机审批契约](/zh-CN/spec/03-runtime/23-mobile-remote-relay)

审计记录包含 principal、tenant、Host、clientConnectionId、Session、Turn、
operation、准入模式与 `effectivePermissionMode`、授权决定、epoch 与序号范围，
但默认不记录 provider secret、原始 prompt、tool 参数、tool 输出或附件字节。
撤销用户、Host、连接、成员或附件后，新的 mutation 必须被拒绝，被撤销主体的
排队回合被取消，已完成回合不能因撤销而重放。

桌面记录同意、配对、吊销、授权、实际 gate 权限、目标会话/回合/请求、决定、
终态及追踪 ID，使用假名标识。中继只记录聚合准入、拒绝类别、字节和容量，
计量 ID 限定在安装范围并设有限保留期。TLS 边缘、崩溃及统计链路均不得记录升级
认证头、QR 片段、配对或设备令牌、帧体或 RACP 追踪。App 锁定时清除内存凭证及临时对话显示。

安全验收必须覆盖 TLS、角色矩阵、过期 token、重复 mutation、游标回放、慢客户端、
上传边界、日志脱敏、Host/Gateway 重启、远程权限上限、浏览器 cookie/header
profile 与 URL token 拒绝（浏览器里程碑排期后适用）、中继审批请求只应答一次
（Gateway 里程碑排期后适用）、绑定 loopback 的 `pi-host` 只接受出示有效设备
token 的 loopback 对端且无 TLS 的非 loopback 绑定无法启动、配对 token 单次使用且
只经 SSH 通道传递、远程会话只暴露远端 Host 的工具目录与配对桌面公布的中继工具、中继工具绝不在 Host
执行且 Host 审批先于中继请求、会话终端只对 SSH 配对 owner 或持有 `terminal` scope
的主体开放，以及多租户 harness 就绪后的跨租户隔离。

### 5.1 手机中继威胁模型

扫码签发的 owner 可控制该桌面现有及未来的全部 OMP 会话。仅桌面主窗口的顶层页面可经设置接口签发配对码、修改权限上限、列出或吊销设备。

| 威胁 | 缓解措施 | 残余风险 |
|---|---|---|
| 中继运营方窥视内容，含项目官方 | 从本地二维码固定桌面公钥，手机 UI 随包分发，官方与自建均强制 WSS 和受保护 Noise。设备认证、授权、审计由桌面负责。 | 运营方仍能关联 IP、匿名安装/路由、时序与大小，也能拒绝服务。 |
| 配对链接被复制、泄露或替换 | 本地二维码和指纹比对、仅本地解析片段、短时有效、原子单次兑换、换码作废与桌面设备列表/吊销。 | 有效期内抢先兑换者可取得手机 owner 权限。用户若信任被替换的二维码，可能连接另一台桌面。 |
| 手机丢失或被盗 | 系统保护 bearer、强生物识别或设备凭据解锁、锁定断开、按设备吊销当前与后续连接并取消排队工作。 | 已解锁或已失陷的设备在锁定或吊销前可以查看可见内容或执行获准操作。已发生的操作无法撤回。 |
| 重放或降级 | 固定 profile、prologue 和桌面公钥，临时密钥与计数器每条通道独立，强制保护模式，检查幂等键与桌面状态版本。 | 流量仍可被延迟或丢弃。有效 bearer 被窃后可被用来新建通道，直到吊销。 |
| 恶意或失陷中继注入、换路、乱序或截断 | 加密前导记录绑定路由及本次连接。逐条完整认证，首次错误即关闭，每条连接有独立状态。拒绝中继断言主体、决定或降级。 | 中继可强制断开、迫使重新同步或选择性阻断。端点已失陷时端到端保护无法补救。 |
| 手机文本、工具结果或计划 Markdown 诱发提示注入 | 将不可信内容作为不可执行数据渲染。只有用户明确的认证操作可回答仍开放且版本匹配的卡。按方法授权并在所有远程执行路径的 OMP gate 落实上限。 | 社会工程仍可能诱使用户批准策略范围内的有害动作。 |
| 耗尽配额或批量登记安装 | 对登记及尝试限速，限制待认证槽位与缓冲，跨归属节点按安装核算实际转发字节，隔离安装额度，限制节点总量，过载时退避。 | 已知路由可被持续占用，分布式流量可耗尽共享容量。匿名登记无法证明一个安装对应一个人。 |

MR2–MR4 的场景将覆盖中继可见信息、吊销、竞态和真实 gate 效果，正式上线前仍需独立端点安全审阅。[手机 E2E 场景](/zh-CN/spec/06-delivery/04-e2e-test-plan#r30-手机远程控制)

Android 会话内容只留在前台内存。WebView 将远端文本、图像和工具详情作为惰性输入处理。打开外部网页前向用户展示并确认地址。计划决定要求已核验的当前版本，等待卡的决定要求桌面仍在等待对应请求。前台网络恢复时，已解锁的授权仅用于已固定的桌面。锁定会清除前台授权与会话视图。

## 6. 修订记录

D374（2026-09-10）新增浏览器 cookie/header 认证 profile、两种可接受的身份源、
远程权限上限、本地决策词汇、远程审批寿命策略、Host link 与 Gateway 附件中继
规则、单租户优先条款以及验收门 13–15。

D375（2026-09-10）新增 SSH 引导配对、经 SSH 端口转发的 `pi-host` loopback 规则、
SSH 配对 owner 设备的上限豁免、远程工具目录与 provider 配置规则、验收门 16–18，
并把 Gateway 与 cookie profile 条款标记为属于不排期的里程碑。

D375 同日记录的设计决定把身份源定为 PI 账号服务，`pi-host` 从 GitHub Releases 下载，
补充中继与终端规则及验收门 19–20、远程审批 30 分钟默认寿命和
`applyCeilingToPairedDevices` 策略。

D385（2026-09-10）撤回第一方身份源：远程控制从结构上就是用户本地的，所有凭据由用户
自己的 Host 签发，Gateway 只能是用户自托管的中继。

R30/MR1（2026-11-21，ADR 0334 Proposed）规定手机中继信任区、安装配额、
加密通道内配对和吊销、强制 OMP 权限上限、实际等待方拥有的期限及审计边界。
第 5.1 节记录该绑定的威胁及残余风险。

R30（2026-11-22）：用户接受 ADR 0334 与 MR1 的手机契约，包括工具审批最多 120 秒。上文规则未改动。

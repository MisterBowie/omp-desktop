# 23. 手机经盲中继使用 RACP

R30/MR1 规定 MR2–MR4 的目标。桌面运行 OMP，拥有每个会话的项目、运行时绑定、工具、凭证和决定权。
Capacitor App 通过限定操作范围的 RACP-WS 绑定控制已有 OMP 会话，两端均主动连出。本地桌面 IPC 和 SSH 回环绑定各有独立入口。
[英文源规格](/spec/03-runtime/23-mobile-remote-relay) · [ADR 0334（Accepted）](/adr/0334-mobile-remote-through-blind-relay) · [RACP 基础契约](/zh-CN/spec/03-runtime/19-remote-agent-control-protocol) · [安全规范与威胁模型](/zh-CN/spec/05-security/02-remote-control-security)

## 1. 中继线协议与连接准入

路由沿用 Paseo v2。分支要求**每次**升级均发送并回显 WebSocket 子协议 `omp-relay.v1`。
两端拒绝子协议缺失或不符、缺少 `v` 或其值不是 `2` 的连接，禁止回退到 Paseo v1。
配置的中继地址须为规范化的 `wss://host[:port]/ws`，验证 TLS 身份，地址中不得含用户信息、查询参数或片段。端点自行添加下表的路由参数。用户明确选择地区和运营方。

| 连接 | 主动发起的请求 | 中继处理 |
|---|---|---|
| 桌面控制连接 | `/ws?v=2&role=server&serverId=S`，省略 `connectionId` | 先验证安装凭证，再登记 S。登记后发送 JSON `{type:"sync",connectionIds:[…]}`，之后发送 `{type:"connected",connectionId:C}` 和 `{type:"disconnected",connectionId:C}`。此连接只传控制消息和受限的 ping/pong。 |
| 手机数据连接 | `/ws?v=2&role=client&serverId=S&connectionId=C` | 核对 S 的在线控制连接、安装配额及待握手上限，预留 C 并通知桌面。此升级请求不携带桌面或设备 bearer。 |
| 桌面数据连接 | `/ws?v=2&role=server&serverId=S&connectionId=C` | 验证同一安装凭证，匹配待连接的 C，仅在对应的一对数据连接间双向转发。 |

S 是中继签发给一个桌面安装的不透明路由编号。手机**每次**尝试连接时生成新的 C。两个编号均由 16 个密码学随机字节编码为无填充 base64url，符合 Paseo 的 256 字节限制。
拒绝重复 C、第二个在线控制连接所有者、没有手机等待的桌面数据连接及第二个数据对端。重复连接不能替换、旁听或共享原连接。控制消息使用文本 JSON。
可选的 `{type:"ping"}` 对应 `{type:"pong",ts:<Unix 毫秒>}`。桌面按 C 对齐 `sync`，每项最多打开一条数据连接。一端离开即释放该对连接，控制连接断开即释放其路由及槽位。
重连使用新 C 和全新的 Noise 状态。RACP 主体、Host ID 与事件游标均独立于路由编号。

**匿名安装凭证。** 用户在桌面同意后，桌面向选定中继的 HTTPS 同源地址发送 `POST /v1/installations`，请求体为空 JSON 对象。该接口无账号，并对登记限流。
凭证只在 `201 {installationId,serverId,installationToken}` 响应中返回一次，响应带 `Cache-Control: no-store`。令牌含 32 个随机字节。
中继存摘要、路由归属、状态与配额计数。桌面在操作系统保护的产品存储内按中继保存 bearer。只有桌面的控制和数据连接向该中继发送 `Authorization: Bearer <installationToken>`。
手机只凭 S 即可在在线路由下申请有界槽位。所有 RACP 操作仍须通过桌面鉴权。安装凭证轮换立即作废旧令牌并保留原配额计数，吊销凭证关闭该安装的连接。登记前即按来源限制发行速率。
桌面在同源管理请求中出示当前安装 bearer。`POST /v1/installations/{installationId}/rotate` 返回一次性
`200 {installationToken}` 和 `Cache-Control: no-store`。`DELETE /v1/installations/{installationId}` 在吊销后返回 `204`。
凭证无效或已换发时返回 `401`。

**连接与字节计量。** 每个安装一条控制连接，加上运营方配置数量的并发手机连接。升级前按 C 预留一个逻辑槽位，等待桌面数据连接的 15 秒也占用该槽位。一对数据连接计一个槽位，物理连接数上限为一加槽位数的两倍。
失败、超时或任一端关闭时只释放一次。按安装及来源限制连接尝试速率。双向转发均在入队前按实际 WS 消息载荷字节原子预留，交给出站连接时核销一次，计入握手信封、记录开销和 Base64 扩张。丢弃时归还未用预留量。
归属节点恢复期间，尚未确认交付或丢弃的预留量继续占用额度。TLS/WS 头、TCP 重传及单独限速的控制消息不计入该流量。关闭时清空有界缓冲，禁用逐消息压缩。节点内存和队列同时受限。

同一中继上，一个安装在所有路由节点共用并发槽位和固定 UTC 时间窗的字节额度。重连、换证、换节点或进程重启不能重置当前窗。无法确认归属或剩余额度时拒绝。超额消息整条拒绝，其他安装的独立额度仍可用。
MR2 测试使用小额可配置值。官方额度、时间窗长度和地区预算留给运营决策。MR2 仅支持单节点持久计量。启用多节点须先实现共享事务存储与路由所有者隔离。

| 情况 | 线协议结果与端点行为 |
|---|---|
| 查询参数/版本/子协议无效、安装 bearer 无效、路由不可用、连接重复 | 升级前依次返回 HTTP `400`、`401`、`404`、`409`。未知和离线路由返回相同结果。Paseo 的归属重路由（`409` 加 `x-reroute-target`）只由可信中继边缘处理，客户端不得携带凭证跟随跨源重定向。 |
| 安装配额或节点容量耗尽 | 升级前按安装限额返回 `429` 和 `Retry-After`，过载返回 `503`。已升级时以 `1013` 和有界原因 `quota` 或 `busy` 关闭。客户端带抖动退避，WebView 有时只能看到连接失败。 |
| 控制输入/hello 无效、WS 载荷过大、归属节点重启、正常关闭 | 中继分别使用 `1008`、`1009`、`1012`、`1000`，对端离开可用 `1001`。端点内部错误可用 `1011`。中继关闭只表明传输中断，不能用于认定审批、吊销或 RACP 命令结果。 |
| 端点安全错误 | 不支持保护模式时手机本地以 `4002`、桌面以 `1008` 关闭。记录错误时手机用 `4003`、桌面用 `1011`。通道内认证失败用 `4001`。原因保持简短通用。中继可能改写关闭码，端点显示本地已知原因，恢复须建新通道。 |
| 已认证操作被拒 | 在 Noise 内返回 RACP JSON-RPC 错误，携带 `error.data.code`、`retriable` 和桌面追踪 ID。只有经验证的端点结果能结算命令。 |

**版本锁定。** MR2 从 Elixir `getpaseo/paseo-relay@5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2`（Mix 0.1.0）出发。
端点参考为 `getpaseo/paseo@1c479d7b3d651004279abf653c37453a9792f3c3`（`@getpaseo/relay` 0.16.2）。
构建记录上游和分支提交、依赖锁及一致性向量版本。官方和自建使用同一 digest 固定的镜像。保留 Apache-2.0、适用的归属及修改声明。不兼容改动须使用独立的协议或 profile 版本并提供互通证据。
[Elixir 中继基线](https://github.com/getpaseo/paseo-relay/tree/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2) · [端点基线](https://github.com/getpaseo/paseo/blob/1c479d7b3d651004279abf653c37453a9792f3c3/docs/relay-endpoint-security.md)

## 2. 受保护的端到端通道

采用修订版 34 的 `Noise_NK_25519_ChaChaPoly_SHA256`。手机是发起方，从桌面二维码固定 X25519 静态公钥。双方每个通道都生成新的临时密钥。
prologue 精确为 ASCII `omp-desktop/mobile-relay/1`，末尾不加终止符。手机在验证第二条握手消息时确认桌面身份，桌面在第 4 节确认手机身份。首次及以后连接均强制受保护模式。
明文、Paseo 的 prologue 及旧 NaCl box 方案均不兼容。[Noise 协议框架](https://noiseprotocol.org/noise.html)

1. 手机发送文本 JSON `e2ee_hello`，含 `type`、`key`、`protected:{v:1,message:…}`。其中消息是 NK 消息 1（`e, es`）的标准带填充 Base64。
   此 profile 的 `key` 等于其前 32 字节临时公钥的规范带填充 Base64，供中继校验。桌面核对相等并拒绝无效公钥，不做旧式密钥协商。
2. 桌面以文本 JSON `{type:"e2ee_ready",protected:{v:1,message:…}}` 返回 Base64 的 NK 消息 2（`e, ee`）。
   两条 Noise 载荷均为两个字节，首字节版本 `0x01`，次字节是标志。位 0 表示提供或选择二进制密文，其余位须为零，选择不能超出手机提供的能力。忽略未经认证的外层 capabilities。
   手机验证回复后才能发送凭证、订阅或命令。
3. 单个握手信封上限 4 KiB，数据通道建立后 10 秒内须完成握手。同一连接上逐字节相同的 hello 可重发已缓存的同一 ready，保留原密钥和计数器。改变 hello 或出现异常握手状态立即关闭。
   只忽略完全相同的重复 ready。每次重连重新握手。

**记录编码。** 一个 WS 消息承载一条完整保护记录，对应一条 UTF-8 JSON 消息。认证协商选中二进制位时发送二进制 WS 消息，加密帧类型为 `0x01`。
否则用规范的带填充 Base64 WS 文本，加密帧类型为 `0x00`。类型与外层不符即拒绝。`Split` 后手机用第一组密码状态发送、第二组接收，桌面相反。
每个方向计数器从零开始，异步写入前按发送顺序占用 nonce，仅在标签验证通过后推进接收计数。Noise ChaChaPoly 的 96 位 nonce 为四个零字节加小端 uint64。
传输附加数据为空，标签 16 字节。计数耗尽前关闭。

```text
chunk plaintext = kind:u8 || flags:u8 || totalLength:u32be || data
record          = (ciphertextLength:u16be || AEAD(chunk plaintext))+
```

标志位 0 为 FIRST，位 1 为 FINAL。每块最多 65,513 个数据字节。块数须恰为 `max(1,ceil(totalLength/65513))`。非末块必须填满，类型和总长一致，首尾标志各在其位。
按声明长度分配内存前，先核对实际线长和协商上限。明文长度为 N 时，二进制记录长度为 `N + 24 × chunks`，Base64 长度为 `4 × ceil(recordBytes/3)`。
每条 JSON 消息最多 1 MiB **UTF-8 字节**，协商值更小时取较小者。1 MiB 对应 1,048,984 个二进制字节或 1,398,648 个 Base64 字节，解码前及 WS 重组时均限长。
上游控制信封 64 KiB、数据消息 32 MiB 减 14 字节的外层上限不能放宽端点上限。提示文本最多 256 KiB。

整条记录全部认证并重组后才分派。标签错误、重复、缺块、乱序、反射、元数据错误、尾部多余字节、残块、超长或 UTF-8 无效均关闭通道并丢弃整条记录。禁止递交部分 RPC 或在原通道重置计数器。关闭时释放队列和临时密钥。

**库与一致性验证。
** 桌面及手机共享固定 Paseo 提交的 TypeScript Noise 状态机（`packages/relay/src/noise`）和受保护记录编解码器，项目只为 OMP 的 prologue 与信封提供仅支持保护模式的封装。
Electron 和内置 Capacitor WebView 均使用基线锁定的三个 2.4.0 版本依赖，即 `@noble/curves` X25519、`@noble/ciphers` ChaCha20-Poly1305、`@noble/hashes` SHA-256/HMAC。
上游公开封装固定了 Paseo prologue 并含旧式协商，产品只引入受保护模块。
两种移动系统均使用 `Uint8Array`、`TextEncoder`、严格 `TextDecoder` 和平台安全随机源 `crypto.getRandomValues`，无需 WebView 原生 WebCrypto 提供 ChaCha20-Poly1305。
设备凭证由原生安全存储和第 4 节规定的用户身份验证保护。App 的可执行代码随安装包分发。

MR3 必须使用固定 fixture 中 `cacophony.txt` 和 `noise-c-basic.txt` 两组 NK 向量及其原始 prologue，比对握手消息 1、2、双向传输密文及向量给出的握手摘要。
项目 prologue、首条认证记录与分块边界使用下列独立复算的已知答案。先在 Node 逐字节比对，MR4 再在 iOS/Android WebView 比对。
错误标签、重放、反射、乱序、截断、超长及降级均须在调用 RPC 之前发现。以上为待执行的验收要求。
[固定的第三方向量](https://github.com/getpaseo/paseo/blob/1c479d7b3d651004279abf653c37453a9792f3c3/packages/relay/src/noise/fixtures/nk-25519-chachapoly-sha256.json)

**OMP 已知答案。** 取固定 fixture 第一组向量的 `init_ephemeral`、`resp_static` 和 `resp_ephemeral`，使用本规范 prologue。两段握手载荷均为十六进制 `0101`。
以下三个记录用例各自从同一组测试分离密钥、手机发送计数器零独立开始。
认证 JSON 为无空格、无换行的 UTF-8，按 `type,v,relayUrl,serverId,connectionId,token` 顺序编码，值依次为 `"auth"`、`1`、`"wss://relay.invalid/ws"`、16 个 `00` 字节的无填充 base64url、16 个 `01` 字节的同种编码、`"vector-only"`（无效凭证）。
分块样本是双引号包围的 ASCII `a`，含引号在内恰为表中数据长度。三条记录均使用二进制帧类型。

| 输出 | 预期十六进制 |
|---|---|
| NK 消息 1 | `ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944cc40b99291aa934f1997586f3b5852e6b4f4` |
| NK 消息 2 | `95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843c2d5457076f4fb1b6a905b59928266306285` |
| 最终握手摘要 | `edc1efe3e2c3739a509ed6014c3246832589e63fdd9744f78113fd957a8bc3aa` |
| 认证记录（明文 155、线长 179 字节）的 SHA-256 | `974e656fd9c3279da23cfe8cdc01dc144599ce45339f7fa515b65dc79f9e5eac` |
| 65,513 个数据字节（线长 65,537）的 SHA-256 | `47fd12bb274c6de466b60d5a57bca8ceea5ae97cc278738f83147d72e91ef9df` |
| 65,514 个数据字节（线长 65,562）的 SHA-256 | `9321a3e903cbdc209c576f2a14d8b551c883c5995a4a063d950d59684129f024` |

## 3. 配对链接与桌面同意

远程访问默认关闭。在“设置 → 手机远程”中输入规范的自定义 WSS 地址。官方预设节点留给 MR6。
启用前展示中继来源，说明运营方可见 IP 地址、匿名路由标识、公开握手、时序和流量。端到端加密使其无法读取消息、工具结果和手机凭证。
拒绝后桌面保持离线。用户同意后才登记路由，控制连接注册成功后在本地生成二维码。
内置扫码器直接从二维码读取 `omp-desktop://pair#offer=<unpadded-base64url(UTF-8 JSON)>`，无需浏览器导航或系统 URL 处理程序，query 为空。
下列字段**全部**位于片段内。

| 字段 | 解释与校验 |
|---|---|
| `v`、`relayUrl`、`serverId` | 整数 `1`、规范化 WSS 地址及第 1 节的 S。拒绝未支持版本、缺失/重复字段或不合法编码。 |
| `desktopPublicKey` | 桌面 32 字节静态 X25519 公钥的标准带填充 Base64。拒绝无效/低阶公钥。手机将公钥、中继 URL 和 S 一起固定在配对记录中。 |
| `pairingToken`、`expiresAt` | 桌面签发的 `ppt1.` 令牌（24 个随机字节）和 UTC RFC 3339 到期时间，签发后最多五分钟。桌面校验期限并原子地单次消费。为同一路由重新出码会作废旧码。 |
| `minimumSecurityMode` | 只能为 `"protected"`，首次扫码也必须满足。更换公钥、运营方或路由均须显式重新配对。 |

在本地解析。禁止让 WebView 导航到链接、加载中继提供的页面、将片段发送到 HTTP 或日志，兑换后清除配对码。手机展示中继来源和原始桌面公钥的十六进制 SHA-256 指纹，供与桌面比对。内容遭替换的二维码需要重新确认其来源。
关闭远程访问即关闭全部中继连接并作废开放配对码。只有桌面显式重新启用该中继且授权仍有效，已配对手机才能重连。

## 4. 通道内认证与 RACP 准入

手机验证 ready 后发出的首条应用记录是**传输层前导消息**，UTF-8 JSON `{type:"auth",v:1,relayUrl,serverId,connectionId,token}`。
上限 4 KiB，等待上限 10 秒。桌面将三个路由字段与本机配置和实际数据连接核对。桌面首次生成静态密钥后持久保存，将配对码和签发的授权均绑定到规范中继地址、S 和该静态公钥指纹。
重复认证、收到准入确认前流水发送 RPC、缺字段/多字段、令牌未知或已吊销均拒绝并关闭。令牌不得进入中继升级请求、查询串、子协议、控制连接或握手载荷。

1. 桌面适配器在内存中以等价的 `authorization: "Bearer <token>"`、`urlHasToken:false` 和桌面生成的连接标识调用 `DeviceTokenAuthenticator.authenticate`。
   使用返回的 `ConnectionAuth`，核对持久化的配对来源、路由与公钥绑定，连同解密后的 `ServerConnectionTransport` 交给 `RacpServer.accept(auth, transport)`。
   只在准入成功后发送受保护的 `{type:"auth_ok",v:1}`，状态转换期间阻断其他流量。无效 bearer 可在关闭前收到加密的 `auth_error`，`code:"UNAUTHORIZED"`。
   外层关闭原因不披露令牌状态。
2. 第一条 **RPC** 是 `connection/initialize`（RACP `1.0`，`bindings:["RACP-WS"]`）。
   依次完成响应和 `notifications/initialized`，沿用 10 秒期限。
   两类主体的结果均通告 `capabilities.mobileRelayProfile=1`。设备结果还通告已支持能力和入口有效策略（`applyCeilingToPairedDevices:true`，`approvalLifetimeMs:120000` 为工具上限）。
   待配对主体只收到引导能力。拒绝不兼容的 profile。桌面分配的 RACP 连接 ID 与 C 独立。待配对主体没有应用角色。
3. 有效 `ppt1.` 前导消息只允许初始化和 `connection/pair({deviceLabel})`。
   处理函数使用认证后的配对摘要，兑换时再次校验范围及过期时间，在同一事务中消费配对码并创建一条 `owner` 设备记录。
   在 Noise 内一次性返回 `{deviceId,deviceToken,roles}`，原连接保持无权限。回包后关闭，手机用 `pdt1.` 设备令牌（32 个随机字节）在全新连接的前导消息中认证。
   兑换回复丢失须重新出码，桌面可在设备列表吊销已签发的记录。
   如果手机已收到授权但未能加密保存凭证，手机会显示配对时的设备名，并提示用户在桌面设置的设备列表中吊销该项后重新配对。
4. 桌面凭证表只保存令牌的 SHA-256 摘要。桌面静态私钥单独保存在操作系统保护的产品存储，设备授权绑定签发桌面和中继配对来源。
   手机使用 iOS Keychain，或以 Android Keystore 密钥加密 bearer。配对要求安全锁屏。用户通过强生物识别或系统设备凭据解锁，系统支持时每次使用密钥都验证。Android API 30 起使用允许 BIOMETRIC_STRONG 或 DEVICE_CREDENTIAL 的逐次授权密钥及 BiometricPrompt CryptoObject。API 24–29 在配对时选择模式并随密文保存公开的模式标志。已录入强生物识别时使用逐次 CryptoObject；否则每次解锁显式调用系统设备凭据确认，并在最长 15 秒的有效期内立即解密。安全锁屏移除或密钥失效时重新配对。禁止写入 Web 存储、备份、日志或崩溃报告。
   锁定 App 即关闭认证通道。更换公钥或中继须重新扫码。
5. 桌面设备列表展示 `deviceId`、限长的用户标签、角色、来源、创建、最近使用和吊销时间。吊销持久作废其授权，关闭**全部**该设备连接与订阅，取消它尚在排队的回合。吊销与变更准入串行判定，实际派发时复查。
   其他设备独立。已运行回合按桌面停止或事件处置策略处理，晚到事件不能重启该回合。

扫码兑换接受非空设备名称，最多 80 个 Unicode 码点，排除控制字符。签发的 owner 可访问签发桌面现有及今后创建的全部 OMP 会话。
原先列举会话 ID 的授权保留原有范围。离线时仍可管理设备，包括曾经选择的其他中继来源。
启动时在恢复排队记录后补完中断的吊销清理。换码、到期、兑换、关闭访问或退出进程都会作废待用码。桌面窗口重新加载后，需要重新生成二维码才能再次显示。

Android 扫码页在确认前展示中继来源和桌面公钥指纹。进入后台或锁屏销毁已认证文档及连接。旧版 Android 的系统设备凭据界面在兑换配对码或重连之前打开。桌面以受保护的 `auth_error`（`UNAUTHORIZED`）通知吊销，手机收到后清除配对；普通断线保留本地密文。

## 5. 手机操作目录

桌面在通用分派**之前**执行下表白名单，`owner` 同样受限。viewer 仅读取已授权的 OMP 会话。controller 和 approver 各自包含 viewer，前两者互不包含。
二维码配对产生 owner，在此 profile 内具有两者能力。每个操作都须校验会话、项目、回合/请求归属及相应版本。事件、快照和模型视图执行同一范围过滤。
工作目录、引擎和运行时版本取自会话创建绑定，手机切换当前会话不会改变后台回合的目标。

| 手机操作 | RACP 方法 | 最低角色与桌面数据来源 |
|---|---|---|
| 连接或配对 | `connection/initialize`、`connection/pair`、`connection/ping` | 已认证。pair 仅限待配对主体，ping 仅限已初始化设备。 |
| 会话列表、状态、活跃及排队回合 | `session/list`、`session/get`、`session/attach`、`turn/get` | viewer。桌面会话摘要结合 OMP 状态和 Agent Host 队列。 |
| 实时对话、工具详情与回放 | `events/subscribe`、`events/ack`、`events/unsubscribe`、`session/history` | viewer。会话事件保留结构化条目，Host 范围订阅只给出有权查看的会话列表变更。 |
| 浏览子智能体和子记录 | `subagent/list`、`subagent/read`（新增） | viewer。绑定的 OMP 会话拥有子智能体注册表与原生记录。 |
| 发送或排队文本、向当前回合追加引导 | `turn/start`、`turn/steer`（新增） | controller。经过 Agent Host 准入和桌面 `agentSteer(expectedTurnId)`。`turn/prioritize` 只改变队列顺序，手机不开放。 |
| 停止当前执行 | `turn/interrupt`（立即停止）、`turn/stop`（基础协议的平稳停止请求） | controller。指定所见回合 ID。当前 OMP 两条入口均调用运行时停止。手机的停止按钮使用 interrupt 并等待确认终态。立即停止须取消该回合的流、工具及所属子进程，返回实际终态。 |
| 工具审批 | `approval/respond` | approver。仅提供实际等待方允许的 `allow-once` 或 `deny`。手机不授予会话级工具权限。 |
| 回答提问卡 | `input/respond` | controller。投影题目 ID、选项、`multiSelect` 和 `allowCustom`。只接受给出的选项、获准的自填文本或表示跳过的 `null`。 |
| 查看、批准或驳回计划 | `plan/pending`（新增）、对 `kind=plan` 请求执行 `approval/respond` | viewer 读取，approver 决定。host-core 的计划状态和 `plans.resolve` 负责转换。 |
| 查看当前与可选模型，请桌面更改模型或模式 | `session/models`（新增）、`session/configure` | viewer 读取，controller 请求更改。桌面解析已配置模型目录并验证会话是否允许变更。 |

**MR3 操作契约。** 沿用基础 `RequestContext`、`RemoteError` 及变更幂等语义。
变更带 `context.idempotencyKey`，依赖已展示版本的决定还须带 `context.expectedRevision`。按设备与会话合并相同重试，返回原结果。
同一幂等键对应不同请求体返回 `IDEMPOTENCY_CONFLICT`。重连不能自动重发在途变更。

- `session/history({sessionId,beforeItemId?,itemId?,limit?}) → {items,hasMore,revision}` 读取 `sessionGet → withOmpHistory → readHistory`。
  attach 返回最新一页原生记录。传入该页最旧的稳定条目 ID 读取更早的一页，**不含**边界项，页内从旧到新。省略 ID 时按基础规范第 7.6 节取快照边界。每页最多 200 项，同时受协商字节数约束。
  桌面将稳定 ID 映射到原生窗口，按 ID 合并实时与原生替换项，保留消息/工具 ID、父调用、子智能体名、结构化结果和错误。边界无效返回 `CURSOR_EXPIRED`，原生记录不可读时显式报错。
  已完成的实时消息可携带原生查询用的不透明 ID 和临时行的 `liveItemId`。在活动分支唯一匹配时返回持久行 ID，缺失或歧义使游标失效。原生记录未提供回合 ID 时省略 `turnId`。
  详情经过脱敏或限长时须标明。被截断的实时事件须能指向稳定原生条目。同一方法允许单独指定 `itemId`（与 `beforeItemId` 互斥），在帧上限内返回这一条完整记录。
  过大时返回带 `truncated:true` 的有界脱敏投影。
- `subagent/list({sessionId,cursor?,limit?}) → {children,nextCursor?}` 返回有界列表，包括子 ID、父工具调用 ID、名称与状态。
  `subagent/read({sessionId,subagentId,cursor?,limit?}) → {items,nextCursor?,reset}` 按时间顺序返回结构化子记录。
  桌面把限定到子智能体及记录版本的不透明游标映射到原生 `fromByte/nextByte`。无游标从头读取，游标只跨过实际返回的完整行，遵守帧上限。
  文件被替换或截断时返回 `reset:true`，手机重新读取该子的内容。不能跨会话读取或由客户端指定文件路径。
- `plan/pending({sessionId,bodyCursor?}) → {plans,revision}` 只投影 `plans.pending` 中开放的 `kind=plan` 提案。
  每项含 `approvalId=proposalId`、提交回合 `turnId`、`toolCallId`、`version`、标题、问题、供审阅的 Markdown、`expiresAt` 和 `allowedPermissionModes`。
  保留用户实际审阅的完整版本。
  若正文按 UTF-8/JSON 字节预算需要分页，则返回按完整字符切分的 Markdown、字节偏移、完整 UTF-8 正文的 SHA-256，以及绑定会话、提案和版本的 `nextBodyCursor`。
  下一次以 `bodyCursor` 续读，末页省略游标。版本变化即丢弃旧片段，只有完整拼接并展示了同一版本才启用批准。
  将 `plans.changed` 按提案 ID/版本投影为有序 `approval.requested/resolved` 和 `session.changed`。
  `approval/respond({approvalId,decision,permissionMode?,context})` 通过 `plans.resolve` 处理存储的同一提案。
  批准须选一个允许模式，驳回不得带模式。桌面从授权提案填入会话、提交回合、工具调用和版本。Goal 及普通 `SubmitPlan` 工具结果均不能授予计划批准权。
- `turn/steer({sessionId,expectedTurnId,text,context}) → {accepted:true,turnId}` 在交付时核对当前回合，执行第 7 节约束并只投递一次。
  当前回合缺失、已结束或被替换返回 `CONFLICT`，不能隐式排队或投给下一回合。停止与中断同样在派发时检查目标回合，若已终止则只返回已有状态。
- `session/models({sessionId}) → {current,options,allowedModes,revision}` 返回当前 provider/model ID、标签、思考级别、可选绑定及其支持的选择。
  隐藏凭证、服务端点、secret 引用与原始提供商配置。`session/configure` 只接受已展示的 `mode/providerId/modelId/thinkingLevel` 字段和并发控制上下文。
  版本过期返回 `CONFLICT`，不支持的组合返回 `CAPABILITY_UNAVAILABLE`，策略拒绝返回 `FORBIDDEN`。成功后返回更新后的会话/版本并刷新模型视图。模型配置和运行都在桌面完成。

**桌面专有操作。** 禁止设置、服务商与密钥管理、插件/市场/面板、记忆/技能/规则、Finder 等系统操作、调整远程上限及项目管理。
不开放 `project/*`（含 `project/register`）、`workspace/*`（含 `workspace/diff`）、diff/文件访问、`terminal/*`、`attachment/*`、`turn/start` 内嵌附件、`tools/advertise`、`tool/execute`、停止子智能体、Goal 审批及所有未列会话/队列变更。
快照和事件同样过滤 Goal 提案与决策控件。
未列方法在产生副作用前返回 `METHOD_NOT_FOUND`，不支持的载荷能力返回 `CAPABILITY_UNAVAILABLE`，角色不足返回 `FORBIDDEN`。通知、服务端请求和事件载荷也受此过滤。
禁止通用 IPC 或 `host.proxy` 转发。

## 6. 审批与提问共用唯一终态

手机 attach 快照中的 `pendingApprovals` 包含仍在等待的工具审批，`pendingInputs` 包含开放的提问及每题的 `allowCustom`。
新增 `pendingPlans` 提供快照游标处与 `plan/pending` 同源的提案身份、版本及期限，批准前按该版本读取完整正文。
快照与事件按请求或提案 ID 合并为一张卡。未识别的结构化工具结果使用有界通用视图，保留可用的 `result.content`、`details`、`isError` 和子智能体归属。

实际等待方负责结算。OMP 工具与提问的等待方是持有对应会话、代际和 frame 的桌面 OMP 桥，计划由 host-core 的持久提案事务结算。broker 索引并发布等待方结果。
桌面 IPC 和手机 RACP 提交给同一所有者。冷接入只读**已授权会话**中仍开放的 OMP 请求，同一 ID 多次重发只索引一次。
单读 Rust `permissions.pending` 无法枚举 OMP 等待项。

- 等待方发布稳定 ID、会话、所属回合、版本、真实 `expiresAt`、有界脱敏上下文（可得时含 `toolCallId` 和参数预览）以及允许的决定。原生审批无描述符时使用通用高风险卡。两端按同一时间戳展示期限。
- 开启手机访问时，OMP 工具请求从创建起**最多 120 秒**，运行时给出的更早截止优先。原生等待没有截止时间时，由桌面执行此上限并实际回送拒绝。远程 broker 的 30 分钟默认值会晚于工具 gate。
  接入、重发、断线或换设备均不能延长等待。提问卡沿用实际输入等待方生命周期。手机提问携带请求版本，等待方未设截止时间时省略 `expiresAt`。计划使用 host-core 提案自身的绝对期限（当前 30 分钟），可跨提交回合保留。某个工具超时不会令待决计划提前过期。
- 原子核对设备角色与范围、请求身份和代际或提案版本、允许的决定、版本、期限和权限上限。等待方接受的第一个有效答复生效。
  仅发布一条有序 `approval.resolved`，带 `status=resolved` 及实际决定/模式，超时为 `expired`，中止等待为 `canceled`。
  提问只发一条 `input.resolved`。立即同步两端，即使同一回合还停在下一张卡。等待方已消失导致投递失败时，不能报告为批准成功。
- 对同一已结算请求的后续合法答复返回已存结果并带 `alreadyResolved:true`。只能确认失效或过期时返回 `APPROVAL_STALE`/`APPROVAL_EXPIRED`。
  回合清理不能覆盖已有决定。计划批准在同一持久转换中只排队一次执行，驳回不启动执行。桌面重启后先核对实际提案状态（含中止/过期），再决定是否显示操作按钮。

## 7. 在 OMP 工具 gate 执行权限上限

桌面记录可信入口 `relay` 和设备配对来源。所有经中继配对的设备以及通过此绑定进入的命令均受上限约束，含 `owner` 与 `approver`。
只有桌面可设置 `remoteMaxPermissionMode`，默认 `ask`。顺序为 `ask < accept-edits < auto`。设置页在调高前说明影响并要求确认，修改对之后的准入立即生效。
准入时取会话策略与上限的较低值，随回合或队列项保存该最大值、设备及来源。实际派发时再取已记录上限、当前会话策略、当前桌面上限三者最低值。对外报告 OMP gate 实际执行的模式。

| 路径 | 强制行为 |
|---|---|
| 开始、出队、重试或重启 | 将收紧后的 `permissionMode` 沿 `agent-host-bridge → agent-ipc → ompSessions.prompt` 传到可信 OMP 执行策略。提升队列项时复查设备，恢复时不得放宽。工具启动前若无法应用并确认约束，拒绝执行。 |
| 追加引导，含队列中的优先项 | 在 OMP 边界核对目标运行回合。向更宽权限的活跃回合注入文本之前，须先收紧该回合剩余的工具调用，否则返回 `FORBIDDEN` 且不投递。后续本地操作不能消除本回合约束。 |
| 会话配置 | 模型/模式变更必须由桌面校验。拒绝手机直接写 `permissionMode` 或间接放宽当前/排队工作。忙碌时如重配将丢失现行约束则拒绝。 |
| 计划批准与工具审批 | 只展示会话策略和上限共同允许的模式。显式选择越界时须在 `plans.resolve` 改写持久状态前拒绝。将上限和设备归属传入计划后续执行队列和 gate。包括委派工作在内，均须在工具产生副作用前执行策略。既有会话授权不能绕过更严的远程 gate。提交回合具有远程约束时，需随提案保存到该回合结束之后。手机自填回答若要进入正在运行的模型，也须执行相同的引导约束。 |

MR0 发现两处必须由 MR3 修复的问题。
`DeviceTokenAuthenticator` 目前设置 `pairedDevice:true`，加上 `RACP_DEFAULT_POLICY.applyCeilingToPairedDevices=false` 会得到豁免。
中继入口必须按可信入口/配对来源强制上限，并关闭 approver 例外。
现有桌面桥虽然能计算覆盖值，但 `agent-ipc.ts` 的 OMP 分支调用 `ompSessions.prompt` 时遗漏 `permissionMode`。
仅返回 `effectivePermissionMode` 或在手机弹窗不能证明生效。MR3 须在持久会话权限较宽时验证工具确实阻断，覆盖队列、引导和批准计划后的执行。

## 8. 断线恢复

按桌面身份、已授权设备、流范围和会话保存状态。每条流先保存最后**已应用**且连续的 `{epoch,sequence}`，再发送 `events/ack`。
传输连接编号和 `afterSequence` 都不能用于确认回放位置。
重连原先固定的中继，重新验证 NK 握手和设备令牌、完成初始化，再调用 `events/subscribe({scope,sessionId?,after})`。
连续序号以授权后的手机事件视图为范围，过滤后才分配可见序号，授权范围变化时开始新的视图 epoch。隐藏会话或事件类型不能制造回放缺口。同一 epoch 且游标仍在窗口内时，严格按序应用游标之后的事件，每条一次。
重复丢弃，缺口触发重同步。Agent Host 内存中每流最多保留 10,000 条、最长 24 小时。

遇到 `replayComplete:false`（`resyncReason:"epoch"`、`"evicted"` 或 `"ahead"`）、首次接入或本地游标遗失时，显示正在重同步。
获取新 `session/attach` 快照及其游标。桌面按一致的序号/版本边界，从实际所有者读取会话、队列、活跃条目、最新一页 OMP 原生历史、本会话开放的工具/提问和待决计划。若读取期间所有者发生变更则重试快照。
替换陈旧卡片，清理已失效的答题草稿，按需重读子智能体列表与子记录。从新快照游标之后订阅，安装快照前暂存竞态到达的实时事件。若窗口再次移动，重复上述步骤。Host 流失效时刷新已授权的会话列表。
按稳定 ID 和版本对齐后才启用决策按钮。

`item.delta`、`tool.progress`、`turn.activity`（含模型轮次状态与子智能体进度）只实时发送，`afterSequence` 仅用于定位。
手机显示离线/重连状态，丢弃临时进度及不完整的逐字动画，随后展示快照中的活跃项和带子智能体归属的最终结构化条目。缺失区段、截断详情均应标明，禁止补造增量或把断线显示为回合终止。
慢客户端优先丢弃临时更新，必要时收到带 `CLIENT_TOO_SLOW` 和安全游标的 `events/closed`。桌面任务独立继续。

### Android 会话界面

OMP Remote 将会话列表、对话、草稿和已应用游标保留在解锁后的前台页面内。切后台或锁屏后，返回时需要重新进行系统验证。同一页面内断网会保留已授权的会话选择。连接监督者关闭旧通道，使用带抖动的退避间隔重连，并用受保护的 ping 发现无响应的通道。界面分别显示连接、同步状态。选中会话追平后才允许提交决定。即使成功续传，仍标出断线期间可能缺失的实时内容。重取快照会清理旧草稿和子智能体游标。重连不会再次派发未确认的写请求。

列表使用会话绑定的项目名、桌面状态和排队数。已授权会话的队列和等待卡变化也会触发主机列表更新。切换会话会释放旧订阅。对话从最新的原生记录页打开，向前翻页时保留阅读位置。工具条目保留结构化详情和错误，子智能体记录重置时有明确提示。Markdown 经净化处理，忽略原始 HTML 和远程图像。打开 HTTP(S) 链接前显示地址，由用户确认后交给系统浏览器。

桌面解决请求或到期后移除工具和提问卡。显式跳过问题时发送 null。计划卡核对提案身份、版本、连续的 UTF-8 字节偏移和全文 SHA-256，再提供桌面返回的执行权限。引导和停止均指向显示的回合，输入法组字期间禁止发送。模型视图显示桌面确认的配置。

[MR2–MR4 待实现场景](/zh-CN/spec/06-delivery/04-e2e-test-plan#r30-手机远程控制)

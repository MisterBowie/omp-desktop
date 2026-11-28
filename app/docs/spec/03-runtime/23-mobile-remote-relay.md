# 23. Mobile RACP over a blind relay

R30/MR1 specifies the target for MR2–MR4. The desktop runs OMP and owns each session's project,
runtime binding, tools, credentials and decisions. The Capacitor app controls existing OMP sessions
through a filtered RACP-WS binding. Both endpoints dial out. Local desktop IPC and the SSH loopback
binding have their own entry points.
[ADR 0334 (Accepted)](../../adr/0334-mobile-remote-through-blind-relay.md) ·
[Base RACP contract](19-remote-agent-control-protocol.md) ·
[Security and threat model](../05-security/02-remote-control-security.md)

## 1. Relay wire protocol and admission

The routing protocol is Paseo v2. The fork requires the WebSocket subprotocol `omp-relay.v1` on
**every** upgrade and must echo it. Both sides reject a missing or different subprotocol, a missing
`v` or any value other than `2`. A client must never retry with Paseo v1. Each configured relay URL
is a canonical `wss://host[:port]/ws` with a validated TLS identity and no userinfo, query or
fragment. The endpoint adds the routing query below. Region and operator are explicit choices.

| Socket | Outbound request | Relay action |
|---|---|---|
| Desktop control | `/ws?v=2&role=server&serverId=S`, no `connectionId` | Authenticate the installation before claiming S. Send JSON `{type:"sync",connectionIds:[…]}` on registration, then `{type:"connected",connectionId:C}` and `{type:"disconnected",connectionId:C}`. Only control traffic and bounded ping/pong use this socket. |
| Phone data | `/ws?v=2&role=client&serverId=S&connectionId=C` | Admit against S's live control connection, installation budget and pending-handshake limits. Reserve C and notify the desktop. No desktop or device bearer travels on this upgrade. |
| Desktop data | `/ws?v=2&role=server&serverId=S&connectionId=C` | Authenticate the same installation, match the pending C, and forward one data socket in each direction. Deliver only within this pair. |

S is an opaque, relay-issued route for one desktop installation. C is fresh for **each** phone
connection attempt. Generate each from 16 cryptographically random bytes encoded as unpadded
base64url. These wire IDs fit Paseo's 256-byte bounds. Reject an occupied C, a second live control
owner, unsolicited desktop data or a second data peer. A duplicate must never displace the original
or create a broadcast group. Control messages use text JSON. An optional `{type:"ping"}` receives
`{type:"pong",ts:<Unix milliseconds>}`. The desktop reconciles `sync` by C and opens at most one
data socket per entry. Losing a data peer tears down its pair. Losing control releases its routes
and slots. Reconnect with a fresh C and Noise state. Route IDs never supply a RACP principal, Host
ID or event cursor.

**Installation credential (fork extension).** After local consent the desktop sends
`POST /v1/installations` over HTTPS to the chosen relay authority with an empty JSON object. A
rate-limited, accountless issuance returns `201 {installationId,serverId,installationToken}` once
with `Cache-Control: no-store`. The token has 32 random bytes of entropy. The relay stores its hash,
owning route, status and quota counters. The desktop stores the bearer in OS-protected product
storage, scoped to that relay. Only desktop control/data upgrades send
`Authorization: Bearer <installationToken>` to that authority. The phone only needs S to request a
bounded slot on an online route. Every RACP action still requires desktop authentication.
Installation credential rotation invalidates the old bearer and retains the installation's counters.
Revoking it closes its sockets. Enrollment throttles apply before a credential exists.
The desktop sends the current bearer to the same authority for both management requests.
`POST /v1/installations/{installationId}/rotate` returns `200 {installationToken}` once with
`Cache-Control: no-store`. `DELETE /v1/installations/{installationId}` returns `204` after revocation.
An invalid or stale bearer receives `401`.

**Counting rules.** One installation has one control socket and up to the operator's configured
number of simultaneous phone connections. Reserve one logical slot per C before upgrade, including
the 15-second wait for a desktop data peer. Charge its two socket legs to that single slot and bound
physical sockets to one plus twice the slot limit. Release exactly once on error, timeout or either
peer closing. Limit connection attempts per installation and source in addition to concurrent slots.
Atomically reserve the actual WS message payload bytes before queuing a forward in either direction.
Count each payload once at outbound handoff, including handshake envelopes, record overhead and
Base64 expansion. Return an unused reservation on drop. Keep outstanding reservations charged during
owner recovery until their disposition is known. Exclude TLS/WS headers, TCP retransmissions and
separately rate-limited control messages. Clear bounded buffers on close. Disable per-message
compression. Apply per-node memory/queue limits as well as installation limits.

Enforce slot and fixed UTC-window byte budgets across all owners for an installation at that relay.
Reconnects, token rotation, node changes and process restarts cannot reset a live window. Reject
traffic when ownership or remaining budget cannot be established. Reject a whole over-budget message
before forwarding any of it. Healthy installations keep their own budgets. MR2 uses small
configurable limits in tests. Official amounts, window length and regional budgets are operations
decisions. MR2 supports persistent metering on one node. Multi-node admission requires a shared
transactional store and fenced route ownership.

| Condition | Wire result and endpoint action |
|---|---|
| Invalid query/version/subprotocol, bad installation bearer, unavailable route, duplicate peer | Before upgrade use HTTP `400`, `401`, `404` or `409` respectively. Return the same unavailable result for unknown/offline routes. An ownership reroute (`409` with `x-reroute-target` in Paseo) is internal to the trusted relay edge. Clients never follow a credential-bearing cross-origin redirect. |
| Exhausted installation limit or node capacity | Before upgrade use `429` with `Retry-After` for installation quotas, `503` for overload. On an open socket close `1013` with a bounded reason (`quota` or `busy`). Back off with jitter. A WebView may only observe a connection failure. |
| Invalid control/hello, oversized WS payload, owner restart, normal closure | Relay uses `1008`, `1009`, `1012`, `1000` respectively (`1001` for a departing peer). Internal endpoint failure may close `1011`. A relay close is a transport observation, never an approval, revocation or RACP result. |
| Endpoint security failure | Unsupported protection closes locally with `4002` on the phone or `1008` on the desktop. Record failure closes `4003` on the phone or `1011` on the desktop. Failed inner authentication closes `4001`. Reasons are generic. A relay can replace a close code. Surface the locally detected cause and require a fresh channel. |
| Authenticated operation rejected | Return the base RACP JSON-RPC error with `error.data.code`, `retriable` and a desktop trace ID inside Noise. Only a verified endpoint result may settle a command. |

**Version lock.** MR2 starts from Elixir
`getpaseo/paseo-relay@5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2` (Mix 0.1.0). The endpoint reference
is `getpaseo/paseo@1c479d7b3d651004279abf653c37453a9792f3c3` (`@getpaseo/relay` 0.16.2). Record
upstream and fork commit, dependency locks and conformance-vector revision with the build. Official
and self-hosted deployments use the same image pinned by digest. Preserve Apache-2.0, applicable
notices and modification notices. An incompatible change needs a distinct protocol/profile version
and interoperability evidence.
[Elixir relay baseline](https://github.com/getpaseo/paseo-relay/tree/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2)
·
[Endpoint baseline](https://github.com/getpaseo/paseo/blob/1c479d7b3d651004279abf653c37453a9792f3c3/docs/relay-endpoint-security.md)

## 2. Protected endpoint channel

Use `Noise_NK_25519_ChaChaPoly_SHA256` (revision 34). The phone is the initiator with the desktop
static X25519 public key pinned from the QR. Both peers generate a fresh ephemeral per channel. The
exact prologue is ASCII `omp-desktop/mobile-relay/1` with no terminator. NK authenticates the
desktop at message 2. Phone identity is established in section 4. Both ends require protected mode
on the first and every later connection. Plaintext, Paseo's prologue and the legacy NaCl box
construction are incompatible. [Noise Protocol Framework](https://noiseprotocol.org/noise.html)

1. Send a text JSON `e2ee_hello` with `type`, `key` and `protected:{v:1,message:…}`. The message is
   standard padded Base64 of NK message 1 (`e, es`). In this profile `key` is canonical padded
   Base64 of its first 32 bytes, the public ephemeral validated by the relay. The desktop checks
   equality and rejects invalid keys. It performs no legacy key agreement.
2. Reply with text JSON `{type:"e2ee_ready",protected:{v:1,message:…}}` containing Base64 of NK
   message 2 (`e, ee`). Each Noise payload is two bytes, version `0x01` then flags. Bit 0
   offers/selects binary ciphertext. All other bits must be zero and selection must be a subset of
   the offer. Ignore unauthenticated outer capabilities. Verify the reply before sending
   credentials, subscriptions or commands.
3. Bound each handshake envelope to 4 KiB and the handshake to 10 seconds from data-channel
   establishment. An identical retried hello on the same socket may get the identical cached ready
   without resetting keys or counters. A changed hello or an unexpected handshake transition fails
   closed. Ignore only an identical duplicate ready. A reconnect always starts a new handshake.

**Record encoding.** One WS message carries one complete protected record for one UTF-8 JSON
message. With the authenticated binary bit selected, send a binary WS message with encrypted frame
kind `0x01`. Otherwise send canonical padded Base64 WS text with encrypted kind `0x00`. Reject a
wire/kind mismatch. After `Split`, the phone sends with the first cipher state and receives with the
second. The desktop reverses them. Each direction starts its own counter at zero. Reserve the nonce
in send order before any asynchronous write. Increment the receiver counter only on successful tag
verification. Use Noise ChaChaPoly's 96-bit nonce (four zero bytes then uint64 little endian), empty
transport AD and a 16-byte tag. Close before counter exhaustion.

```text
chunk plaintext = kind:u8 || flags:u8 || totalLength:u32be || data
record          = (ciphertextLength:u16be || AEAD(chunk plaintext))+
```

Flag bit 0 means FIRST, bit 1 FINAL. A chunk has at most 65,513 data bytes. Require exactly
`max(1,ceil(totalLength/65513))` chunks, full non-final chunks, matching kinds/lengths and flags in
their exact positions. Check actual wire length and negotiated limit before allocating the claimed
total. For a plaintext size N the binary record is `N + 24 × chunks` bytes. Base64 occupies
`4 × ceil(recordBytes/3)` bytes. The endpoint cap is 1 MiB of **UTF-8 bytes** per JSON message, or
the smaller negotiated RACP limit. At 1 MiB that permits 1,048,984 binary or 1,398,648 Base64 bytes.
Apply pre-decode and WS reassembly limits. The upstream outer ceilings of 64 KiB for control and 32
MiB minus 14 bytes for data never enlarge the endpoint cap. Prompt text is limited to 256 KiB.

Authenticate and assemble the entire record before dispatch. A bad tag, duplicate, gap/reorder,
reflection, invalid metadata, trailing bytes, partial chunk, oversize or invalid UTF-8 closes the
channel and discards the whole record. No partial RPC or counter resynchronization is permitted.
Release queues and ephemeral keys on close.

**Library and conformance.** Share the pinned Paseo TypeScript Noise state machine
(`packages/relay/src/noise`) and protected record codec, with a protected-only wrapper for the OMP
prologue and envelopes. Use the baseline’s 2.4.0 versions of `@noble/curves` X25519,
`@noble/ciphers` ChaCha20-Poly1305 and `@noble/hashes` SHA-256/HMAC in Electron and the bundled
Capacitor WebView. The upstream public wrapper fixes Paseo's prologue and carries legacy
negotiation. Import only the protected modules. The same byte implementation runs with `Uint8Array`,
`TextEncoder`, fatal `TextDecoder` and the platform CSPRNG (`crypto.getRandomValues`) on both mobile
OSes. This avoids dependence on WebView support for WebCrypto ChaCha20-Poly1305. Native storage and
the user authentication described in section 4 protect the device credential. The relay supplies no executable app code.

MR3 must match both published `cacophony.txt` and `noise-c-basic.txt` NK cases in the pinned fixture
using their original prologues. Compare message 1/2, both directions' ciphertext and the handshake
hash where supplied. Use the independent OMP known answers below for the project prologue, first
auth record and chunk boundaries. Compare byte for byte in Node and, in MR4, iOS/Android WebViews.
Exercise invalid tags, replay, reflection, reordering, truncation, length caps and downgrade before
any RPC callback. These are acceptance requirements.
[Pinned third-party vectors](https://github.com/getpaseo/paseo/blob/1c479d7b3d651004279abf653c37453a9792f3c3/packages/relay/src/noise/fixtures/nk-25519-chachapoly-sha256.json)

**OMP known answers.** Use `init_ephemeral`, `resp_static` and `resp_ephemeral` from the first
pinned fixture case with this profile's prologue. Both handshake payloads are hex `0101`. Run each of the three
record cases independently from the same test split with the phone's send counter at zero. Encode
the auth preface as compact UTF-8 JSON, no whitespace or newline, in field order
`type,v,relayUrl,serverId,connectionId,token`. The values are `"auth"`, `1`,
`"wss://relay.invalid/ws"`, unpadded base64url of sixteen `00` bytes, unpadded base64url of sixteen
`01` bytes, and `"vector-only"` (an invalid credential). Each boundary input is a quoted ASCII
string of `a` characters whose length **including the quotes** is the listed data length. Use binary
frame kind for all three records.

| Output | Expected hex |
|---|---|
| NK message 1 | `ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944cc40b99291aa934f1997586f3b5852e6b4f4` |
| NK message 2 | `95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843c2d5457076f4fb1b6a905b59928266306285` |
| Final handshake hash | `edc1efe3e2c3739a509ed6014c3246832589e63fdd9744f78113fd957a8bc3aa` |
| Auth record (155 plaintext / 179 wire bytes), SHA-256 | `974e656fd9c3279da23cfe8cdc01dc144599ce45339f7fa515b65dc79f9e5eac` |
| 65,513 data bytes (65,537 wire), SHA-256 | `47fd12bb274c6de466b60d5a57bca8ceea5ae97cc278738f83147d72e91ef9df` |
| 65,514 data bytes (65,562 wire), SHA-256 | `9321a3e903cbdc209c576f2a14d8b551c883c5995a4a063d950d59684129f024` |

## 3. Pairing offer and desktop consent

Remote access defaults off. In Settings → Mobile remote access, enter a custom canonical WSS
endpoint. Before enabling it, show the relay origin and explain that the operator sees IP addresses,
anonymous routing identifiers, public handshakes, timing and traffic volume. End-to-end encryption
prevents it from reading messages, tool output or phone credentials. Declining leaves the desktop
offline. After consent, register the route, wait for control registration and display a locally
generated QR. Official relay presets are deferred to MR6.
The bundled scanner reads `omp-desktop://pair#offer=<unpadded-base64url(UTF-8 JSON)>` directly
from the QR bytes. This format needs no browser navigation or OS URL handler. The query is empty.
The fragment contains the entire offer.

| Field | Required interpretation |
|---|---|
| `v`, `relayUrl`, `serverId` | Integer `1`, canonical WSS endpoint and S from section 1. Reject unsupported versions, duplicate/missing fields or invalid encodings. |
| `desktopPublicKey` | Canonical padded Base64 of the desktop's 32-byte static X25519 public key. Reject invalid/low-order keys. Pin it with the relay URL and S in the phone's pairing record. |
| `pairingToken`, `expiresAt` | Host-issued `ppt1.` token (24 random bytes) and UTC RFC 3339 expiry, at most five minutes from issue. The desktop enforces expiry and atomic single consumption. Issuing a replacement invalidates the earlier offer for that route. |
| `minimumSecurityMode` | Exactly `"protected"`, including on a first scan. A different key, operator or route requires an explicit new pairing. |

Parse locally. Never navigate a WebView to the link, load a relay-supplied page, send the fragment
to HTTP, log it or persist the code after exchange. Display the relay origin and the hex SHA-256
fingerprint of the raw desktop public key for comparison with the desktop. A replaced QR is a different trust
decision. Disabling remote access closes all relay sockets and invalidates open offers. Previously
paired devices can reconnect only after the desktop explicitly re-enables that relay and their
grants still exist.

## 4. Encrypted authentication and RACP admission

The first application record sent by the phone after verified ready is a **transport preface**,
UTF-8 JSON `{type:"auth",v:1,relayUrl,serverId,connectionId,token}`. Bound it to 4 KiB and 10
seconds. The desktop compares the first three routing values to its own configured route and data
socket. The desktop generates its static key once and scopes offers and issued grants to the
canonical relay URL, S and static-key fingerprint. Reject duplicate auth, pipelined RPC before
acceptance, missing/extra fields, unknown or revoked credentials. Close on failure. Never put the
token on the relay upgrade, in the query, subprotocol, control channel or Noise handshake payload.

1. The desktop relay adapter supplies `DeviceTokenAuthenticator.authenticate` with the in-memory
   equivalent of `authorization: "Bearer <token>"`, `urlHasToken:false` and a desktop-generated
   connection identifier. Use the returned `ConnectionAuth`, verify the stored enrollment
   origin/route/key binding, and pass it with a decrypted `ServerConnectionTransport` to
   `RacpServer.accept(auth, transport)`. Send protected `{type:"auth_ok",v:1}` only on admission.
   The adapter gates traffic during the transition. An invalid bearer may receive a protected
   `auth_error` with `code:"UNAUTHORIZED"` before close. Public closes reveal no token status.
2. The first **RPC** is `connection/initialize` (RACP `1.0`, `bindings:["RACP-WS"]`). Require its
   result and `notifications/initialized` in order within the normal 10-second deadline. Both results advertise `capabilities.mobileRelayProfile=1`.
   For a device also advertise supported features and the binding’s effective policy (`applyCeilingToPairedDevices:true`, `approvalLifetimeMs:120000` as a
   tool maximum). A pairing result exposes bootstrap capabilities only. Reject an incompatible
   profile. Desktop-generated RACP connection IDs are independent of C. Pairing principals have no
   application roles.
3. A valid `ppt1.` preface permits only initialization and `connection/pair({deviceLabel})`. The
   handler uses the authenticated pairing hash, checks its scope and expiry again at exchange, and
   atomically consumes it and creates one `owner` device record. Return
   `{deviceId,deviceToken,roles}` once inside Noise. The pairing connection never becomes
   privileged. Close after the result and reconnect from scratch with the `pdt1.` device token (32
   random bytes) in the preface. A lost exchange response requires a new offer. The desktop lists
   the issued device for revocation. If the phone receives the grant but cannot seal it, it shows
   the device label and asks the user to revoke that entry in the desktop settings device list before pairing again.
4. Persist only SHA-256 token digests in the desktop credential store. Store the desktop static
   private key separately in OS-protected product storage. Bind the device grant to its desktop and
   relay enrollment origin. Phones store the bearer in iOS Keychain or encrypted under an Android
   Keystore key. Require a secure lock screen and a strong biometric or device credential, per-use
   where the OS supports it. On Android 30+ bind a BiometricPrompt CryptoObject to a per-operation
   key accepting BIOMETRIC_STRONG or DEVICE_CREDENTIAL. On API 24–29 choose the mode at pairing.
   An enrolled strong biometric uses a per-use CryptoObject. Otherwise explicitly confirm the
   system device credential for each unlock, then decrypt immediately with a key valid for at most
   15 seconds. Store the public mode alongside the AEAD-protected pinned route and bearer. Clear
   transient credentials when the connection closes. A missing secure lock or invalidated key
   requires pairing again. Exclude Web storage, backups, logs and crash reports. Changing the
   desktop key or relay also requires a new QR.
5. Desktop device management lists `deviceId`, bounded user label, roles, origin, creation, last
   seen and revocation time. Revoking a device durably invalidates its grant, closes **all** its
   live channels/subscriptions and cancels its queued turns. Serialize revocation against mutation
   admission and recheck at dispatch. Other devices stay paired. A previously running turn follows
   desktop incident/stop policy. Late events never restart it.

QR exchange accepts a nonblank device label of up to 80 Unicode code points without control
characters. Its owner grant covers every current and future OMP session on the issuing desktop.
Existing grants that enumerate session IDs keep their scope. Grant management remains available
offline, including for previously selected relay origins. Startup completes interrupted queue
cleanup after restoring the broker. Replacement, expiry, exchange, disable and process exit each
invalidate the outstanding offer. After a renderer reload, generate another QR to display it.

Before exchange, the Android scanner shows the relay origin and desktop public-key fingerprint for
the user to compare with the desktop.
Backgrounding or locking destroys an authenticated document and its socket. The system device
credential sheet on older Android opens before the pairing exchange or transport reconnect. The
desktop sends a protected `auth_error` with `UNAUTHORIZED` on revocation. A network disconnect
preserves the sealed record for a new, authenticated unlock.

## 5. Phone operation catalog

The following allowlist is evaluated at the desktop **before** generic dispatch, including for
`owner`. Viewer reads only authorized OMP sessions. Controller and approver each imply viewer and
are independent. QR pairing issues owner, which includes both roles inside this profile. Enforce
session, project, turn/request ownership and revision for every operation. Filter events, snapshots
and model views by the same grants. Project, engine and runtime version come from the session's
creation binding. The phone's current selection cannot redirect a running turn.

| Phone action | RACP operation | Minimum role and desktop source |
|---|---|---|
| Connect or pair | `connection/initialize`, `connection/pair`, `connection/ping` | Authenticated. Pair is restricted to the pairing principal. Ping is for initialized devices. |
| See sessions, status, active/queued turns | `session/list`, `session/get`, `session/attach`, `turn/get` | Viewer. Join desktop session summaries with OMP status and the Agent Host queue. |
| Live transcript, tool details and replay | `events/subscribe`, `events/ack`, `events/unsubscribe`, `session/history` | Viewer. Session events carry structured items. Host-scope subscriptions carry only authorized session list changes. |
| Browse child agents and their transcript | `subagent/list`, `subagent/read` (new) | Viewer. Use the bound OMP session's child registry and native recording. |
| Send or queue text, steer the displayed running turn | `turn/start`, `turn/steer` (new) | Controller. Use Agent Host admission and desktop `agentSteer(expectedTurnId)`. `turn/prioritize` only reorders queued entries and is outside the phone catalog. |
| Stop current execution | `turn/interrupt` (immediate stop), `turn/stop` (graceful request under the base contract) | Controller. Address the displayed turn ID. OMP currently routes both to runtime stop. The phone’s Stop action uses interrupt and waits for confirmed termination. An interrupt cancels its stream, tools and owned subprocesses. Report the actual terminal outcome. |
| Decide a tool request | `approval/respond` | Approver. Offer `allow-once` or `deny` from the live waiter. No session-wide tool grants in the phone profile. |
| Answer a question card | `input/respond` | Controller. Project question ID, options, `multiSelect` and `allowCustom`. Accept only offered selections, allowed custom text or `null` to skip. |
| Read and decide a plan | `plan/pending` (new), `approval/respond` with `kind=plan` on the request | Viewer reads, approver decides. Host-core plan state and `plans.resolve` own the transition. |
| See current/available models and request a session model or mode change | `session/models` (new), `session/configure` | Viewer reads, controller requests. Desktop resolves the configured catalog and validates the change for the bound session. |

**Contracts for MR3.** The base `RequestContext`, `RemoteError` and mutation idempotency rules
apply. Use `context.idempotencyKey` on mutations and `context.expectedRevision` wherever a decision
depends on a displayed revision. Coalesce identical retries per device/session and return the
original outcome. Reusing a key with different content returns `IDEMPOTENCY_CONFLICT`. Reconnect
never resubmits an in-flight mutation automatically.

- `session/history({sessionId,beforeItemId?,itemId?,limit?}) → {items,hasMore,revision}` reads
  `sessionGet → withOmpHistory → readHistory`. Attach returns the latest bounded native page. Send
  its oldest stable item ID to fetch the preceding page **exclusive** of that ID, oldest first
  within a page. With no ID use the snapshot boundary in section 7.6 of the base contract. Cap at
  200 items and the negotiated byte budget. Translate stable IDs to native windows on the Host,
  deduplicate live/native replacements by ID and preserve message/tool identity, parent call, agent
  name, structured result and error. An invalid boundary returns `CURSOR_EXPIRED`, an unavailable
  recording returns an explicit read error. Mark a redacted or size-limited detail as such. A
  truncated live event points to its stable native item. The same read with an exclusive `itemId`
  selector (instead of `beforeItemId`) returns that single item under the frame limit, or a bounded
  redacted projection marked `truncated:true` if the full detail exceeds it. A completed live message may carry an opaque native lookup ID and its provisional `liveItemId`. Resolve the lookup on the active branch and return the durable row ID. An absent or ambiguous match expires the cursor. Native rows omit `turnId` when the recording does not supply it.
- `subagent/list({sessionId,cursor?,limit?}) → {children,nextCursor?}` returns bounded entries with
  child ID, parent tool-call ID, name and status.
  `subagent/read({sessionId,subagentId,cursor?,limit?}) → {items,nextCursor?,reset}` returns
  chronological structured child rows. The Host maps an opaque child- and recording-scoped cursor to
  native `fromByte/nextByte`. Start at the beginning without a cursor, advance only over complete
  returned rows and honor the frame budget. On replacement/truncation return `reset:true` and
  restart that child's display. Wrong-session IDs are inaccessible. A client cannot supply a
  filesystem path.
- `plan/pending({sessionId,bodyCursor?}) → {plans,revision}` projects only open `kind=plan`
  proposals from `plans.pending`. Each has `approvalId=proposalId`, submitting `turnId`,
  `toolCallId`, `version`, title, question, reviewed Markdown, `expiresAt` and
  `allowedPermissionModes`. Preserve the exact reviewed version. If the UTF-8/JSON byte budget
  requires multiple pages, return a complete-character Markdown segment, its byte offset, the
  SHA-256 of the full UTF-8 body and a `nextBodyCursor` bound to session, proposal and version. Pass
  this as `bodyCursor` for the next segment. The final segment omits the cursor. Discard partial
  content on a stale version. Enable approval only after assembling and displaying the complete
  matching body. Fold `plans.changed` into sequenced `approval.requested/resolved` and
  `session.changed` events keyed by proposal ID/version.
  `approval/respond({approvalId,decision,permissionMode?,context})` resolves the stored identity
  through `plans.resolve`. Approve requires one offered mode, reject has none. The Host fills in
  session, submitting turn, tool call and version from the authorized proposal. A goal or generic
  `SubmitPlan` tool result cannot authorize a plan.
- `turn/steer({sessionId,expectedTurnId,text,context}) → {accepted:true,turnId}` compares the active
  turn at delivery, applies section 7 and injects text once. Finished, replaced or absent current
  turn returns `CONFLICT`. Never enqueue implicitly or target the next turn. Stop/interrupt also
  check the requested turn at dispatch. An already terminal target is a no-op returning its state.
- `session/models({sessionId}) → {current,options,allowedModes,revision}` returns current
  provider/model IDs, labels and thinking level plus selectable bindings and their supported
  choices. Omit keys, base URLs, secret references and raw provider configuration.
  `session/configure` accepts only the displayed `mode/providerId/modelId/thinkingLevel` fields and
  concurrency context. A stale revision returns `CONFLICT`, an unsupported combination
  `CAPABILITY_UNAVAILABLE`, a disallowed change `FORBIDDEN`. On success return the updated
  session/revision and refresh the model view. Configuration and model execution happen on the
  desktop.

**Desktop-only operations.** Deny settings, provider/secret management, plugins/marketplace/panels,
memory/skills/rules, OS actions such as Reveal in Finder, changing the remote ceiling, and project
management. Deny `project/*` (including `project/register`), `workspace/*` (including
`workspace/diff`), diff/file access, `terminal/*`, `attachment/*`, attachments embedded in
`turn/start`, `tools/advertise`, `tool/execute`, child stop, goal approval and every unlisted
session/queue mutation. Keep goal proposals and their decision controls outside phone snapshots and
events. Reject unlisted methods before side effects (`METHOD_NOT_FOUND`), unavailable payload
features with `CAPABILITY_UNAVAILABLE` and insufficient roles with `FORBIDDEN`. Apply this filter to
notifications, server requests and event payloads too. Accept no generic IPC or `host.proxy`
forwarding.

## 6. One terminal outcome for approvals and input

In a mobile attach snapshot, `pendingApprovals` contains live tool waits and `pendingInputs`
contains live ask cards, including each question’s `allowCustom`. The mobile addition
`pendingPlans` contains the proposal identities, versions and expiry from `plan/pending` at the
snapshot cursor. Fetch the full body by that version before approving. Use one card per request or
proposal ID across the snapshot and events. Display unknown structured tool results through a
bounded generic view. Keep `result.content`, `details`, `isError` and child ownership when available.

The component actually waiting owns completion. For OMP tool and ask frames it is the live desktop
OMP bridge for that session/generation/frame. For plans it is the durable host-core proposal
transaction. The broker indexes and publishes these owners' results. Both desktop IPC and phone RACP
submit to the same owner. A cold attach reads open OMP requests **for the authorized session**.
Index resurfaced IDs once. Rust `permissions.pending` alone cannot enumerate OMP waits.

- The owner publishes a request with its stable ID, session, owning turn, revision, actual
  `expiresAt`, bounded redacted context (`toolCallId` and argument preview when available), and
  allowed choices. Show native approvals without a descriptor as a generic high-risk request. Both
  clients render deadlines from this timestamp.
- For a mobile-enabled OMP tool wait use a maximum of **120 seconds** from creation, or an earlier
  runtime deadline. If a native wait supplies no deadline, the desktop enforces this cap and
  delivers the denial. The 30-minute remote broker default would outlive the blocked gate.
  Attaching, resurfacing, disconnecting or answering on another device cannot extend a wait. Ask
  cards follow the actual input waiter's lifecycle. A mobile input carries its request revision and
  omits `expiresAt` when the waiter has no deadline. For a plan use the host-core proposal's own
  absolute expiry (currently 30 minutes). It can survive the submitting turn. A tool timeout never
  expires a pending plan.
- Atomically validate device role/scope, request identity and generation or proposal version,
  allowed decision, revision, expiry and ceiling. The first valid answer accepted by the waiter
  wins. Publish one sequenced `approval.resolved` with `status=resolved` and the accepted
  decision/mode, or `expired` on deadline or `canceled` on an interrupted wait. For input publish
  one `input.resolved`. Fan out the same result to both UIs immediately, even while the turn waits
  on another card. A failed delivery to a vanished waiter cannot be reported as an approval.
- A second authorized response to the same settled request returns its stored outcome with
  `alreadyResolved:true`. If only staleness/expiry can be established return
  `APPROVAL_STALE`/`APPROVAL_EXPIRED`. Turn cleanup cannot overwrite a decision. Plan approval
  queues its execution once in the same durable transition, and rejection starts none. A desktop
  restart consults the current proposal state, including interrupted/expired rows, before offering a
  button.

## 7. Permission ceiling at the OMP tool gate

The desktop records the trusted ingress (`relay`) and device origin. Every relay-enrolled device and
every command through this binding is ceiling-bound, including `owner` and `approver`. The desktop
alone configures `remoteMaxPermissionMode`, default `ask`. Order is `ask < accept-edits < auto`. Settings requires confirmation before a raise and applies changes to subsequent admissions immediately. At
admission compute the lower of the session policy and the ceiling. Capture this maximum, device and
origin with the turn/queue entry. At actual dispatch apply the lower of that captured maximum, the
current session policy and the current desktop ceiling. Report the mode the OMP gate actually
enforces.

| Path | Required enforcement |
|---|---|
| Start, dequeue, retry or restart | Pass the narrowed `permissionMode` through `agent-host-bridge → agent-ipc → ompSessions.prompt` to trusted OMP execution policy. Revalidate the device on promotion and never widen on restore. Refuse execution if the runtime cannot attest/apply the bound before tools start. |
| Steer, including a promoted block | Check the expected running turn at the OMP boundary. Tighten a wider active turn for its remaining tool calls before injecting any phone text, or return `FORBIDDEN` without delivery. A later local action cannot shed that turn's bound. |
| Session configuration | Model/mode changes use desktop validation. Reject direct `permissionMode` writes from the phone and any indirect widening of the current or queued work. Refuse a busy reconfiguration that would drop the enforced policy. |
| Plan approval and tool decisions | Offer only modes permitted by session policy and ceiling. Reject an out-of-bound explicit selection before `plans.resolve` changes durable state. Carry the bound and device attribution into the plan's queued execution and its gate. Enforce tool policy, including delegated work, before side effects. A cached session grant cannot bypass a stricter remote gate. Persist any submitting turn’s remote bound with its proposal even after that turn ends. Treat a phone’s free-text answer fed back to a running model as remote input under the same steering rule. |

MR0 identified two required MR3 changes. `DeviceTokenAuthenticator` currently sets
`pairedDevice:true` and `RACP_DEFAULT_POLICY.applyCeilingToPairedDevices=false` exempts it. Derive
the mandatory relay rule from trusted ingress/enrollment and disable any approver override there.
The bridge can compute an override today, but the OMP branch in `agent-ipc.ts` omits
`permissionMode` when calling `ompSessions.prompt`. A returned `effectivePermissionMode` or a phone
confirmation is insufficient evidence. MR3 must demonstrate actual tool blocking under a looser
durable session, including the queued, steered and approved-plan paths.

## 8. Disconnect and recovery

Key state by desktop identity, authorized device, stream scope and session. Persist the last
**applied** contiguous `{epoch,sequence}` per stream, then `events/ack`. Neither a transport ID nor
`afterSequence` is an acknowledgment. Reconnect to the pinned relay, verify a fresh NK handshake and
device token, initialize, then `events/subscribe({scope,sessionId?,after})`. Scope sequence
continuity to the authorized mobile event view. Assign visible sequences after filtering, and start
a new view epoch on a scope change. Hidden sessions or event types cannot cause spurious replay
gaps. Within one epoch and the retained window, apply sequenced events greater than the cursor
exactly once, in order. Suppress duplicates and resync on a gap. The Agent Host keeps up to 10,000
events per stream for up to 24 hours in memory.

On `replayComplete:false` (`resyncReason:"epoch"`, `"evicted"` or `"ahead"`), on first attach or
loss of the local cursor, mark the view as resynchronizing. Acquire a fresh `session/attach`
snapshot and its cursor. The desktop must build a consistent cut of session/queue/active items, the
newest page of OMP native history, scoped open tool/input requests, and pending plans from their
actual owners. Use a sequence/revision fence and retry a snapshot raced by owner changes. Replace
obsolete cards, drop obsolete drafts and reload child lists/pages on demand. Subscribe after that
snapshot cursor, buffering racing live deliveries until installation, and repeat if the window moved
again. Refresh the scoped session list for a host-stream reset. Reconcile with stable IDs/revisions
before enabling decisions.

`item.delta`, `tool.progress` and `turn.activity` (including model-round status and child progress)
are live-only. Their `afterSequence` anchors placement. Show offline/reconnecting state, discard
ephemeral spinners and incomplete token animations, then render active snapshot and final structured
items with their child ownership. Display any unavailable interval or truncated detail explicitly.
Never fabricate missed deltas or treat loss of the phone connection as a stopped turn. Slow
receivers drop ephemeral updates first, then receive `events/closed` with `CLIENT_TOO_SLOW` and a
safe cursor. Desktop execution continues independently.

### Android session view

An unlocked OMP Remote keeps the session list, transcript, drafts and applied cursors in the current foreground document. Returning from the background or screen lock requires a new system unlock. A network loss within that document retains the authorized selection. A single supervisor closes the old socket and uses jittered reconnect delays. A protected ping detects an unresponsive socket. The view shows transport health and synchronization separately and disables decisions until the selected session has caught up. It marks the interval of missing live output even after successful replay. A replaced snapshot clears drafts and child cursors. A disconnect never dispatches a pending mutation again.

The session list uses the creation-bound project label, host status and queued count. Authorized queue and waiter changes also invalidate the host list. Switching the selected session retires its subscription. The transcript opens on the newest native page. Earlier pages preserve the visible reading position. Tool rows retain structured detail and errors. Child recording resets have a visible notice. Markdown is sanitized, raw HTML and remote image loads are suppressed, and opening an HTTP(S) link requires confirmation before launching the system browser.

Tool and input cards retire on their owner's resolution or deadline. Explicit skips send a null answer. Plan review checks the proposal identity, version, consecutive UTF-8 byte offsets and the full SHA-256 before offering the returned execution modes. The composer addresses the displayed turn for steering and interruption and suppresses submission during IME composition. Model changes display the desktop-confirmed binding.

[Planned MR2–MR4 scenarios](../06-delivery/04-e2e-test-plan.md#r30-mobile-remote-control)

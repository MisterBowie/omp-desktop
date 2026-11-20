# ADR 0334: Mobile remote control through an end-to-end encrypted relay

- Status: Proposed on 2026-11-19, revised on 2026-11-20. Not implemented.
- User decisions on 2026-11-19: mobile remote control is available to every
  user without running their own infrastructure, and a user may run their own
  relay instead; the project operates official relays in Hong Kong/overseas and
  in mainland China; the phone client is a Capacitor app; R12 keeps
  `packages/agent-host` and `packages/racp`.
- User decisions on 2026-11-20: the phone is a remote controller and display
  for desktop sessions, the way Paseo's app is; it never calls a model or runs
  an agent. The project builds its own protocol, relay and app (approach A)
  rather than adopting OMP Collab.
- Amends: ADR 0205 decisions 5 and 6, and D385 as restated in
  `05-security/02-remote-control-security.md` §3.1 and §8.
- Related: ADR 0004, ADR 0205 (D373 / D374 / D375 / D385), ADR 0285, ADR 0286,
  ADR 0331, `02-architecture/05-remote-agent-control.md`,
  `03-runtime/19-remote-agent-control-protocol.md`,
  `05-security/02-remote-control-security.md`.

## Context

OMP runs on the desktop as an `omp --mode rpc-ui` child process. The desktop
stays the Agent Host that owns sessions, tools, permissions, models and
provider secrets. The phone shows those sessions and sends control actions
to them.

The repository already holds most of the session half of that design:

- `packages/agent-host` owns admission, the turn queue, approvals and a
  cursor-addressed event log. The desktop drives it through
  `apps/desktop/electron/main/agent-host-bridge.ts`, which reaches sessions
  through the existing IPC handlers, so OMP sessions are queued and ended
  through it today (`bootstrap/omp-sessions.ts`).
- `packages/racp` implements the RACP JSON-RPC server and client over an
  injected transport (ADR 0285 decision 1), Host-issued device tokens stored
  as SHA-256 hashes, and single-use pairing tokens exchanged through
  `connection/pair`.
- `RACP_OPERATIONS` in `packages/shared/src/racp.ts` defines 40 operations
  covering sessions, turns, events, approvals, input, attachments, workspace
  reads, diffs and terminals.

It was built for the opposite direction: a desktop reaching a headless
`pi-host` over an SSH tunnel, with the server accepting loopback peers only.
ADR 0331 retired that `pi-host` product entry. D385 made remote control
user-local by construction: the project never operates a Gateway or an
identity service, and a Gateway, if any, is self-hosted and authorizes
routing with Host-issued credentials and a signed route context
(security §3.3).

The user wants every user to be able to connect a phone without running
their own infrastructure, while keeping a self-hosted option. That requires a
relay the project operates. A relay that authorizes or reads RACP traffic, as
the ADR 0205 Gateway does, would let the project operator read every user's
prompts, tool output and file contents, and forge approvals.

Two existing systems were reviewed on 2026-11-20:

- **Paseo** (`getpaseo/paseo`, `getpaseo/paseo-relay`, Apache-2.0). A daemon
  runs the agent CLIs; the phone app (Expo), the CLI and the desktop window
  are all clients of one WebSocket protocol. The daemon dials out to
  `relay.paseo.sh:443`. The pairing QR carries the server id, the daemon's
  static X25519 key and the relay endpoint in a URL fragment. Endpoints run
  `Noise_NK_25519_ChaChaPoly_SHA256` with counter nonces. The phone holds no
  long-lived key: the offer, plus an optional daemon password sent inside the
  channel, is the credential, so there is no per-device revocation. Relay is
  off until the user consents at pairing. The daemon sends push through
  Expo's push service directly; payloads carry titles, terminal names and
  working directories in plaintext. The relay is a self-hostable Elixir
  service that routes by `serverId` and `connectionId`.
- **OMP Collab** (`/collab`, `packages/collab-web`, `docs/collab.md` in the
  pinned runtime). A session is shared through the content-blind relay
  `wss://my.omp.sh` under AES-256-GCM, with the room key in the URL fragment;
  a browser client shows the live transcript, tool cards and subagents, and a
  full link can prompt, interrupt and answer host `select`/`editor` requests.
  It is wired only into the interactive TUI (`collab/host.ts` takes an
  `InteractiveModeContext`; `modes/rpc` has no Collab code), so desktop
  sessions cannot host it without an OMP patch. The desktop's tool approvals
  are `select`/`confirm` extension UI requests
  (`packages/omp-runtime/src/session/approval-protocol.ts`), which Collab
  forwards to every full-link guest, first answer wins. The production relay
  is not distributed for self-hosting.

The desktop window talks to Electron Main over 264 IPC channels (240 invoke,
24 event; `IPC` in `packages/shared/src/protocol.ts`), not over a network
protocol. A phone feature therefore exists only once a RACP operation backs
it. Paseo reaches phone parity cheaply because its desktop window is already
a network client; this product is not.

## Decision

1. **The desktop is the Agent Host, and both ends dial out.** The desktop and
   the phone each open an outbound WSS connection to one relay. The desktop
   still opens no listener, so ADR 0286's "the desktop cannot open a network
   listener" rule and security §7 hold unchanged. A direct LAN path is
   deferred. Relay access stays off until the user pairs a first device and
   consents, as in Paseo.

2. **The relay is blind and untrusted.** It forwards opaque frames between a
   desktop route and the device connections paired to it. It is not the ADR
   0205 Gateway: it holds no route context, authorizes no session operation,
   and cannot read or forge a RACP frame. It sees only route ids, peer
   addresses, timing and frame sizes. The official relays and a self-hosted
   relay run the same open-source program and container image. Whether that
   program is `paseo-relay` used unmodified, a fork, or a compatible
   implementation is decided from the MR0 evaluation.

3. **End-to-end encryption follows Paseo's construction.** Each connection
   runs `Noise_NK_25519_ChaChaPoly_SHA256` inside the relay connection, keyed
   to the desktop's static X25519 key, with a fresh phone ephemeral key per
   connection and counter-nonced records. A record failure closes the
   channel. The pairing QR code carries the relay URL, the desktop route id,
   the desktop's static public key and a single-use, expiring pairing token,
   in a URL fragment. The frame format, chunking and the prologue are fixed
   in the protocol spec, using an audited Noise library or one checked
   against published test vectors.

4. **Device identity is a Host-issued token inside the channel.** After the
   Noise handshake proves the desktop, the phone calls `connection/pair` with
   the pairing token and receives a RACP device token, which it presents on
   every later connection (existing `packages/racp/src/auth.ts`). This adds
   what Paseo lacks: each phone is listed on the desktop and can be revoked
   alone. There is no account service. A relay admits a desktop route with
   an anonymous per-installation relay credential that exists only for rate
   limiting and quotas. This keeps D385's rule that only Host-issued
   credentials grant authority, and replaces its "the project never operates
   a shared Gateway" with "the project operates shared blind relays that hold
   no identity and no plaintext".

5. **RACP runs inside the tunnel.** The desktop runs `RacpServer` over a new
   relay transport in a module outside `electron/main/index.ts`. The loopback
   `RACP-WS` binding stays as it is. Desktop host operations are implemented
   over the existing main-process handlers. There is no generic IPC
   passthrough, raw `host.proxy`, or raw host-core access (security §7).

6. **The phone controls and displays; it does not reach parity.** The first
   version covers the session list, the live and historical transcript with
   tool and subagent detail, sending and steering a prompt, stopping a turn,
   tool approvals, ask-card answers, and asking the desktop to switch the
   model or mode of a session. Models always run on the desktop. Settings,
   provider and secret management, plugins and marketplace, memory, skills,
   desktop-local OS actions, and plugin panels stay on the desktop. Further
   features are added one RACP operation at a time, each with an explicit role
   and permission rule.

7. **The permission ceiling applies to relay devices.** A phone paired by
   scanning the desktop's QR code holds `owner`. The remote permission ceiling
   of security §4.3 applies to relay-connected devices with the default
   `ask`. Only the desktop can raise it; a phone cannot. Approvals from the
   phone go through `approval/respond`, bound to session, turn, request and
   principal, never through a forwarded UI dialog. The phone app keeps its
   device token in the Keychain or Android Keystore behind OS
   biometric/passcode access control.

8. **The client is a Capacitor app with bundled UI.** The UI code ships inside
   the app and is never loaded from a relay, so the relay operator cannot
   replace the code that holds the token. A relay-served PWA is not offered.
   The app reuses renderer components where their dependencies allow, through
   a RACP-backed implementation of the small API subset those components use.
   The desktop renderer keeps its Electron implementation unchanged.

9. **Push is a later phase through a project push gateway.** A Capacitor app
   cannot use Expo's keyless push service, and APNs/FCM credentials belong to
   the app publisher, so push needs a project-operated gateway. Payloads carry
   no prompt, tool, path or file content: an "action needed" kind and an
   opaque session reference, or a payload only the phone can decrypt. The
   first app version has no push.

10. **Relay region and choice are explicit.** The desktop settings offer the
    official Hong Kong/overseas relay, the official mainland relay, or a
    custom relay URL. A pairing is bound to the relay it was made on. The
    product never silently falls back from one operator's relay to another.
    The mainland relay launches only after ICP filing and the compliance
    review it requires.

## Consequences

### Positive

- Every user can pair a phone without opening ports, configuring NAT, or
  running a VPN.
- A compromised or curious relay operator, including the project, learns
  metadata only and cannot drive a session.
- The encryption follows a construction already shipped and tested by
  Paseo, and session, approval and replay semantics come from the existing
  `agent-host` and `racp` packages.
- Limiting the phone to control and display keeps most of the work inside the
  existing 40 RACP operations.

### Negative

- The project takes on operating cost and availability duties for relays in
  two jurisdictions, and later a push gateway.
- The Noise transport must be implemented on desktop and phone and reviewed;
  mistakes there defeat the design.
- Renderer components reused on the phone must be separated from desktop-only
  dependencies; MR0 measures how many.
- App Store distribution needs a developer account, review, and mainland
  China app filing for the China storefront.

## Alternatives

- **OMP Collab.** The closest existing control-and-display surface, but it is
  TUI-only, would forward desktop approvals to anyone holding a full link,
  depends on a relay the project neither runs nor can self-host, uses one
  link per session, and has no push. Not adopted.
- **ADR 0205 Gateway operated by the project.** The Gateway authorizes with
  plaintext route context, so the operator could read or forge traffic.
  Rejected for project-operated relays.
- **Desktop-served web UI over a VPN or tunnel.** Reuses the renderer as-is
  but exposes the IPC surface that security §7 forbids exposing and does not
  fit a phone layout. Rejected.
- **Chat-bot bridges (Feishu, WeCom, DingTalk, Telegram).** No app to build and
  free push, but content passes through the chat platform in plaintext. May
  return later as a notification channel.
- **VPN or Tailscale only.** Most users would never set it up, which fails the
  "every user" goal. A direct path may return later as an optimization.
- **Native Swift and Kotlin apps, or an Expo rewrite.** Native push is easier
  with Expo, but either path rewrites the UI. Rejected for the first version.

## Open evidence before acceptance

Collected in MR0 (`docs/08-mobile-remote-plan.md` in the workspace root):

- Whether OMP tool approvals reach the host-core pending permission table
  that `listPendingToolRequests` reads, or only the OMP-specific path behind
  `ompResurfaceOpenRequests` (R20). Remote approval of OMP tools depends on
  the answer.
- Whether the `agent-host` event log replays OMP structured events (tool
  details, subagents, ask cards) without loss after a disconnect.
- Which first-version features the 40 RACP operations already back, and
  which renderer components the phone can reuse.
- Whether `paseo-relay` can carry this design unmodified, and what its
  license and operation require.

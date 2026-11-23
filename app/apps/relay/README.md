# OMP mobile relay

**Modified by OMP Desktop on 2026-11-22 under Apache-2.0.**

The desktop and phone dial the same HTTP/1 WebSocket relay behind a TLS edge.
The relay routes public handshake envelopes and opaque records. Device identity,
Noise keys, RACP authorization and session audit belong to the endpoints. See the
[wire contract](../../docs/spec/03-runtime/23-mobile-remote-relay.md) and
[upstream inventory](UPSTREAM.md).

## HTTP and WebSocket interfaces

| Request | Success |
| --- | --- |
| `POST /v1/installations` with `{}` | 201 JSON containing `installationId`, `serverId` and the one-time `installationToken` |
| `POST /v1/installations/{installationId}/rotate` with current bearer | 200 JSON containing the replacement `installationToken` |
| `DELETE /v1/installations/{installationId}` with current bearer | 204 and closure of every live leg of the installation |
| `GET /ws?v=2&role=server&serverId=S` | Authenticated desktop control. Receives sync, connected and disconnected JSON |
| `GET /ws?v=2&role=client&serverId=S&connectionId=C` | One phone on a live control route, without an Authorization header |
| `GET /ws?v=2&role=server&serverId=S&connectionId=C` | The same installation's desktop attaches to that pending phone |
| `GET /health`, `/ready`, `/metrics` | Liveness, capability to admit traffic, aggregate Prometheus metrics |

Management responses use `Cache-Control: no-store`. Desktop WebSockets and credential
management use `Authorization: Bearer <installationToken>`. Both endpoints offer
`omp-relay.v1` and verify the selected subprotocol. S and C each encode 16 random
bytes as unpadded base64url. Each phone attempt chooses a fresh C. Data travels
over one pair. Closing control retires all pairs. The next control starts with
an empty sync. Use HTTPS/WSS at the selected authority. The packaged listener
speaks clear HTTP/1.1 on the private side of the TLS edge. It returns 400 for
an h2c upgrade offer and 501 for an HTTP/2 connection preface.

## Single-node persistence and quota

Mount a persistent volume at `/var/lib/omp-relay` for the life of the relay.
Use one writer per store. The image holds an exclusive filesystem lock while
the release is running. A single OTP Ledger owns its DETS table. Credentials
are 32 random bytes. The table contains their SHA-256 digests and opaque
installation and routing IDs. An installation's rotation preserves its route
and accounting keys. The marker and format record distinguish an existing
store from a new one. The ledger rejects an inaccessible or corrupt store,
makes readiness fail and closes live routes. Restore the same volume and
restart after an I/O fault.

The Ledger serializes admissions and byte reservations. A route process owns
control, both socket legs for each C and the pending deadline. Routes monitor
their sockets and the exact ledger generation. The source reserves its complete
message before queueing, including handshake or Base64 bytes. At Writer handoff
the Ledger checks the same owner and pair and synchronizes the updated byte
counter to disk before the Writer sends. A dropped queue releases its outstanding
bytes. Across a ledger restart only synchronized handoffs can have sent data.
An ambiguous crash between sync and send stays charged. Outstanding reservations
also occupy the next window until sent or dropped. The window ends at the next
integer multiple of its duration in Unix seconds (UTC).

Expiry removes inactive source/installation rate counters and window usage on
the next one-minute sweep. The installation record remains available for
authentication and revocation. Public metrics use aggregate status classes.
HTTP access and runtime failures emit bounded metadata. Configure the upstream
TLS operator to omit headers, query strings, response bodies and frame data.
Source limits use the immediate TCP peer, so a reverse proxy can share a source
bucket across its users. Client-supplied forwarding headers never choose it.

| Environment setting | Default | Purpose |
| --- | ---: | --- |
| `OMP_RELAY_STORE_DIR` | `/var/lib/omp-relay` in image, `data` otherwise | Persistent store directory |
| `OMP_RELAY_SLOTS` | 8 | Logical phone slots per installation, pending and paired |
| `OMP_RELAY_PENDING` | 2 | Pending subset of those slots |
| `OMP_RELAY_ATTACH_MS` | 15000 | Deadline from phone admission, configurable up to 15 seconds |
| `OMP_RELAY_WINDOW_BYTES` | 268435456 | Actual bidirectional data payload bytes per installation/window |
| `OMP_RELAY_WINDOW_SECONDS` | 86400 | UTC byte window |
| `OMP_RELAY_RATE_SECONDS` | 60 | UTC attempt, enrollment and control window |
| `OMP_RELAY_ISSUE_LIMIT` / `OMP_RELAY_NODE_ISSUES` | 8 / 512 | Anonymous enrollments per source / node per rate window |
| `OMP_RELAY_SOURCE_ATTEMPTS` / `OMP_RELAY_NODE_ATTEMPTS` | 240 / 12000 | HTTP admission and management attempts per source / node |
| `OMP_RELAY_INSTALLATION_ATTEMPTS` | 120 | Upgrade attempts per installation |
| `OMP_RELAY_CONTROL_LIMIT` | 120 | Application ping and WS control input per installation |

These are development defaults. Official regional amounts remain an operations
decision. The inherited node-wide byte admission, Writer deadline, TCP
backpressure and per-WebSocket heap fuse still apply. The public path disables
per-message compression. Invalid upgrades receive 400, bad installation bearers
401, unknown/offline routes 404 and duplicates 409. Installation limits return
429 with Retry-After, and unavailable capacity/storage returns 503. Live sockets
close with 1008 for invalid control/hello, 1009 for oversize, 1012 on owner loss
or 1013 for quota or busy. Normal departure uses 1000/1001.

## Upstream transport settings

| Variable (prefix `PASEO_RELAY_`) | Default | Purpose |
| --- | ---: | --- |
| `HOST` / `PORT` | 127.0.0.1 / 4000 | Listener address (image binds 0.0.0.0) |
| `DRAIN` | false | Refuse new work while draining |
| `ACCEPTORS` / `CONNECTIONS_PER_ACCEPTOR` | 100 / 200 | Node WebSocket and TCP capacity factors |
| `HTTP_IDLE_TIMEOUT_MS` | 15000 | Pre-upgrade idle timeout |
| `CAPACITY_MUTATION_TIMEOUT_MS` | 5000 | Fail-closed capacity epoch deadline |
| `INGRESS_BUDGET_BYTES` / `INGRESS_WEIGHT` | 536870912 / 4 | Weighted complete-message memory |
| `DELIVERY_TIMEOUT_MS` / `TRANSPORT_SEND_TIMEOUT_MS` | 30000 / 35000 | Writer deadline and larger TCP timeout |
| `CONTROL_QUEUE_BYTES` | 1048576 | Outbound control queue bound |
| `TCP_RECEIVE_BUFFER_BYTES` / `WEBSOCKET_MAX_HEAP_WORDS` | 65536 / 33554432 | Staging bounds |
| `MEMORY_WATERMARK_BYTES` | 0 | Optional memory-pressure threshold (0 disables it) |

Cowboy caps each assembled data payload at 32 MiB minus 14 bytes and control
payloads at 64 KiB. The endpoint enforces the smaller negotiated RACP limit.
Cowboy answers a native ping before its application callback. That callback
counts the input and closes the socket when the keepalive budget is exceeded.
[Cowboy 2.21 frame dispatch](https://github.com/ninenines/cowboy/blob/2.21.0/src/cowboy_websocket.erl)

## Multi-node design (unimplemented)

MR2 supports a single node. The release refuses configured cluster discovery,
static peers or a cluster floor above one. A distributed version needs a
transactional shared store per relay authority. Use unique installation/route
and (installation, C) records, owner leases with monotonically increasing
fencing tokens, and a UTC window row keyed by installation. Admit both legs
and update slot/rate counters under the same owner fence. Persist idempotent
byte reservations with unique handoff IDs, commit once before forwarding,
and retain ambiguous reservations until reconciled. Reclaim a known unsent
reservation only after fencing its previous owner. Move existing counters
during a handover and reject admission on loss of the store or quorum.

## Docker development

To apply the locked formatter, run this from the relay directory. The bind
mount contains the fork being edited.

```sh
DOCKER_CONTEXT=desktop-linux docker run --rm -v "$PWD:/work" -w /work \
  hexpm/elixir:1.20.2-erlang-29.0.2-debian-bookworm-20260623-slim mix format
```

Run `scripts/ci.sh` from this fork on Docker Desktop. It selects
`DOCKER_CONTEXT=desktop-linux` per Docker invocation, builds a local toolchain
from the pinned Dockerfile, runs the upstream Mix gates, and tests a production
release and the same image under official and self-hosted sample configurations.
The scripts use ephemeral loopback test ports and a private Docker network.
The original transport tests use a test-only admission handler. The candidate
tests use the product listener and assert the rejection statuses above.
See [TDD.md](TDD.md) and [LICENSE](LICENSE).

# Upstream provenance

Copied on **2026-11-22** from the 45 entries returned by `git ls-files` in a
clean checkout of [getpaseo/paseo-relay](https://github.com/getpaseo/paseo-relay/tree/5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2).
Commit `5f4b7636af41a85ef20200c0b7e99dd1ea2ee1f2`, Mix project version 0.1.0.
The Apache-2.0 [LICENSE](LICENSE) and the CLAUDE.md symlink are preserved.
The nested upstream GitHub workflow is a provenance file outside the parent
repository's workflow discovery path.

The parent branch is `codex/mobile-remote-mr2`, based on planning commit
`c0ac0e733613566ab90c6c6f627891deaa4235b8` and the MR1 wire specification
`ce9361cab721cb0f12c5c5299cd3820adaed6f7d`. The fork is currently an
uncommitted candidate. The original `mix.lock` SHA-256 is
`7d20808bbaa1f9d873e7314334a4d07e5f2c97ee6aba98968f75ee407a909398`.
The fork's generated lock has SHA-256
`226bed857fe2f8394ee4cb47416c1c2ac7a5821d52de6125af3e84ab213079ee`.
The Docker toolchain pins Elixir 1.20.2 with Erlang 29.0.2. The imported
`.tool-versions` names Erlang 29.0.3. The candidate's Docker evidence and
image identifiers belong in the root MR2 validation record.

## Modified upstream files

| File | Fork change |
| --- | --- |
| `.dockerignore`, `.gitignore` | Exclude runtime quota data from build contexts and version control |
| `Dockerfile` | Named toolchain stage and local persistent single-writer release |
| `README.md` | Product wire, environment and storage contract, Docker workflow and multi-node design |
| `TDD.md` | Fork regression inventory and actual evidence status |
| `config/config.exs` | Compile the upstream admission fixture only for Mix tests |
| `lib/paseo_relay/application.ex` | Start the product log filter and durable Ledger, enforce single-node configuration |
| `lib/paseo_relay/listener.ex` | Expose product installation endpoints and the selected socket adapter. Cowboy's HTTP/1-only configuration rejects the HTTP/2 preface with 501 but served an h2c request to /health with 200. A pre-dispatch check now rejects h2c offers with 400 |
| `lib/paseo_relay/socket.ex` | Require product admission, route by a single pair and reserve before queueing |
| `lib/paseo_relay/delivery/writer.ex` | Synchronize the charge before handing a data message to its destination |
| `lib/paseo_relay/metrics.ex`, `lib/paseo_relay/operations.ex` | Fixed admission/rejection classes, active routes and quota-store readiness |
| `mix.exs` | Require Cowboy 2.21 or later in the 2.x line and remove all three historical audit exemptions |
| `mix.lock` | Modified by OMP Desktop on 2026-11-23. Upgrade Cowboy 2.18.0 to 2.21.0 for EEF-CVE-2026-115701 (HTTP/1.1) and cowlib 2.19.0 to 2.22.0 for EEF-CVE-2026-113431 (HTTP/2). Retain Ranch 2.2.1 within Cowboy's declared range of >= 1.8.0 and < 3.0.0. The generated file is reproducible with Mix |
| `scripts/ci.sh` | Execute the upstream gates in Docker and probe the candidate release and image |
| `test/relay_backpressure_test.exs` | Synchronize slow-control reads with actual Writer shedding. Use real TCP readers to verify all four maximum-sized payload hashes within the original deadline. Finish the healthy full-duplex client's close on its live route. Read the entire HTTP rejection body and leave post-upgrade WebSocket bytes in the socket. The eight-message healthy-order test retains its original test body, buffer and deadlines |
| `test/paseo_relay/listener_test.exs` | Complete the watermark fault injection only after the replacement Ranch listener has bound its port. The next test previously observed the replacement Capacity while Ranch was still starting |
| `test/paseo_relay/router_integration_test.exs` | Read the HTTP response and first WebSocket frame at their actual boundaries, including when TCP coalesces them. Keep all metric totals and byte assertions |

## Fork additions

- `entrypoint.sh` holds the volume's writer lock for the foreground release.
- `lib/paseo_relay/mobile/` owns configuration, HTTP admission and installation
  management, one-pair topology, persistent metering and log redaction.
- `test/support/upstream_socket.ex` contains the upstream upgrade entry point
  adapted from `socket.ex`. It is internal to the original transport regression
  suite and unreachable from the product listener. The release compiles only
  `lib/`. There is no environment setting to enable legacy public admission.
- `test/support/mobile_wire.ex`, `test/support/mobile_tap.ex` and `test/mobile/`
  exercise real TCP, Cowboy and WS boundaries, including the reverse tests for
  v1, absent/wrong subprotocol, extra data peers and control replacement.
- `test/fixtures/mobile-records.json` contains public handshake envelopes and
  two precomputed ciphertexts using the first pinned NK vector and MR1's OMP
  prologue. The phone auth record has the exact MR1 SHA-256. The desktop reply
  encrypts a compact JSON object containing the file's three synthetic marker
  values in the fields `device`, `pairing` and `text`. Each direction starts
  at nonce zero. The endpoint reference is
  [getpaseo/paseo](https://github.com/getpaseo/paseo/tree/1c479d7b3d651004279abf653c37453a9792f3c3)
  at version 0.16.2.

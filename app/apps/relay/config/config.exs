# Modified by OMP Desktop, 2026-11-22. Apache-2.0.
import Config

config :syn,
  scopes: [:paseo_relay_owners],
  strict_mode: true

config :paseo_relay,
  runtime: []

if config_env() == :test do
  # Original transport regressions need their pinned upstream admission semantics.
  config :paseo_relay, :ws_handler, PaseoRelay.UpstreamSocket
end

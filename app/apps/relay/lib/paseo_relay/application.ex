# Modified by OMP Desktop, 2026-11-22. Apache-2.0.
defmodule PaseoRelay.Application do
  use Application

  @handler Application.compile_env(:paseo_relay, :ws_handler, PaseoRelay.Socket)

  @impl true
  def start(_type, _args) do
    config =
      PaseoRelay.Config.normalize(
        Application.get_env(:paseo_relay, :runtime, PaseoRelay.Config.defaults())
      )

    children =
      [
        {DNSCluster, query: config.cluster_query || :ignore},
        {PaseoRelay.StaticCluster, nodes: config.cluster_nodes},
        {PaseoRelay.Drain, config.drain},
        PaseoRelay.Metrics
      ] ++ mobile_children(config) ++ [{PaseoRelay.RuntimeSupervisor, config}]

    Supervisor.start_link(children, strategy: :one_for_one, name: PaseoRelay.Supervisor)
  end

  if @handler == PaseoRelay.Socket do
    defp mobile_children(config) do
      if config.cluster_query || config.cluster_nodes != [] || config.minimum_cluster_size != 1 do
        raise "OMP mobile metering requires a single node"
      end

      ledger = PaseoRelay.Mobile.Ledger
      PaseoRelay.Mobile.Log.install()
      [{ledger, name: ledger, settings: PaseoRelay.Mobile.Settings.load!(System.get_env())}]
    end
  else
    defp mobile_children(_config), do: []
  end
end

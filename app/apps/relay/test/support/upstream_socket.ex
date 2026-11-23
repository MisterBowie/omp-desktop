# Modified by OMP Desktop, 2026-11-22. Apache-2.0.
# Pinned Paseo admission fixture for the original v1, fanout and cluster tests.
defmodule PaseoRelay.UpstreamSocket do
  @behaviour :cowboy_websocket
  alias PaseoRelay.Capacity
  alias PaseoRelay.Socket
  @impl true
  defdelegate websocket_init(state), to: Socket
  @impl true
  defdelegate websocket_handle(frame, state), to: Socket
  @impl true
  defdelegate websocket_info(message, state), to: Socket
  @impl true
  defdelegate terminate(reason, req, state), to: Socket

  @impl true
  def init(request, options) do
    with true <- :cowboy_websocket.is_upgrade_request(request),
         {:ok, connection} <- connection(request),
         # Cowboy runs this callback in a request process; request.pid owns the
         # connection before and after the WebSocket upgrade.
         {:local, owner, reservation, admission} <-
           route(connection, options, Map.fetch!(request, :pid)) do
      state = %{
        admission: admission,
        config: options.config,
        connection: connection,
        owner: owner,
        reservation: reservation,
        pending: :queue.new()
      }

      {:cowboy_websocket, request, state, websocket_options(connection)}
    else
      {:reroute, _target} = decision ->
        PaseoRelay.Metrics.inc(:reroute_responses)
        reply(request, 409, reroute_headers(decision, options.reroute_header), "")

      {:unavailable, reason} ->
        reply(request, 503, %{}, Atom.to_string(reason))

      {:error, :capacity} ->
        PaseoRelay.Metrics.inc(:connection_rejections)
        reply(request, 503, %{}, "Relay connection capacity")

      {:error, :pressure} ->
        PaseoRelay.Metrics.inc(:connection_rejections)
        reply(request, 503, %{}, "Relay memory pressure")

      {:error, :configuration_mismatch} ->
        reply(request, 503, %{}, "Relay capacity configuration")

      {:error, :unavailable} ->
        reply(request, 503, %{}, "Relay capacity unavailable")

      false ->
        reply(request, 426, %{}, "Expected WebSocket upgrade")

      {:error, message} ->
        reply(request, 400, %{}, message)
    end
  end

  defp connection(request) do
    query =
      request
      |> :cowboy_req.parse_qs()
      |> Map.new(fn
        {key, true} -> {key, ""}
        {key, value} -> {key, value}
      end)

    PaseoRelay.Connection.from_query(query)
  end

  defp admit({namespace, limit}, holder, timeout),
    do: Capacity.admit_connection(namespace, limit, holder, timeout)

  defp route(connection, options, holder) do
    case PaseoRelay.Ownership.resolve(connection.server_id) do
      {:reroute, _target} = decision ->
        decision

      decision when decision in [:local, :unowned] ->
        admit_and_route(connection, options, holder)
    end
  end

  defp admit_and_route(connection, options, holder) do
    with {:ok, admission} <-
           admit(options.connection_budget, holder, options.config.capacity_mutation_timeout_ms) do
      decision =
        PaseoRelay.Ownership.route(
          connection.server_id,
          options.ownership_target,
          options.config.minimum_cluster_size
        )

      case decision do
        {:local, owner, reservation} ->
          {:local, owner, reservation, admission}

        _not_local ->
          Capacity.release_connection(admission)
          decision
      end
    end
  end

  defp websocket_options(%{version: 2, role: :server, connection_id: ""}) do
    websocket_options_with_limit(PaseoRelay.Protocol.maximum_control_payload_bytes())
  end

  defp websocket_options(_connection) do
    websocket_options_with_limit(PaseoRelay.Protocol.maximum_message_payload_bytes())
  end

  defp websocket_options_with_limit(max_frame_size) do
    %{
      active_n: 1,
      compress: false,
      idle_timeout: :infinity,
      max_frame_size: max_frame_size
    }
  end

  defp reply(request, status, headers, body) do
    request = :cowboy_req.reply(status, headers, body, request)
    {:ok, request, nil}
  end

  defp reroute_headers(decision, header) do
    decision
    |> PaseoRelay.Reroute.headers(header)
    |> Map.new(fn {name, value} -> {to_string(name), value} end)
  end
end

defmodule PaseoRelay.Mobile.Wire do
  @moduledoc false
  @behaviour :cowboy_middleware
  alias PaseoRelay.{Capacity, Connection, Protocol}
  alias PaseoRelay.Mobile.{Ledger, Route}

  @protocol "omp-relay.v1"

  # Cowboy ignores h2c offers when only :http is enabled. Reject the request
  # before dispatch so a declined upgrade cannot invoke an HTTP operation.
  @impl true
  def execute(request, env) do
    if "h2c" in :cowboy_req.parse_header("upgrade", request, []) do
      reject_upgrade(request)
    else
      {:ok, request, env}
    end
  catch
    :exit, {:request_error, _, _} -> reject_upgrade(request)
  end

  defp reject_upgrade(request) do
    {:ok, replied, nil} = error(request, :invalid)
    {:stop, replied}
  end

  def random(n), do: Base.url_encode64(:crypto.strong_rand_bytes(n), padding: false)
  def hash(token), do: :crypto.hash(:sha256, token)

  def canonical?(value, n) when is_binary(value) and byte_size(value) == div(n * 8 + 5, 6) do
    case Base.url_decode64(value, padding: false) do
      {:ok, raw} -> byte_size(raw) == n and Base.url_encode64(raw, padding: false) == value
      _ -> false
    end
  end

  def canonical?(_, _), do: false

  def bearer(request) do
    case :cowboy_req.header("authorization", request) do
      "Bearer " <> value -> if canonical?(value, 32), do: hash(value), else: :invalid
      :undefined -> nil
      _ -> :invalid
    end
  end

  def source(request) do
    {ip, _port} = :cowboy_req.peer(request)
    :erlang.term_to_binary(ip)
  end

  def upgrade(request, options) do
    with :ok <- Ledger.attempt(options.ledger, source(request)),
         true <- valid_upgrade?(request),
         {:ok, conn} <- connection(request),
         hash = bearer(request),
         true <- conn.role == :server or hash == nil,
         :ok <- available?(),
         {:ok, ledger, owner} <- Ledger.authorize(options.ledger, conn, hash),
         {:ok, state} <- reserve(options, conn, owner, ledger, request.pid) do
      PaseoRelay.Mobile.Log.access(101)
      PaseoRelay.Metrics.inc(:mobile_admitted)
      request = :cowboy_req.set_resp_header("sec-websocket-protocol", @protocol, request)
      request = update_in(request.headers, &Map.delete(&1, "authorization"))

      limit =
        if conn.connection_id == "",
          do: Protocol.maximum_control_payload_bytes(),
          else: Protocol.maximum_message_payload_bytes()

      {:cowboy_websocket, request, state,
       %{active_n: 1, compress: false, idle_timeout: :infinity, max_frame_size: limit}}
    else
      false -> error(request, :invalid)
      {:error, reason} -> error(request, reason)
    end
  end

  defp valid_upgrade?(request) do
    key = :cowboy_req.header("sec-websocket-key", request, "")

    with true <-
           :cowboy_req.method(request) == "GET" and :cowboy_websocket.is_upgrade_request(request),
         "13" <- :cowboy_req.header("sec-websocket-version", request),
         {:ok, raw} when byte_size(raw) == 16 <- Base.decode64(key),
         true <- Base.encode64(raw) == key do
      @protocol in :cowboy_req.parse_header("sec-websocket-protocol", request, [])
    else
      _ -> false
    end
  catch
    _, _ -> false
  end

  defp available? do
    if PaseoRelay.Drain.draining?(), do: {:error, :busy}, else: :ok
  end

  defp reserve(options, conn, owner, ledger, pid) do
    {namespace, limit} = options.connection_budget

    with {:ok, admission} <-
           Capacity.admit_connection(
             namespace,
             limit,
             pid,
             options.config.capacity_mutation_timeout_ms
           ) do
      case Route.reserve(owner, conn, pid) do
        {:ok, reservation} ->
          {:ok,
           %{
             admission: admission,
             config: options.config,
             connection: conn,
             owner: owner,
             reservation: reservation,
             ledger: ledger,
             routing: Route,
             pending: :queue.new()
           }}

        error ->
          Capacity.release_connection(admission)
          if error == :closed, do: {:error, :busy}, else: error
      end
    end
  end

  defp connection(request) do
    entries = :cowboy_req.parse_qs(request)
    query = Map.new(entries)

    with true <- length(entries) == map_size(query),
         true <- Map.keys(query) -- ~w(v role serverId connectionId) == [],
         %{"v" => "2", "role" => role, "serverId" => s} when role in ["server", "client"] <- query,
         true <- canonical?(s, 16),
         c = query["connectionId"],
         true <- (role == "server" and c == nil) or canonical?(c, 16) do
      {:ok,
       %Connection{
         version: 2,
         server_id: s,
         role: if(role == "client", do: :client, else: :server),
         connection_id: c || ""
       }}
    else
      _ -> {:error, :invalid}
    end
  catch
    _, _ -> {:error, :invalid}
  end

  def error(request, reason) do
    {status, headers, body} =
      case reason do
        :invalid -> {400, %{}, "invalid"}
        :unauthorized -> {401, %{}, "unauthorized"}
        :offline -> {404, %{}, "unavailable"}
        :duplicate -> {409, %{}, "duplicate"}
        {:quota, seconds} -> {429, %{"retry-after" => Integer.to_string(seconds)}, "quota"}
        _ -> {503, %{}, "busy"}
      end

    PaseoRelay.Metrics.inc(:connection_rejections)
    PaseoRelay.Metrics.inc(String.to_existing_atom("mobile_rejected_#{status}"))
    reply(request, status, headers, body)
  end

  def reply(request, status, headers, body) do
    PaseoRelay.Mobile.Log.access(status)

    {:ok, :cowboy_req.reply(status, Map.put(headers, "cache-control", "no-store"), body, request),
     nil}
  end
end

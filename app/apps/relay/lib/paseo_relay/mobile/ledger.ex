defmodule PaseoRelay.Mobile.Ledger do
  @moduledoc false
  use GenServer
  alias PaseoRelay.Delivery.Deadline
  alias PaseoRelay.Mobile.{Route, Store, Wire}

  def start_link(opts),
    do: GenServer.start_link(__MODULE__, opts, name: Keyword.fetch!(opts, :name))

  def ready?(ledger), do: call(ledger, :ready) == :ok
  def routes(ledger), do: call(ledger, :routes)
  def bytes(ledger, server), do: call(ledger, {:bytes, server})
  def issue(ledger, source), do: call(ledger, {:issue, source})
  def manage(ledger, action, id, hash), do: call(ledger, {:manage, action, id, hash})
  def attempt(ledger, source), do: call(ledger, {:attempt, source})
  def authorize(ledger, conn, hash), do: call(ledger, {:authorize, conn, hash})
  def control(ledger, server, owner), do: call(ledger, {:control, server, owner})

  def reserve(ledger, server, owner, token, bytes),
    do: call(ledger, {:reserve, server, owner, self(), token, bytes})

  def handoff(ledger, server, owner, token, dest, deadline) do
    case Deadline.remaining(deadline) do
      0 ->
        {:error, :busy}

      remaining ->
        GenServer.call(ledger, {:handoff, server, owner, token, dest, deadline}, remaining)
    end
  catch
    :exit, _reason -> {:error, :busy}
  end

  defp call(ledger, message) do
    GenServer.call(ledger, message, 3_000)
  catch
    :exit, _reason -> {:error, :busy}
  end

  @impl true
  def init(opts) do
    Process.flag(:trap_exit, true)
    settings = Keyword.fetch!(opts, :settings)

    db =
      case Store.open(settings.store_dir, Keyword.fetch!(opts, :name)) do
        {:ok, db} -> db
        :unavailable -> :unavailable
      end

    Process.send_after(self(), :sweep, 60_000)

    {:ok,
     %{db: db, settings: settings, owners: %{}, online: MapSet.new(), held: %{}, totals: %{}}}
  end

  @impl true
  def handle_call(message, _from, state) do
    Store.verify!(state.db)
    dispatch(message, state, System.system_time(:second))
  catch
    {:reject, reason} -> {:reply, {:error, reason}, state}
    :storage_unavailable -> {:reply, {:error, :busy}, unavailable(state)}
  end

  defp dispatch(:routes, state, _now), do: {:reply, {:ok, MapSet.size(state.online)}, state}
  defp dispatch(:ready, state, _now), do: {:reply, :ok, state}

  defp dispatch({:bytes, s}, state, now) do
    {_, {_, used}} = counter(state, :bytes, s, state.settings.window_seconds, now)
    held = Map.get(state.totals, s, 0)

    {:reply,
     {:ok, %{used: used, reserved: held, remaining: state.settings.window_bytes - used - held}},
     state}
  end

  defp dispatch({:issue, source}, state, now) do
    cfg = state.settings
    source = :crypto.hash(:sha256, source)

    limits = [
      increment(state, :issue, source, cfg.rate_seconds, cfg.issue_limit, now),
      increment(state, :issue, :node, cfg.rate_seconds, cfg.node_issues, now)
    ]

    id = Wire.random(16)
    s = Wire.random(16)
    token = Wire.random(32)
    if Store.read(state.db, {:id, id}) || Store.read(state.db, {:install, s}), do: reject(:busy)
    Store.put!(state.db, [{{:id, id}, s}, {{:install, s}, {id, Wire.hash(token)}} | limits])
    {:reply, {:ok, %{installationId: id, serverId: s, installationToken: token}}, state}
  end

  defp dispatch({:manage, action, id, hash}, state, _now) do
    s = Store.read(state.db, {:id, id})
    authenticate!(Store.read(state.db, {:install, s}), hash)

    case action do
      :rotate ->
        token = Wire.random(32)
        Store.put!(state.db, [{{:install, s}, {id, Wire.hash(token)}}])
        {:reply, {:ok, %{installationToken: token}}, state}

      :revoke ->
        Store.put!(state.db, [{{:install, s}, {id, :revoked}}])

        if owner = state.owners[s] do
          if Route.revoke(owner) == :closed and Process.alive?(owner),
            do: Process.exit(owner, :kill)
        end

        {:reply, :ok, state}
    end
  end

  defp dispatch({:attempt, source}, state, now) do
    cfg = state.settings

    Store.put!(state.db, [
      increment(
        state,
        :source,
        :crypto.hash(:sha256, source),
        cfg.rate_seconds,
        cfg.source_attempts,
        now
      ),
      increment(state, :source, :node, cfg.rate_seconds, cfg.node_attempts, now)
    ])

    {:reply, :ok, state}
  end

  defp dispatch({:authorize, conn, hash}, state, now) do
    s = conn.server_id
    install = Store.read(state.db, {:install, s})
    if conn.role == :server, do: authenticate!(install, hash)
    if install == nil or elem(install, 1) == :revoked, do: reject(:offline)
    control? = conn.role == :server and conn.connection_id == ""
    owner = state.owners[s]
    live? = owner != nil and Process.alive?(owner)
    if not control? and (not live? or not Route.online?(owner)), do: reject(:offline)
    rate!(state, :attempt, s, state.settings.installation_attempts, now)
    # A pending phone may already hold every byte for its first message.
    # Its matching desktop leg consumes the slot and reservation already granted.
    if conn.role == :client, do: check_bytes!(state, s, 1, now)

    if live? do
      {:reply, {:ok, self(), owner}, state}
    else
      {:ok, pid} = Route.start(self(), s, state.settings)
      Process.monitor(pid)
      {:reply, {:ok, self(), pid}, put_in(state.owners[s], pid)}
    end
  end

  defp dispatch({:control, s, owner}, state, now) do
    current!(state, s, owner)
    rate!(state, :control, s, state.settings.control_limit, now)
    {:reply, :ok, state}
  end

  defp dispatch({:reserve, s, owner, source, token, bytes}, state, now) do
    current!(state, s, owner)
    unless Route.member?(owner, source), do: reject(:busy)
    check_bytes!(state, s, bytes, now)
    holds = Map.put(Map.get(state.held, s, %{}), token, {owner, source, bytes})

    {:reply, :ok,
     %{
       state
       | held: Map.put(state.held, s, holds),
         totals: Map.update(state.totals, s, bytes, &(&1 + bytes))
     }}
  end

  defp dispatch({:handoff, s, owner, token, dest, deadline}, state, _arrival) do
    current!(state, s, owner)

    case get_in(state.held, [s, token]) do
      {^owner, source, bytes} ->
        unless Route.paired?(owner, source, dest), do: reject(:busy)
        # The Writer sends only after this sync. An ambiguous post-sync crash
        # keeps the charge. A pre-sync lease cannot send after its Ledger dies.
        handoff_time = System.system_time(:second)

        {key, {until, used}} =
          counter(state, :bytes, s, state.settings.window_seconds, handoff_time)

        if Deadline.remaining(deadline) == 0, do: reject(:busy)
        Store.put!(state.db, [{key, {until, used + bytes}}])
        {:reply, :ok, drop(state, s, [token], bytes)}

      _ ->
        {:reply, {:error, :busy}, state}
    end
  end

  defp current!(state, s, owner) do
    if state.owners[s] != owner or not Process.alive?(owner), do: reject(:busy)

    case Store.read(state.db, {:install, s}) do
      {_, hash} when is_binary(hash) -> :ok
      _ -> reject(:busy)
    end
  end

  defp authenticate!({_, stored}, hash) when is_binary(stored) and is_binary(hash) do
    unless :crypto.hash_equals(stored, hash), do: reject(:unauthorized)
  end

  defp authenticate!(_, _), do: reject(:unauthorized)

  defp check_bytes!(state, s, bytes, now) do
    {_, {until, used}} = counter(state, :bytes, s, state.settings.window_seconds, now)

    if used + Map.get(state.totals, s, 0) + bytes > state.settings.window_bytes,
      do: reject({:quota, until - now})
  end

  defp rate!(state, kind, id, limit, now) do
    Store.put!(state.db, [increment(state, kind, id, state.settings.rate_seconds, limit, now)])
  end

  defp increment(state, kind, id, seconds, limit, now) do
    {key, {until, used}} = counter(state, kind, id, seconds, now)
    if used >= limit, do: reject({:quota, until - now})
    {key, {until, used + 1}}
  end

  defp counter(state, kind, id, seconds, now) do
    key = {:counter, kind, id}

    case Store.read(state.db, key) do
      {until, used} when until > now -> {key, {until, used}}
      _ -> {key, {(div(now, seconds) + 1) * seconds, 0}}
    end
  end

  defp reject(reason), do: throw({:reject, reason})

  @impl true
  def handle_info({:online, pid}, state),
    do: {:noreply, %{state | online: MapSet.put(state.online, pid)}}

  def handle_info({:offline, pid}, state),
    do: {:noreply, %{state | online: MapSet.delete(state.online, pid)}}

  def handle_info({:drop, s, owner, source}, state) do
    {:noreply, release_matching(state, s, fn {pid, src, _} -> pid == owner and src == source end)}
  end

  def handle_info({:DOWN, _ref, :process, pid, _}, state) do
    state =
      Enum.reduce(state.held, state, fn {s, _}, acc ->
        release_matching(acc, s, fn {owner, _, _} -> owner == pid end)
      end)

    {:noreply,
     %{
       state
       | online: MapSet.delete(state.online, pid),
         owners: Map.reject(state.owners, fn {_, owner} -> owner == pid end)
     }}
  end

  def handle_info(:sweep, state) do
    Process.send_after(self(), :sweep, 60_000)
    Store.verify!(state.db)
    Store.sweep!(state.db, System.system_time(:second))
    {:noreply, state}
  catch
    :storage_unavailable -> {:noreply, unavailable(state)}
  end

  defp release_matching(state, s, match?) do
    {tokens, bytes} =
      Enum.reduce(Map.get(state.held, s, %{}), {[], 0}, fn {t, entry}, {ts, n} ->
        if match?.(entry), do: {[t | ts], n + elem(entry, 2)}, else: {ts, n}
      end)

    drop(state, s, tokens, bytes)
  end

  defp drop(state, _s, [], _bytes), do: state

  defp drop(state, s, tokens, bytes) do
    remaining = Map.drop(state.held[s], tokens)

    if map_size(remaining) == 0 do
      %{state | held: Map.delete(state.held, s), totals: Map.delete(state.totals, s)}
    else
      %{
        state
        | held: Map.put(state.held, s, remaining),
          totals: Map.update!(state.totals, s, &(&1 - bytes))
      }
    end
  end

  defp unavailable(%{db: :unavailable} = state), do: state

  defp unavailable(state) do
    for {_, pid} <- state.owners, do: send(pid, :store_lost)
    Store.close(state.db)
    %{state | db: :unavailable}
  end

  @impl true
  def terminate(_reason, state), do: Store.close(state.db)
end

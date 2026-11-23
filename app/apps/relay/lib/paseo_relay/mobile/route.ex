defmodule PaseoRelay.Mobile.Route do
  @moduledoc false
  use GenServer
  alias PaseoRelay.Delivery.{Deadline, Writer}

  def start(ledger, server, settings), do: GenServer.start(__MODULE__, {ledger, server, settings})

  def reserve(owner, conn, pid) do
    call(owner, {:reserve, conn, pid, Deadline.after_ms(2_000)})
  end

  def attach(owner, ref, pid, _connection, writer), do: call(owner, {:attach, ref, pid, writer})
  def detach(owner, pid), do: GenServer.cast(owner, {:detach, pid})
  def online?(owner), do: call(owner, :online) == true
  def member?(owner, source), do: call(owner, {:member, source}) == true
  def paired?(owner, source, dest), do: call(owner, {:paired, source, dest}) == true
  def revoke(owner), do: call(owner, :revoke)

  def destinations(owner, pid, deadline, _attach_ms) do
    GenServer.call(owner, {:peer, pid}, max(1, Deadline.remaining(deadline)))
  catch
    :exit, _ -> {:error, :closed}
  end

  defp call(owner, message) do
    GenServer.call(owner, message, 2_000)
  catch
    :exit, _ -> :closed
  end

  @impl true
  def init({ledger, server, settings}) do
    Process.monitor(ledger)
    Process.send_after(self(), :unclaimed, 5_000)

    {:ok,
     %{
       ledger: ledger,
       server: server,
       settings: settings,
       control: nil,
       retiring: false,
       slots: %{},
       legs: %{}
     }}
  end

  @impl true
  def handle_call({:reserve, conn, pid, deadline}, _from, state) do
    kind =
      case {conn.role, conn.connection_id} do
        {:server, ""} -> :control
        {:server, _} -> :desktop
        {:client, _} -> :phone
      end

    id = conn.connection_id

    result =
      if Process.alive?(pid) and Deadline.remaining(deadline) > 0,
        do: eligible(state, kind, id),
        else: {:error, :busy}

    case result do
      :ok ->
        ref = Process.monitor(pid)
        # Also bound a control/data HTTP upgrade that never calls websocket_init.
        timer = Process.send_after(self(), {:unattached, pid, ref}, 5_000)
        leg = %{id: id, kind: kind, ref: ref, writer: nil, timer: timer}
        state = put_in(state.legs[pid], leg)
        {:reply, {:ok, ref}, claim(state, kind, id, pid)}

      error ->
        {:reply, error, state}
    end
  end

  def handle_call({:attach, ref, pid, writer}, _from, state) do
    case state.legs[pid] do
      %{ref: ^ref, writer: nil} = leg when not state.retiring ->
        if leg.kind == :control or attachable?(state.slots[leg.id]) do
          Process.cancel_timer(leg.timer)
          state = put_in(state.legs[pid].writer, writer)
          {:reply, :ok, attached(state, leg)}
        else
          {:reply, :closed, state}
        end

      _ ->
        {:reply, :closed, state}
    end
  end

  def handle_call(:online, _from, state) do
    {:reply, not state.retiring and get_in(state, [:legs, state.control, :writer]) != nil, state}
  end

  def handle_call({:member, source}, _from, state),
    do: {:reply, active_data?(state, source), state}

  def handle_call({:paired, source, dest}, _from, state) do
    {:reply,
     active_data?(state, source) and peer(state, source) == dest and
       active_data?(state, dest), state}
  end

  def handle_call({:peer, pid}, from, state) do
    if active_data?(state, pid) do
      leg = state.legs[pid]

      case get_in(state, [:legs, peer(state, pid), :writer]) do
        nil -> {:noreply, put_in(state.slots[leg.id].waiter, from)}
        writer -> {:reply, {:ok, [writer]}, state}
      end
    else
      {:reply, {:error, :closed}, state}
    end
  end

  def handle_call(:revoke, _from, state) do
    close_all(state, 1008, "revoked")
    {:stop, :normal, :ok, state}
  end

  @impl true
  def handle_cast({:detach, pid}, state), do: retire(remove(state, pid))

  @impl true
  def handle_info(:store_lost, state) do
    close_all(state, 1013, "busy")
    {:stop, :normal, state}
  end

  def handle_info({:DOWN, _, :process, pid, _}, %{ledger: pid} = state) do
    close_all(state, 1012, "restart")
    {:stop, :normal, state}
  end

  def handle_info({:DOWN, _, :process, pid, _}, state), do: retire(remove(state, pid))

  def handle_info({:unattached, pid, ref}, state) do
    case state.legs[pid] do
      %{writer: nil, ref: ^ref} ->
        close(pid, 1013, "busy")
        retire(remove(state, pid))

      _ ->
        {:noreply, state}
    end
  end

  def handle_info({:expire, id, phone}, state) do
    case state.slots[id] do
      %{phone: ^phone, timer: timer} when not is_nil(timer) ->
        {:noreply, closing(state, id, 1013, "busy")}

      _ ->
        {:noreply, state}
    end
  end

  def handle_info(:unclaimed, %{control: nil, legs: legs} = state) when map_size(legs) == 0,
    do: {:stop, :normal, state}

  def handle_info(:unclaimed, state), do: {:noreply, state}

  defp eligible(state, :control, _) do
    if state.control == nil and not state.retiring, do: :ok, else: {:error, :duplicate}
  end

  defp eligible(state, kind, id) do
    slot = state.slots[id]

    cond do
      state.retiring or get_in(state, [:legs, state.control, :writer]) == nil ->
        {:error, :offline}

      kind == :phone and slot != nil ->
        {:error, :duplicate}

      kind == :desktop and (slot == nil or not attachable?(slot)) ->
        {:error, :offline}

      kind == :desktop and slot.desktop != nil ->
        {:error, :duplicate}

      kind == :desktop and state.legs[slot.phone].writer == nil ->
        {:error, :offline}

      kind == :phone and map_size(state.slots) >= state.settings.slots ->
        {:error, {:quota, 1}}

      kind == :phone and
          Enum.count(state.slots, fn {_, s} -> s.timer != nil end) >= state.settings.pending ->
        {:error, {:quota, 1}}

      true ->
        :ok
    end
  end

  defp attachable?(slot) do
    not slot.closing and (slot.timer == nil or System.monotonic_time(:millisecond) < slot.expires)
  end

  defp claim(state, :control, _, pid), do: %{state | control: pid}
  defp claim(state, :desktop, id, pid), do: put_in(state.slots[id].desktop, pid)

  defp claim(state, :phone, id, pid) do
    timer = Process.send_after(self(), {:expire, id, pid}, state.settings.attach_ms)

    put_in(state.slots[id], %{
      phone: pid,
      desktop: nil,
      closing: false,
      waiter: nil,
      timer: timer,
      expires: System.monotonic_time(:millisecond) + state.settings.attach_ms
    })
  end

  defp attached(state, %{kind: :control}) do
    send(state.ledger, {:online, self()})
    notify(state, %{type: "sync", connectionIds: Map.keys(state.slots)})
    state
  end

  defp attached(state, %{kind: :phone, id: id}) do
    notify(state, %{type: "connected", connectionId: id})
    state
  end

  defp attached(state, %{kind: :desktop, id: id}) do
    slot = state.slots[id]
    Process.cancel_timer(slot.timer)
    if slot.waiter, do: GenServer.reply(slot.waiter, {:ok, [state.legs[slot.desktop].writer]})
    put_in(state.slots[id], %{slot | timer: nil, waiter: nil})
  end

  defp active_data?(state, pid) do
    case state.legs[pid] do
      %{kind: kind, id: id, writer: writer} when kind != :control and not is_nil(writer) ->
        Process.alive?(pid) and not state.retiring and attachable?(state.slots[id])

      _ ->
        false
    end
  end

  defp peer(state, pid) do
    leg = Map.fetch!(state.legs, pid)
    slot = Map.fetch!(state.slots, leg.id)
    if leg.kind == :phone, do: slot.desktop, else: slot.phone
  end

  defp remove(state, pid) do
    case Map.pop(state.legs, pid) do
      {nil, _} ->
        state

      {leg, remaining} ->
        Process.demonitor(leg.ref, [:flush])
        Process.cancel_timer(leg.timer)
        send(state.ledger, {:drop, state.server, self(), pid})
        state = %{state | legs: remaining}

        if leg.kind == :control do
          send(state.ledger, {:offline, self()})
          close_all(state, 1001, "peer left")
          %{state | control: nil, retiring: true}
        else
          slot = Map.put(state.slots[leg.id], leg.kind, nil)
          state = put_in(state.slots[leg.id], slot)
          state = closing(state, leg.id, 1001, "peer left")

          if slot.phone == nil and slot.desktop == nil do
            %{state | slots: Map.delete(state.slots, leg.id)}
          else
            state
          end
        end
    end
  end

  defp closing(state, id, code, reason) do
    slot = state.slots[id]

    unless slot.closing do
      if slot.timer, do: Process.cancel_timer(slot.timer)
      if slot.waiter, do: GenServer.reply(slot.waiter, {:error, :closed})
      for pid <- [slot.phone, slot.desktop], is_pid(pid), do: close(pid, code, reason)
      if state.control, do: notify(state, %{type: "disconnected", connectionId: id})
    end

    put_in(state.slots[id], %{slot | closing: true, timer: nil, waiter: nil})
  end

  defp retire(%{retiring: true, legs: legs} = state) when map_size(legs) == 0,
    do: {:stop, :normal, state}

  defp retire(state), do: {:noreply, state}

  defp close_all(state, code, reason),
    do: Enum.each(Map.keys(state.legs), &close(&1, code, reason))

  defp close(pid, code, reason), do: send(pid, {:relay_close, code, reason})

  defp notify(state, message) do
    if writer = get_in(state, [:legs, state.control, :writer]) do
      Writer.control(writer, Jason.encode!(message))
    end
  end
end

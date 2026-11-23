defmodule PaseoRelay.Mobile.LifecycleTest do
  use ExUnit.Case, async: false
  import PaseoRelay.MobileWire
  alias PaseoRelay.Mobile.{Ledger, Settings}

  @moduletag :tmp_dir
  setup %{tmp_dir: dir, test: test} do
    ledger = :mr2_lifecycle_meter
    limited = test == :"test control and new connections have separate installation limits"

    attach_ms =
      if test == :"test a silent pending phone expires and releases its slot",
        do: 250,
        else: 15_000

    cfg = %Settings{
      store_dir: dir,
      attach_ms: attach_ms,
      slots: 2,
      pending: 2,
      window_bytes: 8,
      issue_limit: 2,
      rate_seconds: 2_000_000_000,
      window_seconds: 2_000_000_000,
      control_limit: 1,
      installation_attempts: if(limited, do: 3, else: 50)
    }

    opts = [name: ledger, settings: cfg]
    start_supervised!({Ledger, opts})
    ref = make_ref()

    start_supervised!(
      {PaseoRelay.Listener,
       ref: ref,
       port: 0,
       acceptors: 2,
       handler: PaseoRelay.Socket,
       ledger: ledger,
       config: PaseoRelay.Config.defaults()}
    )

    port = PaseoRelay.Listener.port(ref)
    a = enrollment(port)
    %{port: port, a: a, opts: opts, dir: dir}
  end

  test "old owner tickets cannot send after a Ledger restart, committed bytes survive", ctx do
    {ctrl, p, d} = open_pair(ctx.port, ctx.a)
    frame(p, 2, "spent")
    assert {2, "spent"} = read(d)
    # Occupy the remaining three bytes in a second, still unpaired socket.
    {:ok, waiting} = upgrade(ctx.port, path(ctx.a["serverId"], "client", id()))
    json(ctrl)
    frame(waiting, 2, "due")
    assert_reserved(ctx.a["serverId"])
    stop_supervised!(Ledger)
    for sock <- [ctrl, p, d, waiting], do: assert({8, <<1012::16, _::binary>>} = read(sock))
    start_supervised!({Ledger, ctx.opts})
    {_, p, d} = open_pair(ctx.port, ctx.a)
    frame(p, 2, "four")
    assert {8, <<1013::16, "quota">>} = read(p)
    assert {8, <<1001::16, _::binary>>} = read(d)
  end

  test "a phone's reservation can fill the window before its desktop attaches", ctx do
    control = control(ctx.port, ctx.a)
    c = id()
    {:ok, phone} = upgrade(ctx.port, path(ctx.a["serverId"], "client", c))
    json(control)
    frame(phone, 2, "12345678")
    assert_reserved(ctx.a["serverId"])

    {:ok, data} =
      upgrade(ctx.port, path(ctx.a["serverId"], "server", c), ctx.a["installationToken"])

    assert {2, "12345678"} = read(data)
  end

  test "unavailable store closes live sockets and rejects enrollment, upgrades and handoff",
       ctx do
    {ctrl, p, d} = open_pair(ctx.port, ctx.a)
    File.rename!(Path.join(ctx.dir, "quota.dets"), Path.join(ctx.dir, "removed.dets"))
    frame(p, 2, "lost")
    for sock <- [d, p, ctrl], do: assert({8, <<1013::16, "busy">>} = read(sock))
    assert {503, _, _} = request(ctx.port, "GET", "/ready", "", "")
    assert {200, _, _} = request(ctx.port, "GET", "/health", "", "")
    assert {503, _, _} = request(ctx.port, "POST", "/v1/installations", "", "{}")

    assert {:error, 503, _} =
             upgrade(ctx.port, path(ctx.a["serverId"], "server"), ctx.a["installationToken"])
  end

  test "enrollment validates the object and throttles disclosure", ctx do
    assert {400, _, _} = request(ctx.port, "POST", "/v1/installations", "", "[]")
    second = enrollment(ctx.port)
    assert {:ok, bytes} = Base.url_decode64(second["installationToken"], padding: false)
    assert byte_size(bytes) == 32

    assert {429, %{"retry-after" => _}, _} =
             request(ctx.port, "POST", "/v1/installations", "", "{}")

    assert {404, _, _} = request(ctx.port, "GET", "/v1/installations/unknown/token", "", "")
    storage = File.read!(Path.join(ctx.dir, "quota.dets"))
    assert :binary.match(storage, second["installationToken"]) == :nomatch
    digest = :crypto.hash(:sha256, second["installationToken"])

    assert [{_, {_, ^digest}}] =
             :dets.lookup(:mr2_lifecycle_meter, {:install, second["serverId"]})
  end

  test "control and new connections have separate installation limits", ctx do
    {control, p, _} = open_pair(ctx.port, ctx.a)

    assert {:error, 429, %{"retry-after" => _}} =
             upgrade(ctx.port, path(ctx.a["serverId"], "client", id()))

    frame(control, 1, ~s({"type":"ping"}))
    assert %{"type" => "pong", "ts" => ts} = json(control)
    assert is_integer(ts)
    frame(control, 1, ~s({"type":"ping"}))
    assert {8, <<1013::16, "quota">>} = read(control)
    assert {8, <<1001::16, _::binary>>} = read(p)
    assert {:error, 404, _} = upgrade(ctx.port, path(ctx.a["serverId"], "client", id()))
  end

  test "a silent pending phone expires and releases its slot", ctx do
    s = ctx.a["serverId"]
    ctrl = control(ctx.port, ctx.a)

    for _ <- 1..2 do
      c = id()
      {:ok, phone} = upgrade(ctx.port, path(s, "client", c))
      assert %{"type" => "connected", "connectionId" => ^c} = json(ctrl)
      assert {8, <<1013::16, "busy">>} = read(phone)
      assert %{"type" => "disconnected", "connectionId" => ^c} = json(ctrl)

      assert {:error, 404, _} =
               upgrade(ctx.port, path(s, "server", c), ctx.a["installationToken"])
    end
  end

  test "oversize control data closes with 1009", ctx do
    sock = control(ctx.port, ctx.a)
    frame(sock, 1, :binary.copy("x", 65_537))
    assert {8, <<1009::16, _::binary>>} = read(sock)
  end

  defp control(port, a) do
    {:ok, ctrl} = upgrade(port, path(a["serverId"], "server"), a["installationToken"])
    assert %{"type" => "sync", "connectionIds" => []} = json(ctrl)
    ctrl
  end

  defp open_pair(port, a) do
    ctrl = control(port, a)
    c = id()
    {:ok, p} = upgrade(port, path(a["serverId"], "client", c))
    assert %{"type" => "connected", "connectionId" => ^c} = json(ctrl)
    {:ok, d} = upgrade(port, path(a["serverId"], "server", c), a["installationToken"])
    {ctrl, p, d}
  end

  defp assert_reserved(server, tries \\ 100)

  defp assert_reserved(_server, 0),
    do: flunk("pending payload never consumed the remaining budget")

  defp assert_reserved(server, tries) do
    case Ledger.bytes(:mr2_lifecycle_meter, server) do
      {:ok, %{remaining: 0}} ->
        :ok

      _ ->
        Process.sleep(10)
        assert_reserved(server, tries - 1)
    end
  end
end

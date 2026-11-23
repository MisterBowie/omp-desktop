defmodule PaseoRelay.Mobile.RelayE2ETest do
  use ExUnit.Case, async: false
  import PaseoRelay.MobileWire
  alias PaseoRelay.Mobile.{Ledger, Settings}

  @moduletag :tmp_dir
  setup %{tmp_dir: dir, test: test} do
    if port = System.get_env("OMP_RELAY_CANDIDATE_PORT") do
      %{port: String.to_integer(port)}
    else
      name = :mr2_wire_meter
      quota? = test == :"test E2E-MOBILE-relay-quota-accounting"

      limits = %Settings{
        store_dir: dir,
        slots: 2,
        pending: 1,
        window_bytes: if(quota?, do: 12, else: 65_536),
        window_seconds: 10,
        attach_ms: 1_000
      }

      start_supervised!({Ledger, settings: limits, name: name})
      listener = make_ref()

      start_supervised!(
        {PaseoRelay.Listener,
         ref: listener,
         port: 0,
         acceptors: 2,
         handler: PaseoRelay.Socket,
         ledger: name,
         config: PaseoRelay.Config.defaults()}
      )

      %{port: PaseoRelay.Listener.port(listener)}
    end
  end

  @tag scenario: :route
  test "product listener rejects h2c and the HTTP/2 preface", %{port: port} do
    for {request, status} <- [
          {"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n", 501},
          {"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade, HTTP2-Settings\r\nUpgrade: h2c\r\nHTTP2-Settings: AAMAAABk\r\n\r\n",
           400}
        ] do
      {:ok, socket} = tcp(port)

      try do
        :ok = :gen_tcp.send(socket, request)
        :ok = :inet.setopts(socket, packet: :line)
        assert String.starts_with?(recv(socket, 0), "HTTP/1.1 #{status} ")
      after
        :gen_tcp.close(socket)
      end
    end
  end

  @tag scenario: :route
  test "E2E-MOBILE-relay-route-isolation", %{port: port} do
    a = enrollment(port)
    b = enrollment(port)
    s = a["serverId"]
    token = a["installationToken"]
    other = b["installationToken"]
    c = id()
    control_path = path(s, "server")
    phone_path = path(s, "client", c)
    data_path = path(s, "server", c)
    assert {:error, 404, _} = upgrade(port, phone_path)
    assert {:error, 404, _} = upgrade(port, path(id(), "client", id()))
    assert {:error, 401, _} = upgrade(port, control_path)
    assert {:error, 401, _} = upgrade(port, control_path, other)

    for bad <- [
          String.replace(control_path, "v=2&", ""),
          String.replace(control_path, "v=2", "v=1"),
          control_path <> "&v=2",
          control_path <> "&connectionId="
        ] do
      assert {:error, 400, _} = upgrade(port, bad, token)
    end

    for sub <- [nil, "paseo.v2"] do
      assert {:error, 400, _} = upgrade(port, control_path, token, sub)
    end

    {:ok, control} = upgrade(port, control_path, token)
    assert %{"type" => "sync", "connectionIds" => []} = json(control)
    assert {:error, 409, _} = upgrade(port, control_path, token)
    assert {:error, 404, _} = upgrade(port, data_path, token)
    assert {:error, 400, _} = upgrade(port, phone_path, token)
    {:ok, phone} = upgrade(port, phone_path)
    assert %{"type" => "connected", "connectionId" => ^c} = json(control)
    assert {:error, 409, _} = upgrade(port, phone_path)
    assert {:error, 401, _} = upgrade(port, data_path, other)
    {:ok, desktop} = upgrade(port, data_path, token)
    assert {:error, 409, _} = upgrade(port, data_path, token)
    c2 = id()
    {:ok, p2} = upgrade(port, path(s, "client", c2))
    assert %{"connectionId" => ^c2} = json(control)
    {:ok, d2} = upgrade(port, path(s, "server", c2), token)
    frame(phone, 2, <<0, 1>>)
    frame(p2, 2, <<2, 3>>)
    frame(d2, 2, <<4, 5>>)
    frame(desktop, 2, <<6, 7>>)
    assert {2, <<0, 1>>} = read(desktop)
    assert {2, <<2, 3>>} = read(d2)
    assert {2, <<4, 5>>} = read(p2)
    assert {2, <<6, 7>>} = read(phone)
    close(control)
    for sock <- [phone, p2, desktop, d2], do: assert({8, <<1001::16, _::binary>>} = read(sock))
    {:ok, replacement} = upgrade(port, control_path, token)
    assert %{"type" => "sync", "connectionIds" => []} = json(replacement)
    close(replacement)
  end

  @tag scenario: :quota
  test "E2E-MOBILE-relay-quota-accounting", %{port: port} do
    a = enrollment(port)
    b = enrollment(port)
    s = a["serverId"]
    token = a["installationToken"]
    {:ok, control} = upgrade(port, path(s, "server"), token)
    json(control)
    # Transfer TCP ownership to the test before the racing Task processes exit.
    test_pid = self()

    results =
      for _ <- 1..2 do
        Task.async(fn ->
          c = id()
          result = upgrade(port, path(s, "client", c))

          case result do
            {:ok, sock} -> :ok = :gen_tcp.controlling_process(sock, test_pid)
            _ -> :ok
          end

          {c, result}
        end)
      end
      |> Task.await_many()

    assert [{_, {:error, 429, %{"retry-after" => _}}}] =
             Enum.reject(results, fn {_, r} -> match?({:ok, _}, r) end)

    [{pending_id, {:ok, pending}}] = Enum.filter(results, fn {_, r} -> match?({:ok, _}, r) end)
    assert %{"connectionId" => ^pending_id, "type" => "connected"} = json(control)
    frame(pending, 2, "discard")
    assert {8, <<1013::16, _::binary>>} = read(pending, 3_000)
    assert %{"connectionId" => ^pending_id, "type" => "disconnected"} = json(control)
    align_window()
    {p, d} = pair(port, a, control)
    frame(p, 2, <<1, 2, 3, 4, 5>>)
    assert {2, <<1, 2, 3, 4, 5>>} = read(d)
    frame(d, 1, "YWJj")
    assert {1, "YWJj"} = read(p)
    url = "/v1/installations/" <> a["installationId"]

    assert {200, %{"cache-control" => "no-store"}, body} =
             request(port, "POST", url <> "/rotate", bearer(token), "")

    rotated = Jason.decode!(body)["installationToken"]
    assert {:error, 401, _} = upgrade(port, path(s, "server"), token)
    close(control)
    assert {8, _} = read(p)
    assert {8, _} = read(d)
    {:ok, ctrl} = upgrade(port, path(s, "server"), rotated)
    json(ctrl)
    a = Map.put(a, "installationToken", rotated)
    {p, d} = pair(port, a, ctrl)
    frame(p, 2, <<1, 2, 3, 4>>)
    assert {8, <<1013::16, "quota">>} = read(p)
    # The first peer frame must be Close, even though three bytes remained.
    assert {8, <<1001::16, _::binary>>} = read(d)
    json(ctrl)
    {p, d} = pair(port, a, ctrl)
    frame(d, 2, <<1, 2, 3>>)
    assert {2, <<1, 2, 3>>} = read(p)
    assert {:error, 429, %{"retry-after" => _}} = upgrade(port, path(s, "client", id()))
    {:ok, cb} = upgrade(port, path(b["serverId"], "server"), b["installationToken"])
    json(cb)
    {pb, db} = pair(port, b, cb)
    frame(pb, 2, "independent")
    assert {2, "independent"} = read(db)
    wait_next_window()
    frame(p, 2, "next")
    assert {2, "next"} = read(d)
    assert {204, _, ""} = request(port, "DELETE", url, bearer(rotated), "")
    for sock <- [ctrl, p, d], do: assert({8, <<1008::16, _::binary>>} = read(sock))
    assert {:error, 401, _} = upgrade(port, path(s, "server"), rotated)
  end

  @tag scenario: :blindness
  test "E2E-MOBILE-relay-content-blindness", %{port: port} do
    a = enrollment(port)
    token = a["installationToken"]
    {:ok, control} = upgrade(port, path(a["serverId"], "server"), token)
    json(control)
    c = id()
    phone_edge = PaseoRelay.MobileTap.start(port, :phone)
    desktop_edge = PaseoRelay.MobileTap.start(port, :desktop)
    {:ok, p} = upgrade(phone_edge, path(a["serverId"], "client", c))
    assert %{"connectionId" => ^c} = json(control)
    {:ok, d} = upgrade(desktop_edge, path(a["serverId"], "server", c), token)
    sample = File.read!(Path.join(__DIR__, "../fixtures/mobile-records.json")) |> Jason.decode!()

    for {src, dst, opcode, payload} <- [
          {p, d, 1, Jason.encode!(sample["hello"])},
          {d, p, 1, Jason.encode!(sample["ready"])},
          {p, d, 2, Base.decode64!(sample["auth"])},
          {d, p, 2, Base.decode64!(sample["reply"])}
        ] do
      frame(src, opcode, payload)
      assert {^opcode, ^payload} = read(dst)
      {ingress, egress} = if src == p, do: {:phone, :desktop}, else: {:desktop, :phone}
      size = byte_size(payload)
      digest = :crypto.hash(:sha256, payload)
      assert_receive {:edge, ^ingress, :incoming, ^opcode, ^size, ^digest}
      assert_receive {:edge, ^egress, :outgoing, ^opcode, ^size, ^digest}
      for marker <- sample["markers"], do: assert(:binary.match(payload, marker) == :nomatch)
    end

    frame(p, 1, ~s({"type":"e2ee_hello","key":"invalid"}))
    assert {8, <<1008::16, _::binary>>} = read(p)
    assert {8, _} = read(d)
    assert %{"type" => "disconnected"} = json(control)
    frame(control, 1, Jason.encode!(%{type: "invalid", confidential: hd(sample["markers"])}))
    assert {8, <<1008::16, _::binary>>} = read(control)
    {200, _, metrics} = request(port, "GET", "/metrics", "", "")
    for marker <- [token | sample["markers"]], do: refute(metrics =~ marker)

    if file = System.get_env("OMP_RELAY_MARKER_FILE"),
      do: File.write!(file, Enum.join([token | sample["markers"]], "\n"))
  end

  defp pair(port, a, control) do
    c = id()
    {:ok, phone} = upgrade(port, path(a["serverId"], "client", c))
    assert %{"connectionId" => ^c, "type" => "connected"} = json(control)
    {:ok, desktop} = upgrade(port, path(a["serverId"], "server", c), a["installationToken"])
    {phone, desktop}
  end

  defp align_window do
    if rem(System.system_time(:second), 10) > 3, do: wait_next_window()
  end

  defp wait_next_window, do: Process.sleep(10_010 - rem(System.system_time(:millisecond), 10_000))
end

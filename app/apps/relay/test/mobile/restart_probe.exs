# Two invocations straddle a real stop/start of the same release container.
# The isolated driver owns this ephemeral test credential and deletes it on use.
import ExUnit.Assertions
import PaseoRelay.MobileWire
port = 4000
file = "/tmp/mr2-restart-installation"

case System.argv() do
  ["before"] ->
    a = enrollment(port)
    s = a["serverId"]
    token = a["installationToken"]
    c = id()
    {:ok, ctrl} = upgrade(port, path(s, "server"), token)
    json(ctrl)
    {:ok, p} = upgrade(port, path(s, "client", c))
    json(ctrl)
    {:ok, d} = upgrade(port, path(s, "server", c), token)
    frame(p, 2, "123456789012")
    assert {2, "123456789012"} = read(d)
    assert {:error, 429, _} = upgrade(port, path(s, "client", id()))
    File.write!(file, Jason.encode!(a), [:exclusive])

  ["after"] ->
    a = File.read!(file) |> Jason.decode!()
    File.rm!(file)
    {:ok, ctrl} = upgrade(port, path(a["serverId"], "server"), a["installationToken"])
    assert %{"type" => "sync", "connectionIds" => []} = json(ctrl)

    assert {:error, 429, %{"retry-after" => _}} =
             upgrade(port, path(a["serverId"], "client", id()))
end

defmodule PaseoRelay.MobileTap do
  @moduledoc """
  A one-upgrade, loopback TCP observer for the candidate's HTTP edge. Forward
  the original bytes and report only opcode, payload size and SHA-256 per leg.
  """
  import Bitwise

  def start(port, leg) do
    test = self()

    {:ok, listener} =
      :gen_tcp.listen(0, [:binary, ip: {127, 0, 0, 1}, active: false, packet: :line])

    {:ok, local} = :inet.port(listener)

    spawn_link(fn ->
      {:ok, client} = :gen_tcp.accept(listener)
      :gen_tcp.close(listener)
      {:ok, relay} = PaseoRelay.MobileWire.tcp(port)
      :inet.setopts(relay, packet: :line)
      headers(client, relay)
      headers(relay, client)
      for socket <- [client, relay], do: :inet.setopts(socket, packet: :raw)
      spawn_link(fn -> frames(client, relay, {test, leg, :incoming}) end)
      frames(relay, client, {test, leg, :outgoing})
    end)

    {{127, 0, 0, 1}, local}
  end

  defp headers(source, dest) do
    {:ok, line} = :gen_tcp.recv(source, 0, 3_000)
    :ok = :gen_tcp.send(dest, line)
    unless line == "\r\n", do: headers(source, dest)
  end

  defp frames(source, dest, {test, leg, direction} = observer) do
    case :gen_tcp.recv(source, 2) do
      {:ok, <<flags, masked::1, length::7>> = first} ->
        ext =
          case length do
            126 -> take(source, 2)
            127 -> take(source, 8)
            _ -> ""
          end

        n = if ext == "", do: length, else: :binary.decode_unsigned(ext)
        mask = take(source, masked * 4)
        raw = take(source, n)

        plain =
          if masked == 1 do
            key = binary_part(:binary.copy(mask, div(n + 3, 4)), 0, n)
            :crypto.exor(raw, key)
          else
            raw
          end

        send(test, {:edge, leg, direction, band(flags, 15), n, :crypto.hash(:sha256, plain)})
        :gen_tcp.send(dest, [first, ext, mask, raw])
        frames(source, dest, observer)

      {:error, _closed} ->
        :gen_tcp.shutdown(dest, :write)
    end
  end

  defp take(_socket, 0), do: ""
  defp take(socket, n), do: PaseoRelay.MobileWire.recv(socket, n)
end

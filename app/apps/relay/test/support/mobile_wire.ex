defmodule PaseoRelay.MobileWire do
  @moduledoc false
  import ExUnit.Assertions
  import Bitwise

  def id, do: Base.url_encode64(:crypto.strong_rand_bytes(16), padding: false)
  def tcp({host, port}), do: :gen_tcp.connect(host, port, [:binary, active: false], 2_000)

  def tcp(port) do
    host = System.get_env("OMP_RELAY_CANDIDATE_HOST", "127.0.0.1") |> String.to_charlist()
    tcp({host, port})
  end

  def request(port, method, path, headers, body) do
    {:ok, socket} = tcp(port)

    :ok =
      :gen_tcp.send(socket, [
        method,
        " ",
        path,
        " HTTP/1.1\r\nHost: localhost\r\n",
        headers,
        "Content-Length: ",
        Integer.to_string(byte_size(body)),
        "\r\nConnection: close\r\n\r\n",
        body
      ])

    {status, headers} = response(socket)
    length = String.to_integer(headers["content-length"] || "0")
    data = if length == 0, do: "", else: recv(socket, length)
    :gen_tcp.close(socket)
    {status, headers, data}
  end

  def enrollment(port) do
    {201, headers, data} =
      request(port, "POST", "/v1/installations", "Content-Type: application/json\r\n", "{}")

    assert headers["cache-control"] == "no-store"
    Jason.decode!(data)
  end

  def bearer(token), do: "Authorization: Bearer " <> token <> "\r\n"

  def path(s, role, c \\ nil) do
    suffix = if c, do: "&connectionId=#{c}", else: ""
    "/ws?v=2&role=#{role}&serverId=#{s}#{suffix}"
  end

  def upgrade(port, path, token \\ nil, protocol \\ "omp-relay.v1") do
    {:ok, socket} = tcp(port)
    key = Base.encode64(:crypto.strong_rand_bytes(16))

    :ok =
      :gen_tcp.send(socket, [
        "GET ",
        path,
        " HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n",
        "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ",
        key,
        "\r\n",
        if(protocol, do: "Sec-WebSocket-Protocol: #{protocol}\r\n", else: ""),
        if(token, do: bearer(token), else: ""),
        "Sec-WebSocket-Extensions: permessage-deflate\r\n\r\n"
      ])

    case response(socket) do
      {101, headers} ->
        assert headers["sec-websocket-protocol"] == "omp-relay.v1"
        refute Map.has_key?(headers, "sec-websocket-extensions")
        {:ok, socket}

      {status, headers} ->
        :gen_tcp.close(socket)
        {:error, status, headers}
    end
  end

  defp response(socket) do
    :ok = :inet.setopts(socket, packet: :line)
    ["HTTP/1.1", status | _] = String.split(recv(socket, 0), " ")
    headers = read_headers(socket, %{})
    :ok = :inet.setopts(socket, packet: :raw)
    {String.to_integer(status), headers}
  end

  defp read_headers(socket, headers) do
    case recv(socket, 0) do
      "\r\n" ->
        headers

      line ->
        [name, value] = String.split(line, ":", parts: 2)
        read_headers(socket, Map.put(headers, String.downcase(name), String.trim(value)))
    end
  end

  def frame(socket, opcode, data) do
    bytes = byte_size(data)

    size =
      cond do
        bytes < 126 -> <<1::1, bytes::7>>
        bytes < 65536 -> <<254, bytes::16>>
        true -> <<255, bytes::64>>
      end

    mask = :crypto.strong_rand_bytes(4)
    padded_mask = :binary.copy(mask, div(bytes + 3, 4))
    encoded = :crypto.exor(data, binary_part(padded_mask, 0, bytes))
    :ok = :gen_tcp.send(socket, [<<bor(128, opcode)>>, size, mask, encoded])
  end

  def read(socket, timeout \\ 3_000) do
    <<1::1, 0::3, opcode::4, 0::1, len::7>> = recv(socket, 2, timeout)

    bytes =
      case len do
        126 -> :binary.decode_unsigned(recv(socket, 2))
        127 -> :binary.decode_unsigned(recv(socket, 8))
        n -> n
      end

    {opcode, if(bytes == 0, do: "", else: recv(socket, bytes))}
  end

  def json(socket) do
    {1, data} = read(socket)
    Jason.decode!(data)
  end

  def recv(socket, bytes, timeout \\ 3_000) do
    {:ok, data} = :gen_tcp.recv(socket, bytes, timeout)
    data
  end

  def close(socket) do
    frame(socket, 8, <<1000::16>>)
    assert {8, <<1000::16, _::binary>>} = read(socket)
    :gen_tcp.close(socket)
  end
end

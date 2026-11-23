defmodule PaseoRelay.TestHTTPResponse do
  @moduledoc false

  def read(socket) do
    :ok = :inet.setopts(socket, packet: :line)

    with {:ok, headers} <- recv_header_lines(socket, []),
         :ok <- :inet.setopts(socket, packet: :raw) do
      case Regex.run(~r/\r\ncontent-length: ([0-9]+)\r\n/i, headers, capture: :all_but_first) do
        [length] when length != "0" ->
          with {:ok, body} <- :gen_tcp.recv(socket, String.to_integer(length), 2_000),
               do: {:ok, headers <> body}

        _ ->
          {:ok, headers}
      end
    end
  end

  defp recv_header_lines(socket, lines) do
    case :gen_tcp.recv(socket, 0, 2_000) do
      {:ok, "\r\n"} -> {:ok, IO.iodata_to_binary(Enum.reverse(["\r\n" | lines]))}
      {:ok, line} -> recv_header_lines(socket, [line | lines])
      error -> error
    end
  end
end

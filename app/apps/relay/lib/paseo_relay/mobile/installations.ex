defmodule PaseoRelay.Mobile.Installations do
  @moduledoc false
  @behaviour :cowboy_handler
  alias PaseoRelay.Mobile.{Ledger, Wire}

  @impl true
  def init(request, ledger) do
    method = :cowboy_req.method(request)
    id = :cowboy_req.binding(:id, request)
    source = Wire.source(request)

    cond do
      PaseoRelay.Drain.draining?() -> Wire.error(request, :busy)
      :cowboy_req.qs(request) != "" -> Wire.error(request, :invalid)
      method == "POST" and id == :undefined -> enroll(request, ledger, source)
      Wire.canonical?(id, 16) -> manage(request, ledger, source, method, id)
      true -> Wire.error(request, :invalid)
    end
  end

  defp enroll(request, ledger, source) do
    with :ok <- Ledger.attempt(ledger, source),
         {:ok, body, request} <- :cowboy_req.read_body(request, %{length: 256, period: 1_000}),
         true <- byte_size(body) <= 256,
         {:ok, obj} when obj == %{} <- Jason.decode(body),
         {:ok, issued} <- Ledger.issue(ledger, source) do
      json(request, 201, issued)
    else
      {:error, reason} -> Wire.error(request, if(is_struct(reason), do: :invalid, else: reason))
      _ -> Wire.error(request, :invalid)
    end
  end

  defp manage(request, ledger, source, method, id) do
    base = "/v1/installations/" <> id
    rotate = base <> "/rotate"

    action =
      case {method, :cowboy_req.path(request)} do
        {"POST", ^rotate} -> :rotate
        {"DELETE", ^base} -> :revoke
        _ -> :invalid
      end

    with :ok <- Ledger.attempt(ledger, source),
         true <- action != :invalid,
         result <- Ledger.manage(ledger, action, id, Wire.bearer(request)) do
      case result do
        {:ok, credential} -> json(request, 200, credential)
        :ok -> Wire.reply(request, 204, %{}, "")
        {:error, reason} -> Wire.error(request, reason)
      end
    else
      {:error, reason} -> Wire.error(request, reason)
      false -> Wire.error(request, :invalid)
    end
  end

  defp json(req, status, value),
    do: Wire.reply(req, status, %{"content-type" => "application/json"}, Jason.encode!(value))
end

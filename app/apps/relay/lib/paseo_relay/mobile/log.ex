defmodule PaseoRelay.Mobile.Log do
  @moduledoc false

  # OTP, Ranch and Cowboy crash reports can carry an entire request, mailbox,
  # or callback state. A relay log event must never format those terms.
  def install do
    :logger.add_primary_filter(:omp_relay_metadata, {&__MODULE__.metadata/2, nil})
  end

  def access(status) do
    :logger.log(:notice, ~c"omp relay access", %{omp_http_status: status})
  end

  def metadata(
        %{msg: {:string, ~c"omp relay access"}, meta: %{omp_http_status: status}} = event,
        _
      )
      when is_integer(status) and status in 100..599 do
    %{
      event
      | msg: {:string, ~c"relay HTTP #{status}"},
        meta: Map.take(event.meta, [:pid, :time, :gl])
    }
  end

  def metadata(event, _) do
    %{
      event
      | msg: {:string, ~c"relay runtime event"},
        meta: Map.take(event.meta, [:pid, :time, :gl])
    }
  end
end

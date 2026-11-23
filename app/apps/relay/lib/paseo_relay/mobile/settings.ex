defmodule PaseoRelay.Mobile.Settings do
  @moduledoc false

  defstruct store_dir: "data",
            slots: 8,
            pending: 2,
            attach_ms: 15_000,
            window_bytes: 268_435_456,
            window_seconds: 86_400,
            rate_seconds: 60,
            issue_limit: 8,
            node_issues: 512,
            source_attempts: 240,
            node_attempts: 12_000,
            installation_attempts: 120,
            control_limit: 120

  def load!(env) do
    defaults = %__MODULE__{}
    dir = Map.get(env, "OMP_RELAY_STORE_DIR", defaults.store_dir)
    if dir == "", do: raise(ArgumentError, "OMP_RELAY_STORE_DIR must name a directory")

    Enum.reduce(
      Map.from_struct(defaults) |> Map.delete(:store_dir),
      %{defaults | store_dir: dir},
      fn {field, default}, settings ->
        key = "OMP_RELAY_" <> String.upcase(Atom.to_string(field))
        value = Map.get(env, key, Integer.to_string(default))

        case Integer.parse(value) do
          {n, ""} when n in 1..9_007_199_254_740_991 -> Map.put(settings, field, n)
          _ -> raise ArgumentError, "#{key} must be a positive safe integer"
        end
      end
    )
    |> validate!()
  end

  defp validate!(%{attach_ms: n}) when n > 15_000 do
    raise ArgumentError, "OMP_RELAY_ATTACH_MS must be at most 15000"
  end

  defp validate!(settings), do: settings
end

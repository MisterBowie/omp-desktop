defmodule PaseoRelay.Mobile.MeterTest do
  use ExUnit.Case, async: false

  alias PaseoRelay.Mobile.{Ledger, Settings, Wire}

  setup %{tmp_dir: dir} do
    settings = %Settings{
      store_dir: dir,
      issue_limit: 1,
      source_attempts: 2,
      window_bytes: 7,
      rate_seconds: 2_000_000_000
    }

    options = [settings: settings, name: :mr2_test_meter]
    start_supervised!({Ledger, options})
    %{ledger: :mr2_test_meter, options: options}
  end

  @tag :tmp_dir
  test "issuance and source limits survive reopening the database", ctx do
    assert {:ok, first} = Ledger.issue(ctx.ledger, "peer")
    assert {:error, {:quota, delay}} = Ledger.issue(ctx.ledger, "peer")
    assert delay > 0
    assert :ok = Ledger.attempt(ctx.ledger, "peer")
    assert :ok = Ledger.attempt(ctx.ledger, "peer")
    stop_supervised!(Ledger)
    start_supervised!({Ledger, ctx.options})
    assert {:error, {:quota, _}} = Ledger.issue(ctx.ledger, "peer")
    assert {:error, {:quota, _}} = Ledger.attempt(ctx.ledger, "peer")
    assert {:ok, second} = Ledger.issue(ctx.ledger, "other")
    refute first.serverId == second.serverId
  end

  @tag :tmp_dir
  test "removed storage fails closed on reads and writes", %{ledger: ledger, tmp_dir: dir} do
    assert {:ok, _} = Ledger.issue(ledger, "peer")
    # Simulate a missing mounted DB while its former fd is still open.
    File.rename!(Path.join(dir, "quota.dets"), Path.join(dir, "removed.dets"))
    refute Ledger.ready?(ledger)
    assert {:error, :busy} = Ledger.issue(ledger, "other")
  end

  @tag :tmp_dir
  test "route IDs and bearer encodings have a single spelling" do
    id = Wire.random(16)
    assert Wire.canonical?(id, 16)
    refute Wire.canonical?(id <> "=", 16)
    refute Wire.canonical?(Wire.random(15), 16)
    refute Wire.canonical?(String.duplicate("A", 21) <> "B", 16)
    refute Wire.canonical?("", 16)
  end
end

defmodule PaseoRelay.Mobile.Store do
  @moduledoc false

  # The single Ledger process serializes mutations. A successful mutating reply
  # always follows a disk sync. Do not silently repair or replace an existing DB.
  def open(dir, name) do
    file = Path.join(dir, "quota.dets")
    marker = Path.join(dir, "initialized")
    fresh? = not File.exists?(file) and not File.exists?(marker)

    with :ok <- File.mkdir_p(dir),
         true <- fresh? or File.exists?(file),
         {:ok, table} <- :dets.open_file(name, file: String.to_charlist(file), repair: false) do
      with :ok <- check_version(table, marker, fresh?), {:ok, stat} <- File.stat(file) do
        {:ok, %{table: table, file: file, inode: stat.inode, device: stat.major_device}}
      else
        _ ->
          :dets.close(table)
          :unavailable
      end
    else
      _ -> :unavailable
    end
  end

  defp check_version(table, marker, fresh?) do
    case {:dets.lookup(table, :format), File.read(marker)} do
      {[{:format, 1}], {:ok, "omp-relay/1\n"}} ->
        :ok

      {[], {:error, :enoent}} when fresh? ->
        with :ok <- :dets.insert(table, {:format, 1}),
             :ok <- :dets.sync(table),
             do: File.write(marker, "omp-relay/1\n", [:sync, :exclusive])

      _ ->
        :error
    end
  end

  def verify!(%{file: path, inode: inode, device: device, table: table}) do
    with {:ok, %{inode: ^inode, major_device: ^device}} <- File.stat(path),
         [{:format, 1}] <- :dets.lookup(table, :format) do
      :ok
    else
      _ -> throw(:storage_unavailable)
    end
  end

  def verify!(_unavailable), do: throw(:storage_unavailable)

  def read(db, key) do
    case :dets.lookup(db.table, key) do
      [{^key, value}] -> value
      [] -> nil
      _ -> throw(:storage_unavailable)
    end
  end

  def put!(db, rows) do
    with :ok <- :dets.insert(db.table, rows), :ok <- :dets.sync(db.table) do
      verify!(db)
    else
      _ -> throw(:storage_unavailable)
    end
  end

  # Only the current UTC window of a key is addressable. Remove inactive
  # rate-source and metering keys too, including after a restart.
  def sweep!(db, now) do
    spec = [{{{:counter, :_, :_}, {:"$1", :_}}, [{:"=<", :"$1", now}], [true]}]

    case :dets.select_delete(db.table, spec) do
      n when is_integer(n) -> :ok
      _ -> throw(:storage_unavailable)
    end
  end

  def close(%{table: table}), do: :dets.close(table)
  def close(_missing), do: :ok
end

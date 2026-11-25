import { IPC, type MobilePairingCode, type MobileRemoteState } from "@pi-desktop/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "../../lib/api";

export function useMobileRemote() {
  const [state, setState] = useState<MobileRemoteState>();
  const [code, setCode] = useState<MobilePairingCode>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(false);
  const mutation = useRef(0);
  const changing = useRef(false);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    const next = await invoke<MobileRemoteState>(IPC.invoke.mobileRemoteState);
    if (!mounted.current || sequence.current !== request) return;
    setState(next);
    setCode(current => current?.id === next.offerId ? current : undefined);
  }, []);

  useEffect(() => {
    mounted.current = true;
    const poll = () => {
      if (!changing.current) void refresh().catch(() => {
        if (mounted.current) { setFailed(true); setCode(undefined); }
      });
    };
    poll();
    const timer = window.setInterval(poll, 1000);
    return () => { mounted.current = false; sequence.current++; window.clearInterval(timer); };
  }, [refresh]);

  async function change(action: () => Promise<MobilePairingCode | void>, interrupt = false) {
    if (changing.current && !interrupt) return;
    const id = ++mutation.current;
    const current = () => mounted.current && id === mutation.current;
    changing.current = true;
    sequence.current++;
    setBusy(true);
    setFailed(false);
    try {
      const next = await action();
      if (current() && next) setCode(next);
    } catch {
      if (current()) { setFailed(true); setCode(undefined); }
    } finally {
      if (current()) {
        try { await refresh(); }
        catch { if (current()) { setFailed(true); setCode(undefined); } }
      }
      if (current()) { changing.current = false; setBusy(false); }
    }
  }
  return { state, code, busy, failed, change };
}

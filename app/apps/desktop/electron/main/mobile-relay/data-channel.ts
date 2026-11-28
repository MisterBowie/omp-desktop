import { randomUUID } from "node:crypto";
import { ProtectedChannel, type NoiseKeyPair } from "@pi-desktop/mobile-relay";
import type { DeviceTokenAuthenticator, RacpServer, ServerConnectionTransport } from "@pi-desktop/racp";
import WebSocket, { type RawData } from "ws";
import { wireId } from "./storage";
import type { MobileDeviceStore } from "./devices";

function isMobileBearer(token: unknown): token is string {
  if (typeof token !== "string") return false;
  if (token.startsWith("ppt1.")) return wireId(token.slice(5), 24);
  return token.startsWith("pdt1.") && wireId(token.slice(5), 32);
}

export function bytes(data: RawData): Buffer {
  return Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
}
export function attachDataSocket(socket: WebSocket, route: { relayUrl: string; serverId: string; connectionId: string },
  keyPair: NoiseKeyPair, store: MobileDeviceStore, authenticator: DeviceTokenAuthenticator, server: RacpServer): void {
  let phase: "preface" | "authenticating" | "accepted" | "closed" = "preface";
  let onMessage: Parameters<ServerConnectionTransport["onMessage"]>[0] | undefined;
  let onClose: (() => void) | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const close = (code: number, reason: string) => {
    phase = "closed";
    clearTimeout(deadline);
    socket.close(code, reason);
  };
  function rejectCredential() {
    try { channel.send('{"type":"auth_error","v":1,"code":"UNAUTHORIZED"}'); }
    finally { close(4001, "authentication failed"); }
  }
  async function admit(text: string) {
    try {
      const auth = JSON.parse(text);
      if (!auth || Object.keys(auth).sort().join(",") !== "connectionId,relayUrl,serverId,token,type,v" ||
          auth.type !== "auth" || auth.v !== 1 || auth.relayUrl !== route.relayUrl || auth.serverId !== route.serverId ||
          auth.connectionId !== route.connectionId || !isMobileBearer(auth.token)) throw Error();
      const identity = await authenticator.authenticate({ authorization: "Bearer " + auth.token, urlHasToken: false, connectionId: randomUUID() });
      // Yield a socket turn so buffered frames coalesced with the preface cannot
      // race the auth_ok boundary, even with a synchronous credential store.
      await new Promise<void>(resolve => setImmediate(resolve));
      if (phase !== "authenticating") return;
      if (!identity) { rejectCredential(); return; }
      if (identity.kind === "device") {
        if (!store.device(identity.device.deviceId)) { rejectCredential(); return; }
        identity.principal.relay = { enrollment: store.enrollment, deviceId: identity.device.deviceId };
      } else if (!await store.findPairing(identity.tokenHash)) throw Error();
      if (phase !== "authenticating") return;
      const admitted = server.accept(identity, {
        send: text => channel.send(text),
        close(code, reason) {
          if (phase === "accepted" && code === 4001) rejectCredential();
          else close(code, reason);
        },
        onMessage: handler => { onMessage = handler; }, onClose: handler => { onClose = handler; },
      });
      if (!admitted) return;
      clearTimeout(deadline);
      phase = "accepted";
      channel.setLimit(server.limits.maxFrameBytes);
      channel.send('{"type":"auth_ok","v":1}');
    } catch { close(4001, "authentication failed"); }
  }
  const channel = new ProtectedChannel({ role: "desktop", keyPair }, {
    send(frame) { if (socket.bufferedAmount > 2 * 1024 * 1024) throw Error("receiver too slow"); socket.send(frame); },
    close,
    ready() {
      channel.setLimit(4096);
      deadline = setTimeout(() => close(4001, "authentication failed"), 10_000);
    },
    record(text, length) {
      if (phase === "preface") { phase = "authenticating"; void admit(text); return; }
      if (phase !== "accepted" || JSON.parse(text)?.type === "auth") { close(4001, "authentication failed"); return; }
      onMessage?.(text, length);
    },
  });
  socket.on("message", (data, binary) => {
    if (phase !== "closed") channel.receive(binary ? bytes(data) : bytes(data).toString("utf8"));
  });
  socket.once("close", () => {
    phase = "closed"; clearTimeout(deadline); channel.dispose(); onClose?.();
  });
}

import { fromBase64, ProtectedChannel } from "@pi-desktop/mobile-relay";
import { RacpError } from "@pi-desktop/shared/racp-error";
import { RACP_DEFAULT_LIMITS } from "@pi-desktop/shared/racp";
import { RacpClient, type ClientTransport, type RacpClientOptions } from "./client.js";
import { checkPin, url64, type MobilePin } from "./mobile-offer.js";
export * from "./mobile-offer.js";
export * from "./mobile-recovery.js";

type Options = Pick<RacpClientOptions, "onEvent" | "onSubscriptionClosed"> & {
  signal: AbortSignal;
  onDisconnect(revoked: boolean): void;
  socket?: (url: URL, protocol: string) => WebSocket;
};

/** One fresh socket, one handshake and one bearer admission. The owner aborts even while dialing. */
export async function connectMobile(pin: MobilePin, bearer: string, options: Options): Promise<RacpClient> {
  checkPin(pin);
  options.signal.throwIfAborted();
  const connectionId = url64(crypto.getRandomValues(new Uint8Array(16)));
  const url = new URL(pin.relayUrl);
  url.search = new URLSearchParams({ v: "2", role: "client", serverId: pin.serverId, connectionId }).toString();
  const socket = (options.socket ?? ((u, p) => new WebSocket(u, p)))(url, "omp-relay.v1");
  socket.binaryType = "arraybuffer";
  let channel: ProtectedChannel | undefined;
  let phase: "opening" | "auth" | "rpc" | "closed" = "opening";
  let deliver: ((text: string) => void) | undefined;
  let closed: ((event: { code: number; reason: string }) => void) | undefined;
  let accept!: (transport: ClientTransport) => void;
  let reject!: (error: Error) => void;
  const admission = new Promise<ClientTransport>((resolve, fail) => { accept = resolve; reject = fail; });
  const abort = () => finish(false);
  let deadline = setTimeout(abort, 10_000);
  function finish(revoked: boolean) {
    if (phase === "closed") return;
    const wasConnected = phase === "rpc";
    phase = "closed";
    bearer = "";
    clearTimeout(deadline);
    options.signal.removeEventListener("abort", abort);
    channel?.dispose();
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    socket.close();
    reject(new RacpError(revoked ? "UNAUTHORIZED" : "HOST_DISCONNECTED", "Mobile connection closed"));
    closed?.({ code: 1000, reason: "closed" });
    if (wasConnected && !options.signal.aborted) options.onDisconnect(revoked);
  }
  options.signal.addEventListener("abort", abort, { once: true });
  socket.onerror = socket.onclose = abort;
  socket.onopen = () => {
    if (socket.protocol !== "omp-relay.v1" || phase !== "opening") return abort();
    try {
      channel = new ProtectedChannel({ role: "phone", desktopKey: fromBase64(pin.desktopPublicKey) }, {
        send(frame) {
          if (socket.bufferedAmount > 2 * 1024 * 1024) throw Error("mobile socket congested");
          socket.send(typeof frame === "string" ? frame : frame as Uint8Array<ArrayBuffer>);
        },
        close: abort,
        ready() {
          phase = "auth";
          channel!.setLimit(4096);
          clearTimeout(deadline);
          deadline = setTimeout(abort, 10_000);
          channel!.send(JSON.stringify({ type: "auth", v: 1, relayUrl: pin.relayUrl, serverId: pin.serverId, connectionId, token: bearer }));
          bearer = "";
        },
        record(text) {
          const frame = JSON.parse(text);
          if (frame?.type === "auth_error" && frame.v === 1 && frame.code === "UNAUTHORIZED") return finish(true);
          if (phase === "rpc" && frame?.jsonrpc === "2.0" && deliver) return deliver(text);
          if (phase !== "auth" || frame?.type !== "auth_ok" || frame.v !== 1 || Object.keys(frame).length !== 2) return abort();
          clearTimeout(deadline);
          phase = "rpc";
          channel!.setLimit(RACP_DEFAULT_LIMITS.maxFrameBytes);
          accept({ send: value => channel!.send(value), close: abort, onMessage: cb => { deliver = cb; },
            onClose: cb => { closed = cb; }, onError() {} });
        },
      });
    } catch { abort(); }
  };
  socket.onmessage = e => {
    if (!channel || (typeof e.data !== "string" && !(e.data instanceof ArrayBuffer))) return abort();
    channel.receive(typeof e.data === "string" ? e.data : new Uint8Array(e.data));
  };
  const client = new RacpClient({
    transport: () => admission,
    client: { name: "OMP Remote", version: "1" },
    requestTimeoutMs: 10_000,
    maxReceiveBytes: RACP_DEFAULT_LIMITS.maxFrameBytes,
    capabilities: { eventReplay: true, hostEvents: true, history: true, approvals: true, inputRequests: true, turnQueue: true },
    onEvent: options.onEvent,
    onSubscriptionClosed: options.onSubscriptionClosed,
    validateInitialize(init) {
      if (phase !== "rpc" || init.protocolVersion !== "1.0" || init.capabilities?.mobileRelayProfile !== 1) {
        throw new RacpError("PROTOCOL_MISMATCH", "Unsupported mobile profile");
      }
      channel!.setLimit(Math.min(RACP_DEFAULT_LIMITS.maxFrameBytes, init.limits.maxFrameBytes));
    },
  });
  try { await client.connect(); return client; }
  catch (error) { abort(); throw error; }
}

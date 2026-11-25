import { once, EventEmitter } from "node:events";
import { isMobileRelayUrl } from "@pi-desktop/shared";
import { MAX_WIRE_BYTES, type NoiseKeyPair } from "@pi-desktop/mobile-relay";
import { DeviceTokenAuthenticator, type RacpServer } from "@pi-desktop/racp";
import WebSocket from "ws";
import { attachDataSocket, bytes } from "./data-channel";
import { MobileDeviceStore } from "./devices";
import { RelayVault, wireId, type Installation } from "./storage";

export const RELAY_PROTOCOL = "omp-relay.v1";

/** Production dials the configured TLS authority. Tests supply loopback I/O
 * for the MR2 container, whose release listener sits behind a TLS edge. */
export type RelayIo = {
  post(url: URL, init: RequestInit): Promise<Response>;
  dial(url: URL, token: string, maxPayload: number): WebSocket;
};
const tlsIo: RelayIo = {
  post: (url, init) => fetch(url, init),
  dial: (url, token, maxPayload) => new WebSocket(url, RELAY_PROTOCOL, {
    headers: { Authorization: "Bearer " + token }, followRedirects: false, perMessageDeflate: false,
    maxPayload, handshakeTimeout: 10_000,
  }),
};
type ConnectionOptions = {
    dataDir: string; relayUrl: string; vault: RelayVault;
    server(devices: MobileDeviceStore, auth: DeviceTokenAuthenticator): RacpServer;
    io?: RelayIo;
    now?: () => number;
};

export class DesktopRelayConnection {
  private control?: WebSocket;
  private registered = false;
  private readonly lifecycle = new AbortController();
  private readonly events = new EventEmitter();
  async waitForRegistration() {
    if (!this.online) await once(this.events, "registered", {
      signal: AbortSignal.any([this.lifecycle.signal, AbortSignal.timeout(10_000)]),
    });
  }
  disconnectDevice(id: string) { this.server?.disconnectDevice(id); }
  get online(): boolean { return this.registered && !this.stopped; }
  private readonly data = new Map<string, WebSocket>();
  private retry?: ReturnType<typeof setTimeout>;
  private delay = 500;
  private stopped = false;
  private rotating = false;
  private installation?: Installation;
  private readonly key: NoiseKeyPair;
  private server?: RacpServer;
  private devices?: MobileDeviceStore;
  private authenticator?: DeviceTokenAuthenticator;

  private readonly options: ConnectionOptions;

  constructor(options: ConnectionOptions) {
    this.options = options;
    if (!isMobileRelayUrl(options.relayUrl)) throw Error("invalid relay URL");
    this.key = options.vault.desktopKey();
  }

  private async post(path: string, expected: number, token?: string) {
    const url = new URL(this.options.relayUrl);
    url.protocol = "https:";
    url.pathname = path;
    const response = await (this.options.io ?? tlsIo).post(url, { method: "POST", redirect: "error",
      headers: { "content-type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      signal: AbortSignal.any([this.lifecycle.signal, AbortSignal.timeout(10_000)]), body: "{}" });
    if (response.status !== expected || response.headers.get("cache-control") !== "no-store") throw Error("relay enrollment refused");
    // The relay is an untrusted operator. Bound the body before JSON allocation.
    const reader = response.body?.getReader();
    if (!reader) throw Error("missing enrollment");
    const parts: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > 4096) throw Error("invalid enrollment");
        parts.push(value);
      }
      return JSON.parse(Buffer.concat(parts).toString("utf8"));
    } finally { await reader.cancel(); }
  }

  async start(): Promise<void> {
    const { vault, relayUrl, dataDir } = this.options;
    let installation = vault.installation(relayUrl);
    if (!installation) {
      const issued = await this.post("/v1/installations", 201);
      if (!wireId(issued.serverId) || !wireId(issued.installationId) || !wireId(issued.installationToken, 32)) throw Error("invalid enrollment");
      if (this.stopped) return;
      installation = { serverId: issued.serverId, installationId: issued.installationId, installationToken: issued.installationToken };
      vault.saveInstallation(relayUrl, installation);
    }
    if (this.stopped) return;
    this.installation = installation;
    this.devices = new MobileDeviceStore(dataDir, relayUrl, installation.serverId, this.key.publicKey, this.options.now);
    this.authenticator = new DeviceTokenAuthenticator(this.devices, this.options.now);
    this.server = this.options.server(this.devices, this.authenticator);
    this.openControl();
  }

  async rotate(): Promise<void> {
    if (this.rotating || !this.installation || this.stopped) throw Error("rotation unavailable");
    this.rotating = true;
    try {
      const current = this.installation;
      const next = await this.post("/v1/installations/" + current.installationId + "/rotate", 200, current.installationToken);
      if (!wireId(next.installationToken, 32)) throw Error("invalid installation token");
      this.installation = { ...current, installationToken: next.installationToken };
      this.options.vault.saveInstallation(this.options.relayUrl, this.installation);
    } finally { this.rotating = false; }
  }

  private dial(id?: string): WebSocket {
    const url = new URL(this.options.relayUrl);
    const installation = this.installation!;
    url.search = new URLSearchParams({ v: "2", role: "server", serverId: installation.serverId, ...(id ? { connectionId: id } : {}) }).toString();
    const socket = (this.options.io ?? tlsIo).dial(url, installation.installationToken, id ? MAX_WIRE_BYTES : 65536);
    socket.on("error", () => socket.terminate());
    socket.once("open", () => { if (socket.protocol !== RELAY_PROTOCOL || this.stopped) socket.close(1008, "invalid protocol"); });
    return socket;
  }

  private openControl(): void {
    if (this.stopped) return;
    const socket = this.dial();
    this.control = socket;
    socket.on("message", (raw, binary) => {
      if (socket !== this.control || this.stopped) return;
      try {
        if (binary) throw Error();
        const msg = JSON.parse(bytes(raw).toString("utf8"));
        if (msg.type === "sync" && Array.isArray(msg.connectionIds) && msg.connectionIds.every((id: unknown) => wireId(id))) {
          const ids = new Set<string>(msg.connectionIds);
          for (const [id, data] of this.data) if (!ids.has(id)) data.terminate();
          for (const id of ids) this.openData(id);
          this.registered = true;
          this.events.emit("registered");
          this.delay = 500;
        } else if (msg.type === "connected" && wireId(msg.connectionId)) this.openData(msg.connectionId);
        else if (msg.type === "disconnected" && wireId(msg.connectionId)) this.data.get(msg.connectionId)?.terminate();
        else if (msg.type === "ping") socket.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        else if (msg.type !== "pong") throw Error();
      } catch { socket.close(1008, "invalid control"); }
    });
    socket.once("close", () => {
      this.control = undefined;
      this.registered = false;
      for (const data of this.data.values()) data.terminate();
      this.data.clear();
      if (!this.stopped) {
        this.retry = setTimeout(() => this.openControl(), this.delay * (1 + Math.random()));
        this.delay = Math.min(30_000, this.delay * 2);
      }
    });
  }

  private openData(id: string): void {
    if (this.data.has(id) || this.stopped) return;
    if (this.data.size >= 64) throw Error("data connection limit");
    const socket = this.dial(id);
    this.data.set(id, socket);
    socket.once("open", () => {
      if (socket.readyState !== WebSocket.OPEN) return;
      attachDataSocket(socket, { relayUrl: this.options.relayUrl, connectionId: id, serverId: this.installation!.serverId },
        this.key, this.devices!, this.authenticator!, this.server!);
    });
    socket.once("close", () => { if (this.data.get(id) === socket) this.data.delete(id); });
  }

  close(): void {
    this.stopped = true;
    this.devices?.invalidateOffer();
    this.lifecycle.abort();
    clearTimeout(this.retry);
    this.control?.terminate();
    for (const data of this.data.values()) data.terminate();
    this.server?.close();
  }
}

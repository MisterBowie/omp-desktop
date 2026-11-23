import { createNoiseInitiator, createNoiseResponder, type NoiseHandshake, type NoiseKeyPair } from "./noise/index.js";
import { decodeProtectedRecord, encodeProtectedRecord, MAX_FRAME_BYTES, protectedRecordByteLength } from "./protected-records.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
export const MOBILE_PROLOGUE = encoder.encode("omp-desktop/mobile-relay/1");
export const MAX_WIRE_BYTES = 4 * Math.ceil(protectedRecordByteLength(MAX_FRAME_BYTES) / 3);
export type RelayFrame = string | Uint8Array;
type Peer = { role: "phone"; desktopKey: Uint8Array } | { role: "desktop"; keyPair: NoiseKeyPair };
type Events = {
  send(frame: RelayFrame): void;
  close(code: number, reason: string): void;
  ready(): void;
  record(text: string, bytes: number): void;
};

export function toBase64(bytes: Uint8Array): string {
  let chars = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chars += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(chars);
}

export function fromBase64(text: string): Uint8Array {
  if (typeof text !== "string" || text.length % 4 !== 0) throw Error("invalid base64");
  const bytes = Uint8Array.from(atob(text), c => c.charCodeAt(0));
  if (toBase64(bytes) !== text) throw Error("noncanonical base64");
  return bytes;
}

/** Owns exactly one socket. Calls to receive and send preserve WS message order. */
export class ProtectedChannel {
  private handshake?: NoiseHandshake;
  private keys?: ReturnType<NoiseHandshake["split"]>;
  private hello?: string;
  private readyFrame?: string;
  private binary: boolean;
  private limit = MAX_FRAME_BYTES;
  private readonly phone: boolean;
  private timer: ReturnType<typeof setTimeout>;
  private ended = false;

  constructor(peer: Peer, private readonly events: Events, binary = true) {
    this.phone = peer.role === "phone";
    this.binary = binary;
    this.handshake = peer.role === "phone"
      ? createNoiseInitiator({ remoteStatic: peer.desktopKey, prologue: MOBILE_PROLOGUE })
      : createNoiseResponder({ localStatic: peer.keyPair, prologue: MOBILE_PROLOGUE });
    this.timer = setTimeout(() => this.fail(true), 10_000);
    if (this.phone) {
      const message = this.handshake.writeMessage(Uint8Array.of(1, Number(binary)));
      this.hello = JSON.stringify({ type: "e2ee_hello", key: toBase64(message.subarray(0, 32)),
        protected: { v: 1, message: toBase64(message) } });
      events.send(this.hello);
    }
  }

  setLimit(bytes: number): void {
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_FRAME_BYTES) throw Error("invalid record limit");
    this.limit = bytes;
  }

  receive(frame: RelayFrame): void {
    if (this.ended) return;
    const envelope = typeof frame === "string" && frame.startsWith("{");
    try {
      if (!this.keys || envelope) {
        if (typeof frame !== "string" || frame.length > 4096 || encoder.encode(frame).length > 4096) throw Error();
        if (this.keys) {
          if (this.phone && frame === this.readyFrame) return;
          if (!this.phone && frame === this.hello) { this.events.send(this.readyFrame!); return; }
          throw Error();
        }
        this.finishHandshake(frame);
        return;
      }
      const cap = protectedRecordByteLength(this.limit);
      if (this.binary !== (typeof frame !== "string")) throw Error();
      if (frame.length > (this.binary ? cap : 4 * Math.ceil(cap / 3))) throw Error();
      const record = typeof frame === "string" ? fromBase64(frame) : frame;
      if (record.length > cap) throw Error();
      const { data, kind } = decodeProtectedRecord(record, this.keys.receive);
      if (kind !== (this.binary ? "binary" : "text")) throw Error();
      this.events.record(decoder.decode(data), data.length);
    } catch {
      this.fail(!this.keys || envelope);
    }
  }

  private finishHandshake(frame: string): void {
    const packet = JSON.parse(frame);
    if (packet?.type !== (this.phone ? "e2ee_ready" : "e2ee_hello") || packet.protected?.v !== 1) throw Error();
    const message = fromBase64(packet.protected.message);
    if (message.length !== 50 || (!this.phone && packet.key !== toBase64(message.subarray(0, 32)))) throw Error();
    const handshake = this.handshake!;
    const flags = handshake.readMessage(message);
    if (flags.length !== 2 || flags[0] !== 1 || flags[1] > 1 || (this.phone && flags[1] && !this.binary)) throw Error();
    this.binary = this.binary && flags[1] === 1;
    if (this.phone) {
      this.readyFrame = frame;
    } else {
      this.hello = frame;
      this.readyFrame = JSON.stringify({ type: "e2ee_ready", protected: {
        v: 1, message: toBase64(handshake.writeMessage(Uint8Array.of(1, Number(this.binary)))),
      } });
    }
    this.keys = handshake.split();
    this.handshake = undefined;
    clearTimeout(this.timer);
    if (!this.phone) this.events.send(this.readyFrame);
    this.events.ready();
  }

  send(text: string): void {
    if (!this.keys || this.ended) throw Error("protected channel unavailable");
    try {
      if (text.length > this.limit) throw Error();
      const data = encoder.encode(text);
      if (data.length > this.limit) throw Error();
      const record = encodeProtectedRecord(this.binary ? "binary" : "text", data, this.keys.send);
      this.events.send(this.binary ? record : toBase64(record));
    } catch {
      this.fail(false);
      throw Error("protected record send failed");
    }
  }

  dispose(): void {
    this.ended = true;
    clearTimeout(this.timer);
    this.keys?.send.clear();
    this.keys?.receive.clear();
    this.keys = this.handshake = this.hello = this.readyFrame = undefined;
  }

  private fail(handshake: boolean): void {
    if (this.ended) return;
    this.dispose();
    this.events.close(handshake ? (this.phone ? 4002 : 1008) : (this.phone ? 4003 : 1011),
      handshake ? "protected handshake failed" : "protected record failed");
  }
}

import { createHash } from "node:crypto";
import { x25519 } from "@noble/curves/ed25519.js";
import { describe, expect, it, vi } from "vitest";
import { MOBILE_PROLOGUE, MAX_WIRE_BYTES, ProtectedChannel, type RelayFrame } from "./channel.js";
import { createNoiseInitiator, createNoiseResponder, generateNoiseKeyPair } from "./noise/index.js";
import fixture from "./noise/fixtures/nk-25519-chachapoly-sha256.json";
import { encodeProtectedRecord } from "./protected-records.js";

const vector = fixture.vectors[0];
function key(hex: string) {
  const secretKey = Buffer.from(hex, "hex");
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}
function split() {
  const localStatic = key(vector.resp_static);
  const a = createNoiseInitiator({ remoteStatic: localStatic.publicKey, prologue: MOBILE_PROLOGUE, ephemeral: key(vector.init_ephemeral) });
  const b = createNoiseResponder({ localStatic, prologue: MOBILE_PROLOGUE, ephemeral: key(vector.resp_ephemeral) });
  const flags = Uint8Array.of(1, 1);
  const first = a.writeMessage(flags);
  expect(b.readMessage(first)).toEqual(flags);
  const second = b.writeMessage(flags);
  expect(a.readMessage(second)).toEqual(flags);
  return { first, second, hash: a.handshakeHash(), sender: a.split().send };
}
it("matches the project NK messages and handshake hash", () => {
  const { first, second, hash } = split();
  expect(Buffer.from(first).toString("hex")).toBe("ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944cc40b99291aa934f1997586f3b5852e6b4f4");
  expect(Buffer.from(second).toString("hex")).toBe("95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843c2d5457076f4fb1b6a905b59928266306285");
  expect(Buffer.from(hash).toString("hex")).toBe("edc1efe3e2c3739a509ed6014c3246832589e63fdd9744f78113fd957a8bc3aa");
});
const auth = JSON.stringify({ type: "auth", v: 1, relayUrl: "wss://relay.invalid/ws", serverId: Buffer.alloc(16).toString("base64url"),
  connectionId: Buffer.alloc(16, 1).toString("base64url"), token: "vector-only" });
it.each([
  [auth, 179, "974e656fd9c3279da23cfe8cdc01dc144599ce45339f7fa515b65dc79f9e5eac"],
  [JSON.stringify("a".repeat(65511)), 65537, "47fd12bb274c6de466b60d5a57bca8ceea5ae97cc278738f83147d72e91ef9df"],
  [JSON.stringify("a".repeat(65512)), 65562, "9321a3e903cbdc209c576f2a14d8b551c883c5995a4a063d950d59684129f024"],
] as const)("matches a project record digest %#", (payload, bytes, digest) => {
  const frame = encodeProtectedRecord("binary", Buffer.from(payload), split().sender);
  expect(frame.length).toBe(bytes);
  expect(createHash("sha256").update(frame).digest("hex")).toBe(digest);
});

function pair(binary = true) {
  const keyPair = generateNoiseKeyPair();
  const sink = () => ({ send: vi.fn<(frame: RelayFrame) => void>(), ready: vi.fn(), close: vi.fn(), record: vi.fn() });
  const a = sink(), b = sink();
  const phone = new ProtectedChannel({ role: "phone", desktopKey: keyPair.publicKey }, a, binary);
  const desktop = new ProtectedChannel({ role: "desktop", keyPair }, b);
  desktop.receive(a.send.mock.calls[0][0]);
  phone.receive(b.send.mock.calls[0][0]);
  expect(a.ready).toHaveBeenCalledOnce();
  return { phone, desktop, a, b };
}
describe("protected dispatch", () => {
  it.each([true, false])("round trips a multichunk UTF-8 record (binary=%s)", binary => {
    const { phone, desktop, a, b } = pair(binary);
    const payload = JSON.stringify("题".repeat(60_000));
    phone.send(payload);
    desktop.receive(a.send.mock.lastCall![0]);
    expect(b.record).toHaveBeenCalledWith(payload, Buffer.byteLength(payload));
    desktop.dispose(); phone.dispose();
  });
  it.each(["tag", "replay", "reflection", "gap", "truncated", "oversize", "downgrade", "wire-kind"])("closes on %s before dispatch", fault => {
    const { phone, desktop, a, b } = pair();
    phone.send("{}");
    const first = a.send.mock.lastCall![0] as Uint8Array;
    let bad: RelayFrame = first.slice();
    if (fault === "tag") bad[3] ^= 1;
    if (fault === "replay") { desktop.receive(first); b.record.mockClear(); }
    if (fault === "reflection") { desktop.send("{}"); bad = b.send.mock.lastCall![0]; }
    if (fault === "gap") { phone.send("{}"); bad = a.send.mock.lastCall![0]; }
    if (fault === "truncated") bad = first.subarray(0, -1);
    if (fault === "oversize") bad = new Uint8Array(MAX_WIRE_BYTES + 1);
    if (fault === "downgrade") bad = JSON.stringify({ type: "e2ee_hello", key: "legacy" });
    if (fault === "wire-kind") bad = Buffer.from(first).toString("base64");
    desktop.receive(bad);
    desktop.receive(first);
    expect(b.close).toHaveBeenCalledOnce();
    expect(b.record).not.toHaveBeenCalled();
    phone.dispose();
  });
});

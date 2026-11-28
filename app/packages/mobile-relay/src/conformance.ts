// Shipped exclusively in the device-test bundle. All key material here is public test data.
import { x25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex as hex, hexToBytes as bytes } from "@noble/hashes/utils.js";
import fixture from "./noise/fixtures/nk-25519-chachapoly-sha256.json" with { type: "json" };
import { createNoiseInitiator, createNoiseResponder, generateNoiseKeyPair } from "./noise/index.js";
import { MOBILE_PROLOGUE, MAX_WIRE_BYTES, ProtectedChannel, toBase64, type RelayFrame } from "./channel.js";
import { encodeProtectedRecord } from "./protected-records.js";

const keyPair = (value: string) => ({ secretKey: bytes(value), publicKey: x25519.getPublicKey(bytes(value)) });
const empty = new Uint8Array(0);
function assertEqual(actual: string | number, expected: string | number) {
  if (actual !== expected) throw Error("Mobile vector mismatch");
}
function peers(vector: typeof fixture.vectors[number], prologue?: Uint8Array) {
  return [
    createNoiseInitiator({ remoteStatic: bytes(vector.init_remote_static), prologue: prologue ?? bytes(vector.init_prologue),
      ephemeral: keyPair(vector.init_ephemeral) }),
    createNoiseResponder({ localStatic: keyPair(vector.resp_static), prologue: prologue ?? bytes(vector.resp_prologue),
      ephemeral: keyPair(vector.resp_ephemeral) }),
  ] as const;
}
function project() {
  const [phone, desktop] = peers(fixture.vectors[0]!, MOBILE_PROLOGUE);
  const flag = Uint8Array.of(1, 1);
  const first = phone.writeMessage(flag);
  desktop.readMessage(first);
  const second = desktop.writeMessage(flag);
  phone.readMessage(second);
  return { first: hex(first), second: hex(second), hash: hex(phone.handshakeHash()), sender: phone.split().send };
}
function rejection(fault: string) {
  const keys = generateNoiseKeyPair();
  let a: RelayFrame = "", b: RelayFrame = "", delivered = 0, closed = 0;
  const desktop = new ProtectedChannel({ role: "desktop", keyPair: keys }, {
    send: f => { b = f; }, close: () => { closed++; }, ready() {}, record: () => { delivered++; },
  });
  const phone = new ProtectedChannel({ role: "phone", desktopKey: keys.publicKey }, {
    send: f => { a = f; }, close() {}, ready() {}, record() {},
  });
  try {
    desktop.receive(a); phone.receive(b); phone.send("{}");
    const good = (a as unknown as Uint8Array).slice();
    let bad: RelayFrame = good.slice();
    switch (fault) {
      case "tag": bad[3] ^= 1; break;
      case "replay": desktop.receive(good); assertEqual(delivered, 1); delivered = 0; break;
      case "reflection": desktop.send("{}"); bad = b; break;
      case "gap": phone.send("{}"); bad = a; break;
      case "truncated": bad = good.subarray(0, -1); break;
      case "oversize": bad = new Uint8Array(MAX_WIRE_BYTES + 1); break;
      case "downgrade": bad = '{"type":"e2ee_hello","key":"legacy"}'; break;
      case "wire-kind": bad = toBase64(good); break;
    }
    desktop.receive(bad);
    desktop.receive(good);
    assertEqual(closed, 1); assertEqual(delivered, 0);
    return fault;
  } finally { desktop.dispose(); phone.dispose(); }
}
export function runDeviceVectors() {
  const published = fixture.vectors.map(vector => {
    const [phone, desktop] = peers(vector);
    const [m1, m2, ...messages] = vector.messages;
    const first = phone.writeMessage(bytes(m1!.payload));
    assertEqual(hex(first), m1!.ciphertext); assertEqual(hex(desktop.readMessage(first)), m1!.payload);
    const second = desktop.writeMessage(bytes(m2!.payload));
    assertEqual(hex(second), m2!.ciphertext); assertEqual(hex(phone.readMessage(second)), m2!.payload);
    const hash = hex(phone.handshakeHash());
    assertEqual(hash, hex(desktop.handshakeHash()));
    if (vector.handshake_hash) assertEqual(hash, vector.handshake_hash);
    const a = phone.split(), b = desktop.split();
    const records = messages.map((m, i) => {
      const wire = (i % 2 ? b : a).send.encryptWithAd(empty, bytes(m.payload));
      assertEqual(hex(wire), m.ciphertext);
      assertEqual(hex((i % 2 ? a : b).receive.decryptWithAd(empty, wire)), m.payload);
      return hex(wire);
    });
    return { source: vector.source, first: hex(first), second: hex(second), hash, records };
  });
  const { first, second, hash } = project();
  assertEqual(first, "ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944cc40b99291aa934f1997586f3b5852e6b4f4");
  assertEqual(second, "95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843c2d5457076f4fb1b6a905b59928266306285");
  assertEqual(hash, "edc1efe3e2c3739a509ed6014c3246832589e63fdd9744f78113fd957a8bc3aa");
  const auth = JSON.stringify({ type: "auth", v: 1, relayUrl: "wss://relay.invalid/ws",
    serverId: "AAAAAAAAAAAAAAAAAAAAAA", connectionId: "AQEBAQEBAQEBAQEBAQEBAQ", token: "vector-only" });
  const cases = [
    [auth, 179, "974e656fd9c3279da23cfe8cdc01dc144599ce45339f7fa515b65dc79f9e5eac"],
    [JSON.stringify("a".repeat(65511)), 65537, "47fd12bb274c6de466b60d5a57bca8ceea5ae97cc278738f83147d72e91ef9df"],
    [JSON.stringify("a".repeat(65512)), 65562, "9321a3e903cbdc209c576f2a14d8b551c883c5995a4a063d950d59684129f024"],
  ] as const;
  const digests = cases.map(([text, length, known]) => {
    const wire = encodeProtectedRecord("binary", new TextEncoder().encode(text), project().sender);
    const digest = hex(sha256(wire));
    assertEqual(wire.length, length); assertEqual(digest, known);
    return digest;
  });
  return { published, first, second, hash, digests,
    rejected: ["tag", "replay", "reflection", "gap", "truncated", "oversize", "downgrade", "wire-kind"].map(rejection) };
}

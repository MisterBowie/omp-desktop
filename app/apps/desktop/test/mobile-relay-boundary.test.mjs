import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as nextTick } from "node:timers/promises";
import { ProtectedChannel, generateNoiseKeyPair } from "@pi-desktop/mobile-relay";
import { hashToken, newDeviceToken } from "@pi-desktop/racp";
import { testStorage } from "./mobile-relay/fixture.mjs";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { MobileDeviceStore } = await import("../electron/main/mobile-relay/devices.ts");
const { RelayVault, readRelaySettings } = await import("../electron/main/mobile-relay/storage.ts");
const { createMobileTranscripts } = await import("../electron/main/mobile-relay/transcripts.ts");
const { attachDataSocket } = await import("../electron/main/mobile-relay/data-channel.ts");
const url = "wss://relay.invalid/ws";
const wireId = (bytes = 16) => randomBytes(bytes).toString("base64url");
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "omp-relay-store-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

test("enrollment secrets stay sealed across reload; device hashes bind to the relay, route and desktop key", async t => {
  const dir = temp(t), storage = testStorage(), vault = new RelayVault(dir, storage);
  const installation = { installationId: wireId(), installationToken: wireId(32), serverId: wireId() };
  const key = vault.desktopKey(), token = newDeviceToken();
  vault.saveInstallation(url, installation);
  const reopened = new RelayVault(dir, storage);
  assert.equal(reopened.installation(url).installationToken === installation.installationToken, true);
  assert.equal(Buffer.from(key.secretKey).equals(reopened.desktopKey().secretKey), true);
  const store = new MobileDeviceStore(dir, url, installation.serverId, key.publicKey);
  await store.saveDevice({ deviceId: "fixture", label: "device", roles: ["owner"], sessionIds: ["session"],
    createdAt: new Date().toISOString(), tokenHash: hashToken(token) });
  const contents = readdirSync(join(dir, "mobile-relay")).map(file => readFileSync(join(dir, "mobile-relay", file), "utf8")).join("\n");
  for (const secret of [token, installation.installationToken, Buffer.from(key.secretKey).toString("base64")]) {
    assert.equal(contents.includes(secret), false);
  }
  assert.ok(contents.includes(hashToken(token)));
  for (const args of [["wss://other.invalid/ws", installation.serverId, key.publicKey], [url, wireId(), key.publicKey],
    [url, installation.serverId, generateNoiseKeyPair().publicKey]]) {
    assert.equal(new MobileDeviceStore(dir, ...args).device("fixture"), undefined);
  }
  const again = new MobileDeviceStore(dir, url, installation.serverId, key.publicKey);
  assert.equal(again.device("fixture").deviceId, "fixture");
  await again.revokeDevice("fixture", new Date().toISOString());
  assert.equal(store.device("fixture"), undefined);
  assert.throws(() => new RelayVault(dir, { isEncryptionAvailable: () => false }));
});

test("an explicit canonical WSS endpoint enables the relay with the ask ceiling", t => {
  const dir = temp(t);
  assert.equal(readRelaySettings(dir), null);
  const write = relayUrl => writeFileSync(join(dir, "mobile-relay.json"), JSON.stringify({ enabled: true, relayUrl }));
  for (const other of ["ws://relay.invalid/ws", url + "?v=2", url + "#route", "wss://user@relay.invalid/ws", "wss://a..b/ws", "wss://RELAY.invalid/ws", "wss://relay.invalid:443/ws", "wss://*.example/ws"]) {
    write(other); assert.throws(() => readRelaySettings(dir));
  }
  write(url); assert.deepEqual(readRelaySettings(dir), { relayUrl: url, remoteMaxPermissionMode: "ask" });
});

test("an RPC received while the protected auth preface is pending never reaches RACP", async () => {
  const socket = new EventEmitter(), keyPair = generateNoiseKeyPair(), frames = [], outbound = [], closed = [];
  socket.send = frame => frames.push(frame);
  socket.close = code => { closed.push(code); socket.emit("close"); };
  const route = { relayUrl: url, serverId: wireId(), connectionId: wireId() };
  const pending = Promise.withResolvers();
  let accepts = 0;
  attachDataSocket(socket, route, keyPair, {}, { authenticate: () => pending.promise }, { accept() { accepts++; } });
  const phone = new ProtectedChannel({ role: "phone", desktopKey: keyPair.publicKey }, {
    send: frame => outbound.push(frame), ready() {}, record() {}, close() {},
  });
  const send = () => {
    const frame = outbound.shift();
    socket.emit("message", Buffer.from(frame), typeof frame !== "string");
  };
  send(); phone.receive(frames.shift());
  phone.send(JSON.stringify({ type: "auth", v: 1, ...route, token: newDeviceToken() }));
  send();
  phone.send(JSON.stringify({ jsonrpc: "2.0", method: "connection/ping", params: {}, id: 1 }));
  send();
  pending.resolve(null); await nextTick();
  assert.deepEqual(closed, [4001]); assert.equal(accepts, 0); assert.deepEqual(frames, []);
  phone.dispose();
});

test("native history applies the 200-row cap, exclusive cursor, negotiated bytes and stable item reads", async () => {
  const messages = Array.from({ length: 405 }, (_, i) =>
    ({ id: "e" + i, createdAt: "2026-01-01T00:00:00Z", role: "user", content: "消息" + i }));
  const data = createMobileTranscripts(async (_channel, [request]) => {
    const center = messages.findIndex(m => m.id === request.messageAround);
    const start = center < 0 ? Math.max(0, messages.length - request.messageLimit) : Math.max(0, center - Math.floor(request.messageLimit / 2));
    return {session: {messages: messages.slice(start, start + request.messageLimit), messageStart: start}};
  });
  const recent = await data.history("s", {limit:1000}, 100000);
  assert.equal(recent.items.length, 200);
  assert.equal(recent.items[0].id, "e205");
  const prior = await data.history("s", {beforeItemId:"e205", limit:1000}, 100000);
  assert.equal(prior.items[0].id, "e5");
  assert.equal(prior.items.at(-1).id, "e204");
  const bounded = await data.history("s", {beforeItemId:"e205", limit:200}, 1000);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded.items)) <= 1000 && bounded.items.length < 200);
  Object.assign(messages[404], {role:"tool", content:"细节".repeat(4000), isError:true, toolCallId:"tool", parentToolCallId:"parent", agentName:"child"});
  const [row] = (await data.history("s", {itemId:"e404"}, 1000)).items;
  assert.equal(row.truncated, true);
  assert.deepEqual([row.id, row.parentToolCallId, row.agentName, row.content.isError], ["e404","parent","child",true]);
  assert.ok(Buffer.byteLength(JSON.stringify(row)) <= 1000);
  await assert.rejects(data.history("s", {itemId:"withdrawn"}, 1000), e => e.code === "CURSOR_EXPIRED");
});

test("mobile offers replace, expire, and commit one owner scoped to this route", async t => {
  const dir = temp(t);
  const key = new RelayVault(dir, testStorage()).desktopKey().publicKey, id = wireId();
  let time = Date.now();
  const store = new MobileDeviceStore(dir, url, id, key, () => time);
  const offer = () => {
    const code = store.offer();
    const payload = JSON.parse(Buffer.from(code.link.split("#offer=")[1], "base64url"));
    assert.deepEqual(Object.keys(payload).sort(), ["desktopPublicKey", "expiresAt", "minimumSecurityMode", "pairingToken", "relayUrl", "serverId", "v"]);
    assert.equal(Date.parse(payload.expiresAt), time + 300000);
    return { code, token: payload.pairingToken, hash: hashToken(payload.pairingToken) };
  };
  const replaced = offer(), expiring = offer();
  assert.equal(await store.findPairing(replaced.hash), null);
  time += 300000;
  assert.equal(store.exchange(expiring.hash, "Expired"), null);
  const pending = offer();
  const wrongRoute = new MobileDeviceStore(dir, "wss://other.invalid/ws", id, key);
  assert.equal(wrongRoute.exchange(pending.hash, "Wrong route"), null);
  const paired = store.exchange(pending.hash, "Phone");
  assert.deepEqual(paired.roles, ["owner"]);
  assert.ok(store.device(paired.deviceId).allOmpSessions);
  assert.equal(store.exchange(pending.hash, "Duplicate"), null);
  assert.equal(store.offerId, undefined);
  const { listMobileDevices, revokeMobileDevice } = await import("../electron/main/mobile-relay/devices.ts");
  const rows = listMobileDevices(dir);
  assert.deepEqual(rows.map(r => [r.label, r.origin]), [["Phone", url]]);
  assert.equal("tokenHash" in rows[0], false);
  const persisted = readdirSync(join(dir, "mobile-relay")).map(f => readFileSync(join(dir, "mobile-relay", f), "utf8")).join("");
  for (const secret of [pending.token, paired.deviceToken]) assert.equal(persisted.includes(secret), false);
  assert.ok(persisted.includes(hashToken(paired.deviceToken)));
  const since = new Date(time).toISOString();
  assert.ok(revokeMobileDevice(dir, rows[0].enrollment, paired.deviceId, since));
  assert.equal(new MobileDeviceStore(dir, url, id, key).device(paired.deviceId), undefined);
  assert.equal(listMobileDevices(dir)[0].revokedAt, since);
  store.offer();
  store.invalidateOffer();
  assert.equal(store.offerId, undefined);
});

test("disabling pending enrollment prevents a late response from reopening or saving the route", async t => {
  const { createMobileRelayService } = await import("../electron/main/mobile-relay/service.ts");
  const dir = temp(t), pending = Promise.withResolvers();
  let posts = 0, dials = 0, storageChecks = 0;
  const storage = { ...testStorage(), isEncryptionAvailable() { storageChecks++; return true; } };
  const relay = createMobileRelayService({ dataDir: dir, storage, getHost: () => null, invoke: async () => {}, report() {},
    io: { post() { posts++; return pending.promise; }, dial() { dials++; throw Error(); } } });
  t.after(() => relay.close());
  await relay.start({});
  assert.equal(relay.state().remoteMaxPermissionMode, "ask");
  await assert.rejects(relay.enable(url, false));
  await assert.rejects(relay.enable(url + "#fragment", true));
  assert.deepEqual([storageChecks, posts, dials], [0, 0, 0]);
  const first = relay.enable(url, true);
  assert.equal(posts, 1);
  relay.disable();
  pending.resolve(new Response(JSON.stringify({ installationToken: wireId(32), installationId: wireId(), serverId: wireId() }),
    { status: 201, headers: { "cache-control": "no-store" } }));
  await assert.rejects(first);
  assert.equal(dials, 0);
  assert.equal(relay.state().enabled, false);
  assert.ok(!readdirSync(join(dir, "mobile-relay")).some(name => name.startsWith("installation-")));
});

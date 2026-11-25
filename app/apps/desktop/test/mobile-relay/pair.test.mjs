import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { fixture, until, stopped, tool } from "./fixture.mjs";

function parseCode(code) {
  const prefix = "omp-desktop://pair#offer=";
  assert.ok(code.link.startsWith(prefix));
  const fragment = code.link.slice(prefix.length);
  const bytes = Buffer.from(fragment, "base64url");
  assert.ok(bytes.toString("base64url") === fragment);
  const offer = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  assert.deepEqual(Object.keys(offer).sort(), ["desktopPublicKey", "expiresAt", "minimumSecurityMode", "pairingToken", "relayUrl", "serverId", "v"]);
  assert.equal(offer.v, 1);
  assert.equal(offer.minimumSecurityMode, "protected");
  assert.equal(new URL(offer.relayUrl).origin, code.origin);
  assert.ok(/^ppt1\.[A-Za-z0-9_-]{32}$/.test(offer.pairingToken));
  assert.equal(Buffer.from(offer.serverId, "base64url").length, 16);
  const desktopKey = Buffer.from(offer.desktopPublicKey, "base64");
  assert.equal(desktopKey.length, 32);
  assert.ok(desktopKey.toString("base64") === offer.desktopPublicKey);
  assert.equal(createHash("sha256").update(desktopKey).digest("hex"), code.fingerprint);
  assert.equal(offer.expiresAt, code.expiresAt);
  return { relayUrl: offer.relayUrl, serverId: offer.serverId, desktopKey, token: offer.pairingToken };
}
const pair = (phone, deviceLabel) => phone.call("connection/pair", { deviceLabel });
const hasCode = code => error => error.code === code;

test("E2E-MOBILE-pair-and-revoke", { timeout: 100000 }, async () => {
  let time = Date.now();
  const f = await fixture({ firstPair: true, now: () => time });
  try {
    const relay = f.relay();
    async function connect(credential) {
      const p = await f.phone(credential);
      const init = await p.client.connect();
      assert.equal(init.capabilities.mobileRelayProfile, 1);
      return p;
    }
    async function denied(cred) {
      const p = await f.phone(cred);
      await assert.rejects(p.auth);
      await p.closed;
    }
    const old = parseCode(f.code);
    assert.equal(Date.parse(f.code.expiresAt) - time, 300000);
    const expired = parseCode(relay.offer());
    await denied(old);
    const expiring = await connect(expired);
    time += 300000;
    await assert.rejects(pair(expiring, "Phone"), hasCode("PAIRING_FAILED"));
    await denied(expired);
    await expiring.client.close();

    const fresh = parseCode(relay.offer());
    const preInit = Promise.withResolvers();
    const early = await f.phone(fresh, { onRpc: text => preInit.resolve(JSON.parse(text)) });
    await early.auth;
    early.channel.send(JSON.stringify({ jsonrpc: "2.0", method: "connection/pair", id: 1, params: { deviceLabel: "Too early" } }));
    assert.equal((await preInit.promise).error.data.code, "PROTOCOL_MISMATCH");
    assert.equal(relay.state().devices.length, 0);
    early.socket.close();
    await early.closed;

    const a = await connect(fresh), b = await connect(fresh);
    assert.deepEqual(a.client.initialized.principal.roles, []);
    assert.equal(a.client.initialized.capabilities.history, false);
    await assert.rejects(a.call("session/list", {}), hasCode("FORBIDDEN"));
    await assert.rejects(a.call("connection/ping", {}), hasCode("FORBIDDEN"));
    await assert.rejects(pair(a, "a".repeat(81)), hasCode("INVALID_ARGUMENT"));
    const exchanges = await Promise.allSettled([pair(a, "First phone"), pair(b, "First phone")]);
    const ok = exchanges.filter(r => r.status === "fulfilled");
    assert.equal(ok.length, 1);
    assert.equal(exchanges.find(r => r.status === "rejected").reason.code, "PAIRING_FAILED");
    const first = ok[0].value;
    assert.deepEqual(first.roles, ["owner"]);
    assert.ok(/^pdt1\.[\w-]{43}$/.test(first.deviceToken));
    assert.equal(relay.state().devices.length, 1);
    await (exchanges[0].status === "fulfilled" ? a : b).closed;
    await (exchanges[0].status === "fulfilled" ? b : a).client.close();
    await denied(fresh);

    const otherBoot = await connect(parseCode(relay.offer()));
    const second = await pair(otherBoot, "Second phone");
    await otherBoot.closed;
    const firstCred = { token: first.deviceToken };
    const firstA = await connect(firstCred), firstB = await connect(firstCred);
    const other = await connect({ token: second.deviceToken });
    await assert.rejects(pair(firstA, "Third phone"), hasCode("FORBIDDEN"));
    for (const p of [firstA, firstB, other]) await p.call("events/subscribe", { scope: "session", sessionId: f.id });
    await other.call("events/subscribe", { scope: "host" });
    const future = await f.createSession("created after pairing");
    f.broker().agentHost.sessionMetadataChanged(future, "session.created");
    await until(() => other.events.some(e => e.kind === "session.created" && e.sessionId === future), "new OMP session event");
    assert.ok((await firstA.call("session/list", {})).sessions.some(s => s.id === future));
    await firstA.call("session/attach", { sessionId: future, role: "controller" });

    const start = (p, text) => p.call("turn/start", { sessionId: f.id, input: { text }, admission: "queue",
      context: { requestId: randomUUID(), idempotencyKey: randomUUID() } });
    f.provider.script([tool("hold", "ask", { questions: [{ id: "hold", question: "Continue?", options: [{ label: "Yes" }] }] }), stopped, stopped]);
    assert.equal((await start(other, "hold the session")).turn.effectivePermissionMode, "ask");
    await until(() => other.events.some(e => e.kind === "input.requested"), "running turn waits for input");
    relay.setCeiling("accept-edits");
    const queued = (await start(firstB, "first queued turn")).turn;
    assert.equal(queued.status, "queued");
    assert.equal(queued.effectivePermissionMode, "accept-edits");
    relay.setCeiling("auto");
    const kept = (await start(other, "second queued turn")).turn;
    assert.equal(kept.effectivePermissionMode, "auto");
    const row = relay.state().devices.find(d => d.deviceId === first.deviceId);
    assert.ok(row.lastSeenAt && row.createdAt && !row.revokedAt && row.origin === fresh.relayUrl);
    await relay.revoke(row.enrollment, row.deviceId);
    await Promise.all([firstA.closed, firstB.closed]);
    assert.equal(f.broker().agentHost.getTurn(queued.id).status, "canceled");
    assert.deepEqual((await f.host.call("session.queueList", {})).entries.map(r => r.id), [kept.id]);
    assert.ok(relay.state().devices.find(d => d.deviceId === first.deviceId).revokedAt);
    await denied(firstCred);
    assert.ok((await other.call("connection/ping", {})).ok);
    const last = parseCode(relay.offer());
    relay.disable();
    await other.closed;
    assert.equal(relay.state().offerId, undefined);
    assert.equal(relay.state().enabled, false);
    await relay.enable(fresh.relayUrl, true);
    await denied(last);
    await denied(firstCred);
    assert.ok((await (await connect({ token: second.deviceToken })).call("connection/ping", {})).ok);
    // Simulate a quit between the durable revocation and the broker cleanup.
    const interrupted = parseCode(relay.offer());
    const third = await pair(await connect(interrupted), "Interrupted revocation");
    const thirdPhone = await connect({ token: third.deviceToken });
    const held = (await start(thirdPhone, "remove after restart")).turn;
    assert.equal(held.status, "queued");
    await f.store.revokeDevice(third.deviceId, new Date().toISOString());
    await f.bind();
    assert.equal(f.broker().agentHost.getTurn(held.id).status, "canceled");
    assert.deepEqual((await f.host.call("session.queueList", {})).entries.map(r => r.id), [kept.id]);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

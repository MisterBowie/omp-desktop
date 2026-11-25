import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { IPC } from "@pi-desktop/shared";
import { generateNoiseKeyPair } from "@pi-desktop/mobile-relay";
import { createNoiseInitiator } from "../../../../packages/mobile-relay/dist/noise/index.js";
import { fixture, until, tool, stopped } from "./fixture.mjs";

const ctx = () => ({ requestId: randomUUID(), idempotencyKey: randomUUID() });
const start = (p, f, text, key = ctx(), admission = "queue") => p.call("turn/start", { sessionId: f.id, input: { text }, admission, context: key });
const write = name => tool(randomUUID(), "write", { path: name, content: "from local fixture" });
const question = () => tool(randomUUID(), "ask", { questions: [{ id: "sample", question: "Which sample?", options: [{ label: "A" }, { label: "B" }] }] });
const listen = (p, id) => p.call("events/subscribe", { scope: "session", sessionId: id });
const next = (p, kind, from = 0) => until(() => p.events.slice(from).find(e => e.kind === kind), kind);
const respond = (p, a, decision) => p.call("approval/respond", { approvalId: a.id, decision, context: { ...ctx(), expectedRevision: a.revision } });
const local = (f, id, decision) => f.invoke(IPC.invoke.toolResolvePermission, [{ requestId: id, decision }]);
const hasCode = code => error => error.code === code;
async function connect(f, grant) {
  const phone = await f.phone(grant ?? await f.issue(["owner"]));
  const init = await phone.client.connect();
  assert.equal(init.capabilities.mobileRelayProfile, 1);
  assert.equal(init.policy.applyCeilingToPairedDevices, true);
  assert.equal(init.policy.approvalLifetimeMs, 120000);
  return phone;
}
function scenario(name, fn) {
  test("E2E-MOBILE-" + name, { timeout: 180000 }, async () => {
    const f = await fixture();
    try { await fn(f); assert.deepEqual(f.errors, []); }
    finally { await f.close(); }
  });
}

scenario("protected-records", async f => {
  const device = await f.issue(["owner"]);
  for (const binary of [true, false]) {
    const p = await f.phone(device, { binary });
    await p.client.connect();
    for (const bytes of [65513, 65514]) {
      const rpc = { jsonrpc: "2.0", id: 90, method: "connection/ping", params: { pad: "" } };
      rpc.params.pad = "a".repeat(bytes - Buffer.byteLength(JSON.stringify(rpc)));
      const before = p.received();
      p.channel.send(JSON.stringify(rpc));
      await until(() => p.received() !== before, "boundary reply");
      assert.ok((await p.call("connection/ping", {})).ok);
    }
    await p.client.close();
  }
  const original = await connect(f, device);
  const recorded = original.sent();
  await original.client.close();
  for (const fault of ["replay", "tag", "gap", "reflected", "truncated", "oversize", "old-channel", "downgrade"]) {
    let held, intercept = false;
    const p = await f.phone(device, { intercept(frame) { if (intercept) { held = frame; return; } return frame; } });
    await p.client.connect();
    await p.call("connection/ping", {});
    let bad = p.sent();
    if (fault === "tag") { bad = bad.slice(); bad[7] ^= 128; }
    if (fault === "truncated") bad = bad.slice(0, -2);
    if (fault === "reflected") bad = p.received();
    if (fault === "gap") {
      intercept = true; p.channel.send("{}"); p.channel.send("{}"); bad = held;
    }
    if (fault === "oversize") bad = new Uint8Array(1398649);
    if (fault === "old-channel") bad = recorded;
    if (fault === "downgrade") bad = '{"type":"e2ee_hello","key":"legacy"}';
    p.socket.send(bad);
    await p.closed;
  }
  const wrong = await f.phone(device, { desktopKey: generateNoiseKeyPair().publicKey });
  await wrong.closed;
  assert.equal(wrong.credentialsSent(), 0);
  const otherProtocol = createNoiseInitiator({ remoteStatic: f.route.desktopKey, prologue: Buffer.from("different application") });
  const hello = otherProtocol.writeMessage(Uint8Array.of(1, 1));
  const wrongPrologue = await f.phone(device, { intercept: () => JSON.stringify({
    type: "e2ee_hello", key: Buffer.from(hello.subarray(0, 32)).toString("base64"),
    protected: { v: 1, message: Buffer.from(hello).toString("base64") },
  }) });
  await wrongPrologue.closed;
  assert.equal(wrongPrologue.credentialsSent(), 0);
  const mismatched = await f.phone(device, { preface: { connectionId: "wrong" } });
  await mismatched.closed;
  await assert.rejects(mismatched.auth);
  const previous = f.vault.installation(f.route.relayUrl);
  await f.relay().rotate();
  const current = f.vault.installation(f.route.relayUrl);
  assert.ok(previous.installationToken !== current.installationToken);
  assert.equal(previous.serverId, current.serverId);
  const url = new URL(f.route.relayUrl.replace("wss:", "https:"));
  url.pathname = "/v1/installations/" + current.installationId + "/rotate";
  assert.equal((await fetch(url, { method: "POST", headers: { Authorization: "Bearer " + previous.installationToken } })).status, 401);
  assert.equal(f.provider.requests.length, 0);
});

scenario("operation-allowlist", async f => {
  const other = await f.createSession("private");
  for (const role of ["viewer", "controller", "approver", "owner"]) {
    const p = await connect(f, await f.issue([role]));
    assert.deepEqual((await p.call("session/list", {})).sessions.map(s => s.id), [f.id]);
    await assert.rejects(p.call("session/get", { sessionId: other }), hasCode("FORBIDDEN"));
    await assert.rejects(listen(p, other), hasCode("FORBIDDEN"));
    if (role === "approver" || role === "viewer") await assert.rejects(start(p, f, "ungranted"), hasCode("FORBIDDEN"));
    for (const method of ["project/register", "workspace/read", "workspace/diff", "terminal/open", "attachment/create",
      "providers/list", "settings/set", "tool/execute", "tools/advertise", "turn/prioritize", "host.proxy", "session/revoke"]) {
      await assert.rejects(p.call(method, { sessionId: f.id }), hasCode("METHOD_NOT_FOUND"));
    }
    if (role === "owner" || role === "controller") {
      await assert.rejects(p.call("turn/start", { sessionId: f.id, input: { text: "ignored", attachments: [] }, context: ctx() }), hasCode("CAPABILITY_UNAVAILABLE"));
      await assert.rejects(p.call("session/configure", { sessionId: f.id, permissionMode: "auto" }), hasCode("FORBIDDEN"));
    }
    await p.client.close();
  }
  assert.equal(f.provider.requests.length, 0);
});

scenario("owner-settles-approvals", async f => {
  const owner = await connect(f), other = await connect(f, await f.issue(["approver"]));
  await listen(owner, f.id); await listen(other, f.id);
  for (const [index, via, decision] of [[0, "desktop", "allow-once"], [1, "phone", "deny"], [2, "race", "allow-once"],
    [3, "desktop", "deny"], [4, "phone", "allow-once"]]) {
    const filename = "approval-" + index, mark = owner.events.length, count = f.terminal.length;
    f.provider.script([write(filename), question(), stopped]);
    await start(owner, f, "test decision " + index);
    const a = (await next(owner, "approval.requested", mark)).payload;
    assert.ok(Date.parse(a.expiresAt) - Date.now() <= 120000);
    assert.ok(!existsSync(join(f.project, filename)));
    const scope = await connect(f, await f.issue(["approver"], []));
    await assert.rejects(respond(scope, a, "deny"), hasCode("FORBIDDEN"));
    await scope.client.close();
    if (via === "desktop") await local(f, a.id, decision);
    if (via === "phone") await respond(other, a, decision);
    if (via === "race") await Promise.allSettled([respond(other, a, decision), local(f, a.id, "deny")]);
    const outcome = (await next(owner, "approval.resolved", mark)).payload;
    assert.equal(outcome.status, "resolved");
    if (via !== "race") assert.equal(outcome.decision, decision);
    const duplicate = await respond(other, a, "deny");
    assert.equal(duplicate.alreadyResolved, true); assert.equal(duplicate.decision, outcome.decision);
    const desktopRepeat = await local(f, a.id, "deny");
    assert.equal(desktopRepeat.alreadyResolved, true); assert.equal(desktopRepeat.decision, outcome.decision);
    const ask = (await next(owner, "input.requested", mark)).payload;
    assert.equal(f.terminal.length, count, "the first card settled while the second still blocks");
    assert.equal(existsSync(join(f.project, filename)), outcome.decision === "allow-once");
    assert.equal(owner.events.filter(e => e.kind === "approval.resolved" && e.payload.approvalId === a.id).length, 1);
    assert.equal(f.desktop.filter(e => e.event.type === "tool_permission_settled" && e.event.requestId === a.id).length, 1);
    const reply = { inputId: ask.id, answers: [index === 1 ? null : ["typed sample"]], context: { ...ctx(), expectedRevision: ask.revision } };
    assert.ok(Number.isInteger(ask.revision));
    await assert.rejects(owner.call("input/respond", { ...reply, context: { ...ctx(), expectedRevision: ask.revision + 1 } }), hasCode("APPROVAL_STALE"));
    const answerLocally = () => f.invoke(IPC.invoke.askToolResolve, [{ sessionId: f.id, requestId: ask.id, answers: reply.answers }]);
    if (index === 3) await answerLocally();
    else await owner.call("input/respond", reply);
    assert.equal((await owner.call("input/respond", reply)).alreadyResolved, true);
    assert.equal((await answerLocally()).alreadyResolved, true);
    await until(() => f.terminal.length > count, "question completion");
    assert.equal(owner.events.filter(e => e.kind === "input.resolved" && e.payload.inputId === ask.id).length, 1);
    if (index !== 1) assert.ok(JSON.stringify(f.provider.requests.at(-1).body).includes("typed sample"));
  }
});

scenario("owner-settles-approvals / native and deadline", async f => {
  f.settings.native = true;
  f.configure("auto");
  const device = await f.issue(["owner"]);
  let p = await connect(f, device);
  const observer = await connect(f, await f.issue(["viewer"]));
  await listen(observer, f.id);
  for (const [i, decision] of ["allow-once", "deny", "allow-once", "deny", "expire"].entries()) {
    const filename = "native-" + i, mark = observer.events.length;
    f.provider.script([write(filename), stopped]);
    await start(p, f, "native approval " + i);
    const a = (await next(observer, "approval.requested", mark)).payload;
    const frame = f.raw.find(e => e.type === "extension_ui_request" && e.id === a.id);
    assert.deepEqual(frame.options, ["Approve", "Deny"]);
    assert.ok(!existsSync(join(f.project, filename)));
    if (decision === "expire") {
      const deadline = Date.parse(a.expiresAt);
      const raised = f.desktop.find(e => e.event.request?.requestId === a.id);
      assert.equal(deadline - raised.ts, 120000);
      await p.client.close();
      await observer.call("session/attach", { sessionId: f.id });
      const result = await until(() => observer.events.slice(mark).find(e => e.kind === "approval.resolved"), "native deadline", 125000);
      assert.equal(result.payload.status, "expired");
      p = await connect(f, device);
      assert.equal((await respond(p, a, "allow-once")).status, "expired");
    } else if (i < 2) await respond(p, a, decision);
    else await local(f, a.id, decision);
    await until(() => f.terminal.length === i + 1, "native turn finished");
    const result = (await next(observer, "approval.resolved", mark)).payload;
    if (decision !== "expire") assert.equal(result.decision, decision);
    assert.equal(existsSync(join(f.project, filename)), decision === "allow-once");
    assert.equal(observer.events.slice(mark).filter(e => e.kind === "approval.resolved").length, 1);
  }
});

scenario("owner-settles-approvals / earlier gate deadline and cold input", async f => {
  f.settings.timeout = 2500;
  const device = await f.issue(["owner"]);
  let p = await connect(f, device);
  await listen(p, f.id);
  f.provider.script([write("short-wait"), question(), stopped]);
  await start(p, f, "short deadline followed by a question");
  const a = (await next(p, "approval.requested")).payload;
  const raised = f.desktop.find(e => e.event.request?.requestId === a.id);
  assert.equal(Date.parse(a.expiresAt) - raised.ts, 2500);
  assert.equal((await next(p, "approval.resolved")).payload.status, "expired");
  assert.ok(!existsSync(join(f.project, "short-wait")));
  const ask = (await next(p, "input.requested")).payload;
  await p.client.close(); await f.bind();
  p = await connect(f, device);
  const { snapshot } = await p.call("session/attach", { sessionId: f.id });
  assert.deepEqual(snapshot.pendingInputs.map(i => [i.id, i.turnId]), [[ask.id, ask.turnId]]);
  assert.equal(snapshot.pendingInputs[0].expiresAt, ask.expiresAt);
  const reply = { inputId: ask.id, answers: [null], context: ctx() };
  assert.equal((await p.call("input/respond", reply)).status, "resolved");
  await until(() => f.terminal.length === 1, "cold ask delivered");
});

scenario("gate-ceiling", async f => {
  const device = await f.issue(["owner"]);
  let p = await connect(f, device);
  await listen(p, f.id);
  // Seed an actual desktop session grant under the local ask policy.
  await f.host.call("session.configure", { id: f.id, mode: "agent", permissionMode: "ask" });
  f.provider.script([write("local-grant"), stopped]);
  await f.invoke(IPC.invoke.agentPrompt, [{ sessionId: f.id, content: "local grant" }]);
  const seed = await next(p, "approval.requested");
  await local(f, seed.payload.id, "allow-session");
  await until(() => existsSync(join(f.project, "local-grant")) && f.terminal.length === 1, "local grant");
  await f.host.call("session.configure", { id: f.id, mode: "agent", permissionMode: "auto" });
  const before = p.events.length;
  f.provider.script([{ httpStatus: 503, errorMessage: "temporary fixture retry" }, write("direct"), stopped, write("restored"), stopped]);
  const key = ctx();
  const first = await start(p, f, "remote write", key);
  assert.equal(first.turn.effectivePermissionMode, "ask");
  const direct = (await next(p, "approval.requested", before)).payload;
  assert.ok(!existsSync(join(f.project, "direct")));
  assert.ok(f.provider.requests.filter(r => JSON.stringify(r.body).includes("remote write")).length >= 2, "the model request was retried");
  assert.equal((await start(p, f, "remote write", key)).turn.id, first.turn.id);
  f.configure("auto");
  const queuedKey = ctx();
  const queued = await start(p, f, "after restore", queuedKey);
  assert.equal(queued.turn.status, "queued"); assert.equal(queued.turn.effectivePermissionMode, "auto");
  const durable = (await f.host.call("session.queueList", {})).entries;
  assert.ok(durable[0].principal.includes(f.store.enrollment) && durable[0].principal.includes(device.deviceId));
  assert.equal(durable[0].permissionMode, "auto");
  const revoked = await f.issue(["controller"]);
  const secondPhone = await connect(f, revoked);
  const withdrawn = await start(secondPhone, f, "withdrawn fixture");
  assert.equal(withdrawn.turn.status, "queued");
  f.configure("ask");
  await p.client.close();
  await f.bind();
  // Withdraw out of band after recovery to exercise the independent dispatch-time check.
  await f.store.revokeDevice(revoked.deviceId, new Date().toISOString());
  const observer = await connect(f, await f.issue(["viewer"]));
  const snapshot = (await observer.call("session/attach", { sessionId: f.id })).snapshot;
  assert.deepEqual(snapshot.pendingApprovals.map(a => [a.id, a.turnId, a.expiresAt]), [[direct.id, direct.turnId, direct.expiresAt]]);
  await local(f, direct.id, "deny");
  await until(() => f.terminal.length === 2, "direct denied");
  p = await connect(f, device);
  await listen(p, f.id);
  assert.equal((await start(p, f, "after restore", queuedKey)).turn.id, queued.turn.id);
  await p.call("session/attach", { sessionId: f.id, role: "controller" });
  const restored = (await next(p, "approval.requested")).payload;
  assert.ok(!existsSync(join(f.project, "restored")));
  assert.equal((await p.call("turn/get", { turnId: queued.turn.id })).turn.effectivePermissionMode, "ask");
  await respond(p, restored, "deny");
  await until(() => f.terminal.length === 3, "restored denied");
  await until(() => f.broker().agentHost.getTurn(withdrawn.turn.id).status === "failed", "withdrawn grant refused at promotion");
  assert.ok(!f.provider.requests.some(r => JSON.stringify(r.body).includes("withdrawn fixture")));
  assert.ok(!existsSync(join(f.project, "direct")) && !existsSync(join(f.project, "restored")));
  assert.equal((await f.host.call("session.get", { id: f.id })).session.permissionMode, "auto");
  f.provider.script([write("local-auto"), stopped]);
  await f.invoke(IPC.invoke.agentPrompt, [{ sessionId: f.id, content: "local auto" }]);
  await until(() => f.terminal.length === 4 && existsSync(join(f.project, "local-auto")), "local auto still applies");
});

scenario("turn-control", async f => {
  const p = await connect(f); await listen(p, f.id);
  const marker = join(f.project, "child.pid");
  f.provider.script([tool(randomUUID(), "bash", { command: "/bin/sh -c 'echo $$ > child.pid; exec /bin/sleep 60'" }), stopped, stopped]);
  const first = await start(p, f, "interrupt the local sleep");
  const a = (await next(p, "approval.requested")).payload;
  await respond(p, a, "allow-once");
  const pid = await until(() => {
    if (existsSync(marker)) return Number(readFileSync(marker, "utf8").trim());
    const end = f.desktop.find(e => e.event.type === "tool_end" && e.event.toolName === "bash");
    if (end) throw Error("fixture bash ended before reporting its pid: " + JSON.stringify(end.event.result?.content).slice(0, 300));
    return false;
  }, "owned child pid");
  const second = await start(p, f, "queued successor");
  assert.equal(second.turn.status, "queued");
  await p.call("turn/interrupt", { turnId: first.turn.id, context: ctx() });
  await until(() => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === "ESRCH"; } }, "child reaped");
  await until(() => f.terminal.length >= 2, "queue advanced");
  const prior = await p.call("turn/stop", { turnId: first.turn.id, context: ctx() });
  assert.equal(prior.turn.status, "interrupted");
  f.provider.script([question(), stopped]);
  const idx = p.events.length;
  const third = await start(p, f, "stop while waiting");
  await next(p, "input.requested", idx);
  await p.call("turn/stop", { turnId: third.turn.id, context: ctx() });
  await until(() => f.terminal.length === 3, "stop confirmed");
  await delay(100);
  assert.equal(f.bridge.status(f.id).isRunning, false);
  assert.equal(f.bridge.projectDirectory(f.id), f.project);
});

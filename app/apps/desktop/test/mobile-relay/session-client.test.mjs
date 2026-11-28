import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { IPC } from "@pi-desktop/shared";
import { connectMobile, parseMobileOffer } from "@pi-desktop/racp/mobile-client";
import { fixture, until, stopped } from "./fixture.mjs";
import { askTurn, writeTurn, planTurn, planText, seedSession, sessionLimits, settled } from "./session-seed.mjs";

const {RemoteSessions} = await import("../../../mobile/src/remote-sessions.ts");

test("E2E-MOBILE-session-on-device / production phone state through the local relay", {timeout: 240000}, async t => {
  const f = await fixture({firstPair: true, limits: sessionLimits});
  t.after(f.close);
  await seedSession(f);
  const pin = parseMobileOffer(f.relay().offer().link), owner = new AbortController();
  const bootstrap = await connectMobile(pin, pin.pairingToken, {signal: owner.signal, onDisconnect() {}});
  const grant = await bootstrap.request("connection/pair", {deviceLabel: "MR4b fixture"});
  await bootstrap.close();
  const calls = [];
  const dial = async (route, token, options) => {
    const client = await connectMobile(route, token, options);
    return {request(method, params) { calls.push(method); return client.request(method, params); }};
  };
  const session = new RemoteSessions({...pin, deviceToken: grant.deviceToken}, owner.signal, dial, () => owner.abort());
  t.after(() => owner.abort());
  try {
    await session.connect();
    assert.ok(session.rows.some(row => row.id === f.id && row.workspaceLabel));
    await session.select(f.id);
    const view = session.selected;
    t.diagnostic("Attached ready=" + Boolean(view?.ready) + " rows=" + (view?.rows.length ?? 0) +
      " bytes=" + (view ? JSON.stringify(view.rows).length : 0) + " provider requests=" + f.provider.requests.length);
    assert.ok(view?.ready && view.older, "attach has an earlier native page");
    const at = view.rows.length;
    await view.history();
    assert.ok(view.rows.length > at, "exclusive history page appended");
    assert.equal(new Set(view.rows.map(r => r.id)).size, view.rows.length);
    await view.detail(view.rows.find(row => row.status === "completed"));
    await view.listChildren();
    const child = view.children[0];
    await view.readChild(child.id);
    const before = view.child.items.length;
    await view.readChild(child.id, true);
    assert.ok(view.child.items.length > before && view.child.items.some(r => r.parentToolCallId === child.parentToolCallId));
    await view.loadModels();
    const models = view.models;
    assert.ok(await view.configure(models, {providerId: "m1fake", modelId: "local-second", mode: "agent", thinkingLevel: "off"}));
    assert.equal(view.models.current.modelId, "local-second");

    f.provider.script([askTurn(), writeTurn(), stopped, stopped]);
    const past = f.terminal.length;
    assert.ok(await view.send("Begin the review"));
    const ask = await until(() => view.inputs[0], "phone question");
    assert.ok(await view.send("Additional guidance", view.turnId));
    assert.ok(await view.send("Queued follow-up"));
    assert.ok(await until(() => session.rows.find(r => r.id === f.id)?.queuedTurnIds.length, "host queue count"));
    assert.ok(await view.answer(ask, [["A"]]));
    const gate = await until(() => view.approvals[0], "phone tool card");
    assert.ok(!existsSync(join(f.project, "sample-output")));
    assert.ok(await view.tool(gate, "deny"));
    await settled(f, past + 1);
    assert.ok(!existsSync(join(f.project, "sample-output")));
    assert.ok(!view.approvals.length && !view.inputs.length);

    await view.loadModels();
    assert.ok(await view.configure(view.models, {mode: "plan"}));
    f.provider.script([planTurn(), stopped]);
    const beforePlan = f.terminal.length;
    assert.ok(await view.send("Propose the change"));
    const plan = await until(() => view.plans[0], "phone plan");
    await settled(f, beforePlan);
    assert.ok(await view.review(plan));
    const reviewed = view.reviewed.get(plan.id);
    assert.ok(reviewed.markdown === planText);
    assert.deepEqual(reviewed.allowedPermissionModes, ["ask"]);
    assert.ok(await view.decide(reviewed, "reject"));
    assert.equal((await f.host.call("plans.pending", {sessionId:f.id})).plans.length, 0);
    await view.loadModels();
    assert.ok(await view.configure(view.models, {mode: "agent"}));

    let release;
    const waitFor = new Promise(done => { release = done; });
    f.provider.script([{text: "Streaming interval", waitFor, finish: "stop"}]);
    const startCount = calls.filter(m => m === "turn/start").length;
    const prior = f.terminal.length;
    try {
      assert.ok(await view.send("Stream and reconnect"));
      await until(() => view.rows.some(r => r.status === "streaming" && r.content?.content === "Streaming interval"), "applied live text");
      f.network(false);
      await until(() => !session.online && !view.ready && view.gap, "visible offline gap");
      release();
      await settled(f, prior);
      f.network(true);
      await until(() => session.online && session.fresh && view.ready, "fresh protected replay", 60000);
      assert.ok(view.rows.some(r => r.status === "completed" && r.content?.content === "Streaming interval"));
      assert.equal(calls.filter(m => m === "turn/start").length, startCount + 1);
    } finally { release(); f.network(true); }
    const last = f.terminal.length;
    f.provider.script([askTurn(), stopped]);
    assert.ok(await view.send("Interrupt this turn"));
    await until(() => view.inputs.length && view.turnId, "interrupt target");
    const target = view.turnId;
    assert.ok(await view.stop(target));
    await settled(f, last);
    await until(() => !view.turnId && !view.inputs.length, "confirmed interruption");
    const native = await f.invoke(IPC.invoke.sessionGet, [{id:f.id}]);
    assert.ok(native.session.messages.length);
    session.select();
    for (const method of ["session/list","session/attach","session/history","subagent/list","subagent/read","turn/start",
      "turn/steer","turn/interrupt","approval/respond","input/respond","plan/pending","session/models","session/configure",
      "events/subscribe","events/ack","events/unsubscribe"]) assert.ok(calls.includes(method), method);
  } finally { owner.abort(); }
});

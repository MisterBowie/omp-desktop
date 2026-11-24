import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { IPC } from "@pi-desktop/shared";
import { fixture, until, tool, stopped } from "./fixture.mjs";

const context = expectedRevision => ({ requestId: randomUUID(), idempotencyKey: randomUUID(), ...(expectedRevision === undefined ? {} : {expectedRevision}) });
const code = wanted => e => e.code === wanted;
const start = (p, id, text) => p.call("turn/start", { sessionId: id, input: {text}, context: context() });
const ask = () => tool(randomUUID(), "ask", {questions: [{id: "q", question: "continue?", options: [{label:"yes"},{label:"no"}]}]});
const watch = (p, id, after) => p.call("events/subscribe", {scope: "session", sessionId: id, after});
const next = (p, kind, pred = () => true) => until(() => p.events.find(e => e.kind === kind && pred(e)), kind);
const gate = (p, card, decision) => p.call("approval/respond", {approvalId: card.id, decision, context: context(card.revision)});
const connect = async (f, device, maxReceiveBytes) => {
  const p = await f.phone(device, {maxReceiveBytes});
  await p.client.connect();
  return p;
};
const done = (f, count) => until(() => f.terminal.length > count && !f.bridge.isBusy(f.id), "OMP settled");
const decide = (p, card, decision, mode, version = card.version) => p.call("approval/respond", {kind:"plan", approvalId:card.id, decision,
  ...(mode ? {permissionMode: mode} : {}), context:context(version)});
const pending = (p, id, bodyCursor) => p.call("plan/pending", {sessionId:id, bodyCursor});
const planRow = async (f, id) => (await f.host.call("plans.pending", {sessionId:id})).plans[0];
function execution(f, id) {
  const db = new DatabaseSync(join(f.dataDir, "pi.sqlite"), {readOnly: true});
  try {
    return db.prepare("SELECT status, execution_id, execution_state, target_permission_mode FROM plan_approvals WHERE request_id=?").get(id);
  } finally { db.close(); }
}
const localDecision = (f, p, action, mode) => f.invoke(IPC.invoke.plansResolve, [{proposalId:p.id, sessionId:p.sessionId, turnId:p.turnId, toolCallId:p.toolCallId,
  version:p.version, action, ...(mode ? {targetPermissionMode:mode} : {})}]);

test("E2E-MOBILE-versioned-plan-decision", {timeout:180000}, async t => {
  const f = await fixture(); t.after(f.close);
  const submitter = await f.issue(["controller"]), reviewer = await f.issue(["approver"]);
  const submitPhone = await connect(f, submitter);
  let p = await connect(f, reviewer, 8192);
  await watch(p, f.id);
  const markdown = "# Reviewed\n" + ('编辑🧪\\"\n'.repeat(2400));
  async function submit(text, body) {
    await f.host.call("session.configure", {id:f.id, mode:"plan", permissionMode:"auto"});
    f.provider.script([tool(randomUUID(), "SubmitPlan", {title:"Reviewed plan", markdown:body, question:"Execute?"})]);
    const count = f.terminal.length;
    await start(submitPhone, f.id, text);
    await done(f, count);
    const row = await planRow(f, f.id); assert.ok(row, "host-core accepted SubmitPlan");
    return row;
  }
  const first = await submit("submit version one", markdown);
  await next(p, "approval.requested", e => e.payload.approvalId === first.id);
  await p.client.close();
  await f.bind();
  p = await connect(f, reviewer, 8192);
  const snap = (await p.call("session/attach", {sessionId:f.id})).snapshot;
  assert.equal(snap.pendingPlans[0].expiresAt, first.expiresAt);
  assert.deepEqual(snap.pendingPlans[0].allowedPermissionModes, ["ask"]);
  await watch(p, f.id, snap.cursor);
  let page = (await pending(p, f.id)).plans[0], body = "", count = 0, oldCursor = page.nextBodyCursor;
  do {
    assert.equal(page.version, first.version);
    assert.equal(page.bodyOffset, Buffer.byteLength(body));
    body += page.markdown; count++;
    if (!page.nextBodyCursor) break;
    page = (await pending(p, f.id, page.nextBodyCursor)).plans[0];
  } while (true);
  assert.ok(count > 1); assert.equal(body, markdown);
  assert.equal(page.sha256, createHash("sha256").update(markdown).digest("hex"));
  await assert.rejects(decide(p, first, "approve", "ask", first.version + 1), code("APPROVAL_STALE"));
  await assert.rejects(decide(p, first, "approve", "auto"), code("FORBIDDEN"));
  await assert.rejects(localDecision(f, first, "approve", "auto"), e => e.code === "FORBIDDEN");
  assert.equal((await planRow(f, f.id)).version, first.version);
  f.provider.script([tool("plan-write", "write", {path:"plan-effect", content:"from plan"}), stopped]);
  const accepted = await decide(p, first, "approve", "ask");
  assert.equal(accepted.decision, "approve");
  const a = (await next(p, "approval.requested", e => e.payload.kind === "tool")).payload;
  assert.equal(existsSync(join(f.project, "plan-effect")), false);
  assert.equal((await decide(p, first, "reject")).alreadyResolved, true);
  assert.equal((await gate(p, a, "deny")).decision, "deny");
  await done(f, 1);
  assert.equal(existsSync(join(f.project, "plan-effect")), false);
  const executed = await until(() => {
    const row = execution(f, first.id);
    return row?.execution_state === "completed" && row;
  }, "unique approved execution finished");
  assert.equal(executed.status, "approved");
  assert.equal(executed.target_permission_mode, "ask");
  assert.ok(executed.execution_id);
  assert.equal((await decide(p, first, "approve", "ask")).alreadyResolved, true);
  assert.equal(execution(f, first.id).execution_id, executed.execution_id);
  const restored = f.relay().plans.execution(f.id, first.id, "auto");
  assert.deepEqual(restored.planBounds.map(b => [b.origin.deviceId, b.role, b.mode]),
    [[submitter.deviceId, "controller", "ask"], [reviewer.deviceId, "approver", "ask"]]);
  assert.equal(await restored.recheckCeiling(), "ask");
  await assert.rejects(pending(p, f.id, oldCursor), code("CURSOR_EXPIRED"));

  const again = await connect(f, submitter);
  const submitNext = async () => {
    await f.host.call("session.configure", {id:f.id, mode:"plan", permissionMode:"auto"});
    f.provider.script([tool(randomUUID(), "SubmitPlan", {title:"Next plan", question:"Run?", markdown:"# Next"})]);
    const at = f.terminal.length; await start(again, f.id, "fresh proposal"); await done(f, at);
    return planRow(f, f.id);
  };
  const race = await submitNext();
  f.provider.script([stopped]);
  const raceCount = f.terminal.length;
  const [desk, mobile] = await Promise.all([localDecision(f, race, "reject"), decide(p, race, "approve", "ask")]);
  assert.equal(desk.proposal.action, mobile.decision);
  const settled = await next(p, "approval.resolved", e => e.payload.approvalId === race.id);
  assert.equal(settled.payload.decision, mobile.decision);
  if (mobile.decision === "approve") await done(f, raceCount);
  else assert.equal(execution(f, race.id).execution_id, null);
  assert.equal(p.events.filter(e => e.kind === "approval.resolved" && e.payload.approvalId === race.id).length, 1);
  const exp = await submitNext();
  // Advance only this isolated fixture row's deadline. The production host transaction observes and settles it.
  const db = new DatabaseSync(join(f.dataDir, "pi.sqlite"));
  try { db.prepare("UPDATE plan_approvals SET expires_at=? WHERE request_id=?").run(Date.now()+500, exp.id); } finally { db.close(); }
  await pending(p, f.id);
  await next(p, "approval.resolved", e => e.payload.approvalId === exp.id && e.payload.status === "expired");
  const at = f.provider.requests.length;
  await assert.rejects(decide(p, exp, "approve", "ask"), code("APPROVAL_EXPIRED"));
  assert.equal((await pending(p, f.id)).plans.length, 0);
  assert.equal(f.provider.requests.length, at);
  assert.equal(execution(f, exp.id).execution_id, null);
  assert.deepEqual(f.expiryEvents.filter(e => e.proposalId === exp.id).map(e => e.proposal.status), ["expired"]);
});

test("E2E-MOBILE-turn-control and gate-ceiling through steer and configuration", {timeout:120000}, async t => {
  const f = await fixture(); t.after(f.close);
  const p = await connect(f, await f.issue(["owner"])); await watch(p, f.id);
  const models = (q = p) => q.call("session/models", {sessionId:f.id});
  const configure = (q, revision, changes) => q.call("session/configure", {sessionId:f.id, ...changes, context:context(revision)});
  const viewer = await connect(f, await f.issue(["viewer"]));
  const first = await models(viewer);
  assert.equal(first.current.modelId, "local-model"); assert.equal(first.options.length, 2);
  assert.doesNotMatch(JSON.stringify(first), /baseUrl|apiKey|secretRef|fixture-hidden|127\.0\.0\.1/);
  await assert.rejects(configure(viewer, first.revision, {mode:"plan"}), code("FORBIDDEN"));
  await assert.rejects(configure(p, first.revision, {modelId:"missing"}), code("CAPABILITY_UNAVAILABLE"));
  const changed = await configure(p, first.revision, {providerId:"m1fake", modelId:"local-second", thinkingLevel:"off", mode:"plan"});
  assert.equal(changed.models.current.modelId, "local-second");
  await assert.rejects(configure(p, first.revision, {mode:"agent"}), code("CONFLICT"));
  const previous = await viewer.call("session/list", {});
  await viewer.call("events/subscribe", {scope:"host", after:previous.cursor});
  await f.invoke(IPC.invoke.sessionConfigure, [f.id, {mode:"agent"}]);
  await until(() => viewer.events.some(e => e.scope === "host" && e.kind === "session.changed" &&
    e.sessionId === f.id && e.sequence === previous.cursor.sequence + 1), "local configuration reached the phone");
  assert.equal((await models(viewer)).current.mode, "agent");
  f.provider.script([ask(), tool("steered-write", "write", {path:"steer-effect", content:"sample"}), stopped]);
  const run = (await start(p, f.id, "start and wait")).turn;
  const card = (await next(p, "input.requested")).payload;
  const send = {sessionId:f.id, expectedTurnId:run.id, text:"MR3B-STEER-ONCE", context:context()};
  const [a,b] = await Promise.all([p.call("turn/steer", send), p.call("turn/steer", send)]);
  assert.deepEqual(a,b); assert.equal(a.turnId, run.id);
  await assert.rejects(p.call("turn/steer", {...send, text:"other"}), code("IDEMPOTENCY_CONFLICT"));
  await assert.rejects(configure(p, (await models()).revision, {mode:"plan"}), code("FORBIDDEN"));
  await p.call("input/respond", {inputId:card.id, answers:[["yes"]], context:context(card.revision)});
  const approval = (await next(p,"approval.requested", e=>e.payload.kind === "tool")).payload;
  assert.equal(existsSync(join(f.project,"steer-effect")),false);
  await gate(p,approval,"deny"); await done(f,0);
  const steered = f.provider.requests.filter(r => r.body.model === "local-second" && JSON.stringify(r.body.messages).includes(send.text));
  assert.ok(steered.length);
  for (const request of steered) assert.equal(JSON.stringify(request.body.messages).split(send.text).length - 1, 1);
  await assert.rejects(p.call("turn/steer",{...send,context:context()}),code("CONFLICT"));
  f.provider.script([ask(),stopped]); const at = p.events.length;
  const local = await f.invoke(IPC.invoke.agentPrompt,[{sessionId:f.id,content:"local unrestricted"}]);
  await until(()=>p.events.slice(at).some(e=>e.kind==="input.requested"),"local waiter");
  await assert.rejects(p.call("turn/steer",{...send,expectedTurnId:local.turnId,text:"MUST-STAY-UNDELIVERED",context:context()}),code("FORBIDDEN"));
  await assert.rejects(p.call("turn/steer",{...send,context:context()}),code("CONFLICT"));
  assert.equal(f.raw.some(e=>JSON.stringify(e).includes("MUST-STAY-UNDELIVERED")),false);
  await p.call("turn/interrupt",{turnId:local.turnId});
});

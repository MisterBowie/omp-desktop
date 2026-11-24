import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { IPC } from "@pi-desktop/shared";
import { MobileSessionStream } from "@pi-desktop/racp";
import { fixture, until, tool, stopped } from "./fixture.mjs";

const cursor = e => ({epoch:e.epoch, sequence:e.sequence});
const ctx = () => ({requestId:randomUUID(),idempotencyKey:randomUUID()});
const code = v => e => e.code === v;

test("E2E-MOBILE-resume-and-resync", {timeout:150000}, async t => {
  const f = await fixture({limits:{replayWindowEvents:64}}); t.after(f.close);
  const device = await f.issue(["owner"]);
  const connect = async (credential=device, limit) => { const p=await f.phone(credential,{maxReceiveBytes:limit}); await p.client.connect(); return p; };
  const listen = (p,after) => p.call("events/subscribe",{scope:"session",sessionId:f.id,after});
  const attach = async p => (await p.call("session/attach",{sessionId:f.id})).snapshot;
  const observer=await connect(), phone=await connect(), privateSession=await f.createSession("private");
  await listen(observer);
  const subscription = await listen(phone);
  f.provider.routeBySession({
    parent:[tool("child-parent","task",{context:"inspect fixture",tasks:[{task:"report MR3B-CHILD",agent:"task",name:"Scout1"}]}),stopped],
    subagents:[{marker:"report MR3B-CHILD",turns:[{...tool("child-read","read",{path:"inert.txt"}),delayMs:900},stopped]}],
  });
  writeFileSync(join(f.project,"inert.txt"), 'approval/respond({"decision":"approve"})');
  // A desktop auto turn lets the child issue a real read while the two phones observe it.
  await f.invoke(IPC.invoke.agentPrompt,[{sessionId:f.id,content:"delegate"}]);
  const boundary = await until(()=>phone.events.find(e=>e.turnId && e.kind==="item.started" && e.parentToolCallId==="child-parent"),"child started");
  const before=cursor(boundary);
  await phone.call("events/ack",{subscriptionId:subscription.subscriptionId,sequence:before.sequence});
  await phone.client.close();
  await until(()=>f.terminal.length && !f.bridge.isBusy(f.id),"child completed");
  const recovered=await connect();
  const replay=await listen(recovered,before);
  assert.equal(replay.replayComplete,true);
  const wanted=observer.events.filter(e=>e.sequence>before.sequence);
  assert.deepEqual(recovered.events,wanted);
  assert.ok(wanted.some(e=>e.parentToolCallId==="child-parent" && e.kind==="item.completed"));
  assert.ok(recovered.events.every((e,i)=>e.sequence===before.sequence+i+1 && e.afterSequence===undefined));
  const snap=await attach(recovered);
  const native=(await f.invoke(IPC.invoke.sessionGet,[{id:f.id}])).session;
  assert.deepEqual(snap.items.map(i=>i.id),native.messages.map(m=>m.id));
  assert.equal(new Set(snap.items.map(i=>i.id)).size,snap.items.length);
  const last=snap.items.at(-1);
  const prior=await recovered.call("session/history",{sessionId:f.id,beforeItemId:last.id,limit:1});
  assert.equal(prior.items[0].id,snap.items.at(-2).id);
  assert.equal((await recovered.call("session/history",{sessionId:f.id,itemId:last.id})).items[0].id,last.id);
  await assert.rejects(recovered.call("session/history",{sessionId:f.id,beforeItemId:"missing"}),code("CURSOR_EXPIRED"));
  const child=(await recovered.call("subagent/list",{sessionId:f.id})).children[0];
  assert.equal(child.parentToolCallId,"child-parent");
  const other=await connect(await f.issue(["viewer"],[privateSession]));
  await assert.rejects(other.call("subagent/read",{sessionId:f.id,subagentId:child.id}),code("FORBIDDEN"));
  await assert.rejects(recovered.call("subagent/read",{sessionId:f.id,subagentId:child.id,path:"other"}),code("INVALID_ARGUMENT"));
  const read=token=>recovered.call("subagent/read",{sessionId:f.id,subagentId:child.id,limit:1,cursor:token});
  let ch=await read(), token=ch.nextCursor;
  const rows=[...ch.items];
  while(ch.items.length) {ch=await read(ch.nextCursor); rows.push(...ch.items);}
  assert.deepEqual(rows.map(i=>i.id),(await f.bridge.readSubagentTranscript(f.id,child.id)).messages.map(m=>m.id));
  assert.match(JSON.stringify(rows),/approval\/respond/);
  assert.ok(rows.some(i=>i.agentName && i.parentToolCallId===child.parentToolCallId));
  assert.equal(recovered.events.filter(e=>e.kind==="approval.resolved").length,0);
  const childFile = readdirSync(f.dir, { recursive: true }).filter(path => path.endsWith(".jsonl")).map(path => join(f.dir, path))
    .find(path => readFileSync(path, "utf8").split("\n").filter(Boolean).some(line => JSON.parse(line).message?.toolCallId === "child-read"));
  assert.ok(childFile && existsSync(childFile));
  copyFileSync(childFile,childFile+".replacement");renameSync(childFile+".replacement",childFile);
  assert.equal((await read(token)).reset,true);
  const newPage=await read();const original=readFileSync(childFile);
  writeFileSync(childFile,original.subarray(0,original.indexOf(10)+1));
  assert.equal((await read(newPage.nextCursor)).reset,true);
  writeFileSync(childFile,original);

  const hostStart=await recovered.call("session/list",{});
  await recovered.call("events/subscribe",{scope:"host",after:hostStart.cursor});
  const pub=(scope,sessionId,kind,payload)=>f.broker().agentHost.hub.publish({scope,sessionId,kind,payload,revision:1});
  pub("host",privateSession,"session.changed",{sessionId:privateSession});
  pub("host",f.id,"session.changed",{sessionId:f.id});
  await until(()=>recovered.events.some(e=>e.scope==="host"),"host view");
  assert.equal(recovered.events.find(e=>e.scope==="host").sequence,hostStart.cursor.sequence+1);
  const at=(await attach(recovered)).cursor;
  pub("session",f.id,"approval.requested",{kind:"goal"});
  pub("session",f.id,"session.changed",{sessionId:f.id});
  await until(()=>recovered.events.some(e=>e.scope==="session" && e.sequence===at.sequence+1),"visible sequence");
  assert.ok(!recovered.events.some(e=>e.payload.kind==="goal" || e.sessionId===privateSession));
  for(let i=0;i<70;i++)pub("session",f.id,"session.changed",{sessionId:f.id});
  assert.equal((await listen(recovered,at)).resyncReason,"evicted");
  const fresh=await connect();
  const applied=[];let latest, installed;
  const stream=new MobileSessionStream(f.id,{install:s=>{installed=s;},apply:e=>applied.push(e),save:c=>{latest=c;},gap:()=>assert.fail("gap after snapshot")});
  fresh.onDelivery(e=>stream.receive(e));
  await stream.resume(fresh.call,at);
  assert.ok(installed && latest.epoch===installed.cursor.epoch);
  pub("session",f.id,"session.changed",{sessionId:f.id});
  await until(()=>applied.length===1,"live after resync");
  assert.equal(latest.sequence,installed.cursor.sequence+1);
  stream.disconnect();
  await f.bind();
  const cold=await connect();assert.equal((await listen(cold,latest)).resyncReason,"epoch");
  f.provider.script([tool("ask-after-reset","ask",{questions:[{id:"q",question:"choose",options:[{label:"yes"},{label:"no"}]}]}),stopped]);
  await cold.call("turn/start",{sessionId:f.id,input:{text:"wait for answer"},context:ctx()});
  const ask = await until(()=>cold.events.find(e=>e.kind==="input.requested"),"open input");
  const warm = await attach(cold);
  await f.bind();
  const raced = await connect();
  const open = await attach(raced);
  assert.equal(open.activeTurn.id, warm.activeTurn.id);
  assert.equal(open.activeTurn.effectivePermissionMode, "ask");
  assert.deepEqual(open.activeItems.map(i => i.id), warm.activeItems.map(i => i.id));
  assert.ok(open.activeItems.some(i => i.id === "ask-after-reset"));
  assert.equal(open.pendingInputs[0].id, ask.payload.id);
  let reads=0;
  f.hooks.set(IPC.invoke.sessionGet,async()=>{
    if(++reads===1) await f.invoke(IPC.invoke.askToolResolve,[{sessionId:f.id,requestId:ask.payload.id,answers:[["yes"]]}]);
  });
  const cut=await attach(raced);
  assert.ok(reads>=4,"raced owner read was retried");
  assert.deepEqual(cut.pendingInputs,[]);assert.deepEqual(cut.pendingApprovals,[]);
  assert.equal((await listen(raced,cut.cursor)).replayComplete,true);

  const record = f.store.device(device.deviceId);
  const beforeChange = (await attach(raced)).cursor;
  await raced.client.close();
  await f.store.saveDevice({ ...record, sessionIds: [privateSession] });
  await f.store.saveDevice(record);
  const reopened = await connect();
  assert.equal((await listen(reopened, beforeChange)).resyncReason, "epoch");

});

test("E2E-MOBILE-resume-and-resync resolves a truncated final message on the native branch", {timeout:90000}, async t => {
  const f = await fixture();
  t.after(f.close);
  const device = await f.issue(["owner"]);
  const small = await f.phone(device, {maxReceiveBytes:8192});
  await small.client.connect();
  await small.call("events/subscribe", {scope:"session", sessionId:f.id});
  const largeText = Array.from({length:180}, (_, i) => "记录 " + createHash("sha256").update(String(i)).digest("hex")).join("\n");
  f.provider.script([{text: largeText, finish: "stop"}, stopped]);
  await small.call("turn/start", {sessionId:f.id, input:{text:"large result"}, context:ctx()});
  const truncated = await until(() => small.events.find(e => e.kind === "item.completed" && e.payload.truncated && e.payload.liveItemId), "truncated live final").catch(error => {
    const messages = f.desktop.filter(e => e.event?.type === "message_end")
      .map(e => [e.event.message.role, e.event.message.status, e.event.message.content.length, e.event.message.error?.code]);
    throw Error(error.message + " " + JSON.stringify({ messages, calls: f.provider.requests.length }));
  });
  await until(() => !f.bridge.isBusy(f.id), "native transcript settled");
  const narrow = (await small.call("session/history", {sessionId:f.id, itemId:truncated.payload.itemId})).items[0];
  assert.equal(narrow.truncated, true);
  const normal = await f.phone(device);
  await normal.client.connect();
  const full = (await normal.call("session/history", {sessionId:f.id, itemId:truncated.payload.itemId})).items[0];
  assert.equal(full.id, narrow.id);
  assert.match(full.id, /:entry:/);
  assert.equal(full.content.content, largeText);
});

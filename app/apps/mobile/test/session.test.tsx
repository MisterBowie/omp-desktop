import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mobileCopy } from "@pi-desktop/i18n/mobile";
import type { RacpEventEnvelope, RacpPendingPlan, RacpSessionSnapshot } from "@pi-desktop/shared/racp";
import { MobileEventStream, type connectMobile, type MobileCall } from "@pi-desktop/racp/mobile-client";
import { Cards } from "../src/cards";
import { Conversation } from "../src/conversation";
import { SafeMarkdown, webAddress } from "../src/content";
import { readPlan, validAnswers } from "../src/decisions";
import { applyItem, mergeItems, replaceItem, type Item } from "../src/transcript";
import { RemoteSessions } from "../src/remote-sessions";

const copy = mobileCopy("en");
const cursor = {epoch: "epoch", sequence: 5};
const row = (id: string): Item => ({id, createdAt: "", itemType: "message", content: {}, status: "completed"});
const event = (seq: number, payload: unknown = {}): RacpEventEnvelope => ({scope: "session", sessionId: "s",
  eventId: "e" + seq, epoch: "epoch", sequence: seq, revision: seq, kind: "item.completed", occurredAt: "", payload});
const plan: RacpPendingPlan = {kind: "plan", id: "p", approvalId: "p", proposalId: "p", sessionId: "s", turnId: "t",
  toolCallId: "c", title: "Plan", question: "Proceed?", version: 3, revision: 3, allowedPermissionModes: ["ask"]};
const snap = {cursor, items: [row("page")], activeItems: [], queuedTurns: [], pendingApprovals: [], pendingInputs: [], hasMoreHistory: true} as unknown as RacpSessionSnapshot;
async function connected(request = vi.fn()) {
  const view = new Conversation("s", () => {}, () => {});
  const call = vi.fn(async (method: string, params: unknown) => {
    if (method === "session/attach") return {snapshot: snap};
    if (method === "events/subscribe") return {subscriptionId: "sub", replayComplete: true};
    return request(method, params);
  });
  await view.resume(call as MobileCall);
  return {view, call};
}
afterEach(() => vi.useRealTimers());
describe("applied session state", () => {
  it("has one foreground reconnect timer and drops the unlocked grant when locked", async () => {
    vi.useFakeTimers();
    const connections: Parameters<typeof connectMobile>[2][] = [];
    const dial = vi.fn(async (_pin, _token, options) => {
      connections.push(options);
      return {request: async (method: string) => method === "session/list" ? {sessions: [], cursor} :
        {subscriptionId: "host", replayComplete: true}};
    });
    const lifetime = new AbortController();
    const record = {deviceToken:"fixture", desktopPublicKey:"fixture", relayUrl:"wss://example.org/ws", serverId:"fixture"};
    const session = new RemoteSessions(record, lifetime.signal, dial as unknown as typeof connectMobile, vi.fn());
    await session.connect();
    connections[0].onDisconnect(false);
    connections[0].onDisconnect(false);
    expect(session.online).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(session.fresh).toBe(true);
    expect(connections).toHaveLength(2);
    connections[1].onDisconnect(false);
    lifetime.abort();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(connections).toHaveLength(2);
    expect(record.deviceToken).toBe("");
    expect(session.rows).toEqual([]);
  });
  it("keeps chronological native pages, replaces provisional IDs and does not duplicate replay", async () => {
    const {view, call} = await connected(vi.fn().mockResolvedValue({items: [row("older"), row("page")], hasMore: false}));
    await view.history();
    expect(call).toHaveBeenCalledWith("session/history", {sessionId: "s", beforeItemId: "page", limit: 40});
    expect(view.older).toBeUndefined();
    expect(view.rows.map(r => r.id)).toEqual(["older", "page"]);
    const settled = event(6, {itemId: "native", itemType: "message",
      event: {type: "user_message_persisted", optimisticMessageId: "page", message: {id: "native", role: "user"}}});
    view.stream.receive(settled); view.stream.receive(settled);
    expect(view.rows.map(r => r.id)).toEqual(["older","native"]);
    expect(call.mock.calls.filter(([method]) => method === "events/ack")).toHaveLength(1);
    expect(replaceItem(mergeItems([row("a")], [row("b")]), "b", row("a"))).toHaveLength(1);
  });
  it("preserves structured tool errors and child ownership; applies actual append deltas", () => {
    const tool = applyItem([], {...event(6, {itemId: "tool", itemType: "tool", event: {type:"tool_end", result:{details:{ok:false}}, isError:true}}),
      parentToolCallId:"parent", agentName:"reader"})[0];
    expect(tool).toMatchObject({agentName:"reader", parentToolCallId:"parent", content:{result:{details:{ok:false}}, isError:true}});
    let rows: Item[] = [];
    for (const deltaText of ["A","B"]) rows = applyItem(rows, {...event(6, {itemId: "m", itemType:"message", event:{
      type:"message_update", stream:"delta", message:{id:"m",role:"assistant",content:""}, deltaText}}), kind:"item.delta"});
    expect(rows[0].content).toMatchObject({content:"AB"});
  });
  it("resubscribes after a replaced epoch and applies deliveries racing the response exactly once", async () => {
    const applied: number[] = [], saved: number[] = [], install = vi.fn();
    const target = {apply:(e: RacpEventEnvelope) => applied.push(e.sequence!), install, save:(c: typeof cursor)=>saved.push(c.sequence), gap:vi.fn()};
    const stream = new MobileEventStream({scope:"session",sessionId:"s"}, async () => ({cursor}), target);
    const call = vi.fn(async (method, p) => {
      if (method === "events/subscribe") {
        if (p.after.epoch === "old") return {subscriptionId:"old", replayComplete:false};
        stream.receive(event(6)); stream.receive(event(6));
        return {subscriptionId:"new", replayComplete:true};
      }
      return {};
    });
    await stream.resume(call as MobileCall, {epoch:"old",sequence:60});
    expect(install).toHaveBeenCalledOnce();
    expect(applied).toEqual([6]);
    expect(saved).toEqual([5,6]);
    stream.receive(event(8));
    expect(target.gap).toHaveBeenCalledOnce();
  });
  it("ignores late history after detachment and never redelivers a pending write", async () => {
    let finish!: (v: unknown) => void;
    const request = vi.fn((method: string) => method === "turn/start" ? new Promise(done => { finish = done; }) : {});
    const {view} = await connected(request);
    const first = view.send("one");
    expect(await view.send("one")).toBe(false);
    view.disconnect();
    finish({});
    expect(await first).toBe(false);
    expect(view.notice).toBe("uncertain");
    expect(request.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(1);
    expect(await view.send("new")).toBe(false);
  });
  it.each([["CONFLICT","turnChanged"],["FORBIDDEN","steerForbidden"]])("reports a rejected displayed turn (%s)", async (code, notice) => {
    const {view,call} = await connected(vi.fn().mockRejectedValue({code}));
    expect(await view.send("guide","displayed")).toBe(false);
    expect(view.notice).toBe(notice);
    expect(call).toHaveBeenCalledWith("turn/steer", expect.objectContaining({expectedTurnId:"displayed"}));
  });
  it("discards earlier child rows when the host resets the recording", async () => {
    const {view} = await connected(vi.fn().mockResolvedValueOnce({items:[row("old")],nextCursor:"old",reset:false})
      .mockResolvedValueOnce({items:[row("new")],nextCursor:"new",reset:true}));
    await view.readChild("child"); await view.readChild("child", true);
    expect(view.child).toMatchObject({reset:true, items:[{id:"new"}]});
  });
});
describe("review and decisions", () => {
  it("verifies multibyte plan segments and rejects a changed version, offset or digest", async () => {
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("一二"))),
      b=>b.toString(16).padStart(2,"0")).join("");
    for (const bad of [{}, {version:4}, {bodyOffset:1}, {sha256:"0".repeat(64)}]) {
      const call = vi.fn().mockResolvedValueOnce({plans:[{...plan,markdown:"一",bodyOffset:0,nextBodyCursor:"c",sha256:digest}]})
        .mockResolvedValueOnce({plans:[{...plan,markdown:"二",bodyOffset:3,sha256:digest,...bad}]});
      const result = readPlan(call,plan,()=>true);
      if (Object.keys(bad).length) await expect(result).rejects.toMatchObject({code:"APPROVAL_STALE"});
      else expect((await result).markdown).toBe("一二");
    }
    const wrongBytes = vi.fn().mockResolvedValue({plans:[{...plan,markdown:"changed",bodyOffset:0,sha256:digest}]});
    await expect(readPlan(wrongBytes,plan,()=>true)).rejects.toMatchObject({code:"APPROVAL_STALE"});
  });
  it("limits question answers to offered choices, permitted custom text and explicit skips", () => {
    const q = {id:"q",question:"?",options:["A","B"],multiSelect:false,allowCustom:false};
    const card = {id:"i",sessionId:"s",turnId:"t",questions:[q]};
    expect(validAnswers(card,[null])).toBe(true);
    for (const choices of [[],["new"],["A","B"],["A","A"]]) expect(validAnswers(card,[choices])).toBe(false);
    expect(validAnswers({...card,questions:[{...q,multiSelect:true,allowCustom:true}]},[["A","new"]])).toBe(true);
  });
  it("shows only offered one-shot actions, removes resolved cards and hides an expired deadline", async () => {
    const {view,call} = await connected(vi.fn().mockResolvedValue({}));
    const card = {id:"a",kind:"tool",sessionId:"s",turnId:"t",revision:8,summary:"Read sample",
      expiresAt:new Date(Date.now()+5000).toISOString(),allowedDecisions:["allow-once","deny","allow-session"]};
    view.stream.receive({...event(6,card),kind:"approval.requested"});
    const html = () => renderToStaticMarkup(createElement(Cards,{view,copy}));
    expect(html()).toContain(copy.allow);
    expect(html()).not.toContain("allow-session");
    const capture = view.approvals[0];
    await view.tool(capture, "deny");
    expect(call).toHaveBeenCalledWith("approval/respond", {approvalId:"a",decision:"deny",
      context:{expectedRevision:8,requestId:expect.any(String),idempotencyKey:expect.any(String)}});
    view.stream.receive({...event(7,card),kind:"approval.requested"});
    view.stream.receive({...event(8,{approvalId:"a"}),kind:"approval.resolved"});
    expect(html()).not.toContain(copy.allow);
    view.stream.receive({...event(9,{...card,expiresAt:new Date(0).toISOString()}),kind:"approval.requested"});
    expect(html()).not.toContain(copy.allow);
  });
  it("renders Markdown as inert content and routes only absolute web links through confirmation", () => {
    const html = renderToStaticMarkup(createElement(SafeMarkdown,{copy,text:"<script>bad()</script>\n\n**ok** [site](https://example.org) ![alt](https://example.org/i.png)"}));
    expect(html).toContain("<strong>ok</strong>");
    expect(html).not.toMatch(/<script|<img|href=|bad\(\)/);
    expect(html).toContain("button");
    for (const url of ["javascript:alert(1)","file:///tmp/x","/path","https://name:pass@example.org"]) expect(webAddress(url)).toBeUndefined();
  });
});

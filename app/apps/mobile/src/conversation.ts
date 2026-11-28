import { MobileSessionStream, type MobileCall } from "@pi-desktop/racp/mobile-client";
import type { RacpApprovalRequest, RacpCursor, RacpEventEnvelope, RacpInputRequest, RacpPendingPlan,
  RacpPermissionMode, RacpSessionSnapshot, RacpTurn } from "@pi-desktop/shared/racp";
import { context, readPlan, validAnswers, type ReviewedPlan } from "./decisions";
import { applyItem, mergeItems, replaceItem, type Item } from "./transcript";

type Page = {items: Item[]; hasMore: boolean};
type Child = {id: string; name: string; status: string; parentToolCallId: string};
export interface Models {
  current: {providerId: string | null; modelId: string | null; label?: string; providerLabel?: string; mode: string; thinkingLevel: string};
  options: {providerId: string; modelId: string; label: string; providerLabel: string; thinkingLevels: string[]}[];
  allowedModes: string[];
  revision: number;
}
export type Config = {providerId?: string; modelId?: string; thinkingLevel?: string; mode?: string};
export type Notice = "failedAction" | "turnChanged" | "steerForbidden" | "stale" | "unavailableAction" | "uncertain";
const beforeDeadline = (date?: string) => date === undefined || Date.parse(date) > Date.now();
const replace = <T extends {id: string}>(rows: T[], row: T) => [...rows.filter(x => x.id !== row.id), row];

export class Conversation {
  readonly stream: MobileSessionStream;
  cursor?: RacpCursor;
  private call?: MobileCall;
  private generation = 0;
  draftVersion = 0;
  ready = false;
  gap = false;
  rows: Item[] = [];
  older?: string;
  turnId?: string;
  notice?: Notice;
  approvals: RacpApprovalRequest[] = [];
  inputs: RacpInputRequest[] = [];
  plans: RacpPendingPlan[] = [];
  reviewed = new Map<string, ReviewedPlan>();
  models?: Models;
  children?: Child[];
  nextChildren?: string;
  child?: {id: string; items: Item[]; next?: string; reset: boolean};
  busy = new Set<string>();

  constructor(readonly id: string, private update: () => void, private resync: () => void) {
    this.stream = new MobileSessionStream(id, {install: snapshot => this.install(snapshot),
      apply: event => this.apply(event), save: cursor => { this.cursor = cursor; }, gap: resync});
  }
  private install(snapshot: RacpSessionSnapshot) {
    this.draftVersion++;
    this.rows = mergeItems(snapshot.items, snapshot.activeItems);
    this.older = snapshot.hasMoreHistory ? snapshot.items[0]?.id : undefined;
    this.turnId = snapshot.activeTurn?.id;
    this.approvals = snapshot.pendingApprovals.filter(a => a.kind === "tool");
    this.inputs = snapshot.pendingInputs;
    this.plans = snapshot.pendingPlans ?? [];
    this.reviewed.clear();
    this.children = this.child = this.nextChildren = this.models = undefined;
    this.update();
  }
  async resume(call: MobileCall) {
    const generation = ++this.generation;
    this.call = call;
    this.ready = false;
    await this.stream.resume(call, this.cursor);
    if (generation !== this.generation) return;
    // Replay cannot restore the current partial message after a foreground outage.
    if (this.gap && this.turnId) {
      await this.stream.resume(call);
      if (generation !== this.generation) return;
    }
    this.ready = true;
    this.update();
  }
  disconnect() {
    this.gap ||= !!this.cursor;
    this.generation++;
    this.draftVersion++;
    this.ready = false;
    this.call = undefined;
    this.stream.disconnect();
    this.rows = this.rows.filter(r => r.status !== "streaming");
    this.reviewed.clear();
    this.children = this.child = this.nextChildren = this.models = undefined;
    if ([...this.busy].some(k => k.startsWith("write/"))) this.notice = "uncertain";
    this.busy.clear();
    this.update();
  }
  private apply(event: RacpEventEnvelope) {
    const p = event.payload as {id?: string; approvalId?: string; inputId?: string; kind?: string};
    switch (event.kind) {
      case "item.started": case "item.completed": case "item.delta": case "tool.progress":
        this.rows = applyItem(this.rows, event); break;
      case "turn.started": this.turnId = event.turnId ?? this.turnId; break;
      case "turn.completed": case "turn.failed": case "turn.canceled": case "turn.interrupted":
        if (this.turnId === event.turnId) this.turnId = undefined;
        break;
      case "approval.requested":
        if (p.kind === "tool") this.approvals = replace(this.approvals, p as RacpApprovalRequest);
        if (p.kind === "plan") {
          this.reviewed.delete(p.approvalId!);
          this.plans = replace(this.plans, p as RacpPendingPlan);
        }
        break;
      case "approval.resolved":
        this.approvals = this.approvals.filter(c => c.id !== p.approvalId);
        this.plans = this.plans.filter(c => c.approvalId !== p.approvalId);
        this.reviewed.delete(p.approvalId!);
        break;
      case "input.requested": this.inputs = replace(this.inputs, p as RacpInputRequest); break;
      case "input.resolved": this.inputs = this.inputs.filter(c => c.id !== p.inputId); break;
    }
    this.update();
  }
  private async run(key: string, work: (call: MobileCall) => Promise<void>, steer = false) {
    if (!this.call || !this.ready || this.busy.has(key)) return false;
    const generation = this.generation, call = this.call;
    const bound: MobileCall = async <T>(method: string, params: unknown) => {
      if (generation !== this.generation) throw Error("Detached view");
      const result = await call<T>(method, params);
      if (generation !== this.generation) throw Error("Detached view");
      return result;
    };
    this.busy.add(key);
    this.notice = undefined;
    this.update();
    try { await work(bound); return generation === this.generation; }
    catch (e) {
      if (generation !== this.generation) return false;
      const code = (e as {code?: string}).code;
      this.notice = steer && code === "FORBIDDEN" ? "steerForbidden" : steer && code === "CONFLICT" ? "turnChanged" :
        ["CURSOR_EXPIRED","APPROVAL_STALE","APPROVAL_EXPIRED","CONFLICT"].includes(code ?? "") ? "stale" :
        code === "FORBIDDEN" || code === "CAPABILITY_UNAVAILABLE" ? "unavailableAction" :
        key.startsWith("write/") && ["TIMEOUT","HOST_DISCONNECTED"].includes(code ?? "") ? "uncertain" : "failedAction";
      if (this.notice === "stale") { this.cursor = undefined; this.resync(); }
      return false;
    } finally { if (generation === this.generation) { this.busy.delete(key); this.update(); } }
  }
  history() {
    const beforeItemId = this.older;
    if (!beforeItemId) return;
    return this.run("history", async call => {
      const page = await call<Page>("session/history", {sessionId: this.id, beforeItemId, limit: 40});
      this.rows = mergeItems(page.items, this.rows);
      this.older = page.hasMore ? page.items[0]?.id : undefined;
    });
  }
  detail(row: Item) {
    return this.run("detail/" + row.id, async call => {
      const page = await call<Page>("session/history", {sessionId: this.id, itemId: row.lookupId ?? row.id});
      if (page.items[0]) this.rows = replaceItem(this.rows, row.id, page.items[0]);
    });
  }
  listChildren(more = false) {
    return this.run("children", async call => {
      const page = await call<{children: Child[]; nextCursor?: string}>("subagent/list",
        {sessionId: this.id, cursor: more ? this.nextChildren : undefined, limit: 20});
      this.children = more ? [...new Map([...this.children ?? [], ...page.children].map(c => [c.id, c])).values()] : page.children;
      this.nextChildren = page.nextCursor;
    });
  }
  readChild(id: string, more = false) {
    const previous = more && this.child?.id === id ? this.child : undefined;
    const selection = this.child = previous ?? {id, items: [], reset: false};
    return this.run("child/" + id, async call => {
      const page = await call<{items: Item[]; nextCursor?: string; reset: boolean}>("subagent/read",
        {sessionId: this.id, subagentId: id, cursor: previous?.next, limit: 3});
      if (this.child === selection) this.child = {id, items: mergeItems(page.reset ? [] : previous?.items ?? [], page.items),
        next: page.nextCursor, reset: page.reset || !!previous?.reset};
    });
  }
  send(text: string, target?: string) {
    if (!text.trim()) return Promise.resolve(false);
    return this.run("write/composer", async call => {
      if (target) await call("turn/steer", {sessionId: this.id, expectedTurnId: target, text, context: context()});
      else await call("turn/start", {sessionId: this.id, input: {text}, admission: "queue", context: context()});
    }, !!target);
  }
  stop(turnId: string) {
    return this.run("write/stop", async call => {
      const {turn} = await call<{turn: RacpTurn}>("turn/interrupt", {turnId});
      if (this.turnId === turnId && ["completed","failed","canceled","interrupted"].includes(turn.status)) this.turnId = undefined;
    });
  }
  tool(card: RacpApprovalRequest, decision: "allow-once" | "deny") {
    if (!this.approvals.includes(card) || !beforeDeadline(card.expiresAt) || !card.allowedDecisions.includes(decision)) return;
    return this.run("write/card/" + card.id, async call => {
      await call("approval/respond", {approvalId: card.id, decision, context: context(card.revision)});
      this.approvals = this.approvals.filter(c => c !== card);
    });
  }
  answer(card: RacpInputRequest, answers: (string[] | null)[]) {
    if (!this.inputs.includes(card) || !beforeDeadline(card.expiresAt) || card.revision === undefined || !validAnswers(card, answers)) return;
    return this.run("write/card/" + card.id, async call => {
      await call("input/respond", {inputId: card.id, answers, context: context(card.revision)});
      this.inputs = this.inputs.filter(c => c !== card);
    });
  }
  review(card: RacpPendingPlan) {
    return this.run("plan/" + card.id, async call => {
      const plan = await readPlan(call, card, () => this.plans.includes(card));
      if (this.plans.includes(card)) this.reviewed.set(card.id, plan);
    });
  }
  decide(plan: ReviewedPlan, decision: "approve" | "reject", permissionMode?: RacpPermissionMode) {
    if (this.reviewed.get(plan.id) !== plan || !beforeDeadline(plan.expiresAt) ||
      (decision === "approve" && (!permissionMode || !plan.allowedPermissionModes.includes(permissionMode)))) return;
    return this.run("write/card/" + plan.id, async call => {
      await call("approval/respond", {kind: "plan", approvalId: plan.approvalId, decision,
        ...(decision === "approve" ? {permissionMode} : {}), context: context(plan.version)});
      this.plans = this.plans.filter(p => p.id !== plan.id || p.version !== plan.version);
      this.reviewed.delete(plan.id);
    });
  }
  loadModels() {
    return this.run("models", async call => { this.models = await call<Models>("session/models", {sessionId: this.id}); });
  }
  configure(view: Models, fields: Config) {
    if (this.models !== view) return;
    return this.run("write/models", async call => {
      const {models} = await call<{models: Models}>("session/configure", {sessionId: this.id, ...fields, context: context(view.revision)});
      this.models = models;
    });
  }
}

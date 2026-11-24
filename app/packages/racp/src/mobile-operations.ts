import { createHash } from "node:crypto";
import { RacpError, type AgentHost } from "@pi-desktop/agent-host";
import { RacpCursorSchema, type RacpItemSummary } from "@pi-desktop/shared";
import Type from "typebox";
import { check, type OperationContext } from "./operations.js";
import type { MobileBinding } from "./mobile-profile.js";
import { MobileEvents } from "./mobile-events.js";

const id = Type.String({ minLength: 1, maxLength: 1024 });
const optionalId = Type.Optional(id);
const limit = Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }));
const strict = { additionalProperties: false };
const context = Type.Object({ requestId: id, expectedRevision: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
  idempotencyKey: Type.String({ minLength: 1, maxLength: 256 }), traceparent: optionalId }, strict);
const readContext = Type.Optional(Type.Object({ requestId: id, traceparent: optionalId }, strict));
const select = Type.Object({ sessionId: id, beforeItemId: optionalId, itemId: optionalId, limit, context: readContext }, strict);
const childList = Type.Object({ sessionId: id, cursor: optionalId, limit, context: readContext }, strict);
const childRead = Type.Object({ ...childList.properties, subagentId: id }, strict);
const pending = Type.Object({ sessionId: id, bodyCursor: optionalId, context: readContext }, strict);
const configure = Type.Object({ sessionId: id, mode: optionalId, providerId: optionalId, modelId: optionalId, thinkingLevel: optionalId, context }, strict);
const steer = Type.Object({ sessionId: id, expectedTurnId: id, text: Type.String({ minLength: 1 }), context }, strict);
const plan = Type.Object({ approvalId: id, kind: Type.Optional(Type.Literal("plan")),
  decision: Type.Union([Type.Literal("approve"), Type.Literal("reject")]),
  permissionMode: Type.Optional(Type.Union([Type.Literal("ask"), Type.Literal("accept-edits"), Type.Literal("auto")])), context }, strict);
const attach = Type.Object({ sessionId: id, role: Type.Optional(Type.Union([Type.Literal("owner"), Type.Literal("approver"), Type.Literal("controller"), Type.Literal("viewer")])), after: Type.Optional(RacpCursorSchema), includeSnapshot: Type.Optional(Type.Boolean()), context: readContext }, strict);
const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
const stale = () => new RacpError("CONFLICT", "owners changed during snapshot", { retriable: true });

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, ordered(v)]));
  return value;
}

export class MobileOperations {
  readonly events: MobileEvents;
  private readonly mutations = new Map<string, { hash: string; promise: Promise<unknown>; done: boolean }>();
  constructor(private readonly binding: MobileBinding, private readonly host: AgentHost, limits: OperationContext["limits"]) {
    this.events = new MobileEvents(binding, host, limits);
  }

  async perform(c: OperationContext, method: string, params: Record<string, unknown>, session: string | undefined,
    verify: () => void, fallback: () => Promise<unknown>) {
    const budget = (c.connection.receiveLimit ?? c.limits.maxFrameBytes) - 512;
    if (budget < 128) throw new RacpError("PAYLOAD_TOO_LARGE", "receive budget too small");
    const hub = c.mobileHub!;
    const origin = c.principal.relay!;
    const operation = async () => {
      switch (method) {
        case "session/attach": {
          const p = check(attach, params);
          const stream = hub.stream(p.sessionId);
          const resumed = stream.replay(p.after);
          const attached = await this.host.attach(c.principal, {sessionId: p.sessionId, role: p.role, includeSnapshot: false});
          const base = { ...attached, replayComplete: Boolean(p.after) && resumed.status !== "resync",
            ...(resumed.status === "resync" ? { resyncReason: resumed.reason } : {}) };
          if (p.includeSnapshot === false && base.replayComplete) return base;
          for (let retry = 0; retry < 5; retry++) {
            const fence = stream.cursor();
            const snapshot = await this.host.snapshot(p.sessionId, undefined, false);
            const plans = await this.binding.pending(p.sessionId, origin, budget, undefined, true);
            const shell = { ...snapshot, pendingPlans: plans.plans, pendingApprovals: snapshot.pendingApprovals.filter(a => a.kind === "tool"),
              activeItems: snapshot.activeItems.map(row => size(row) < budget / 4 ? row : { ...row, truncated: true, content: { truncated: true } }),
              items: [] as RacpItemSummary[], cursor: fence };
            const free = budget - size({ ...base, snapshot: shell });
            if (free < 256) throw new RacpError("PAYLOAD_TOO_LARGE", "open session state exceeds receive budget");
            const page = await this.binding.history(p.sessionId, {}, free);
            const confirmedPage = await this.binding.history(p.sessionId, {}, free);
            const confirm = await this.host.snapshot(p.sessionId, undefined, false);
            const currentPlans = await this.binding.pending(p.sessionId, origin, budget, undefined, true);
            if (await this.events.get(c.principal) !== hub) throw stale();
            if (stream.lastSequence !== fence.sequence || confirm.revision !== snapshot.revision ||
              JSON.stringify(confirm.session) !== JSON.stringify(snapshot.session) ||
              JSON.stringify(confirm.queuedTurns) !== JSON.stringify(snapshot.queuedTurns) ||
              JSON.stringify(confirm.activeTurn) !== JSON.stringify(snapshot.activeTurn) ||
              JSON.stringify(confirm.activeItems.map(i => i.id)) !== JSON.stringify(snapshot.activeItems.map(i => i.id)) ||
              JSON.stringify(plans) !== JSON.stringify(currentPlans) || JSON.stringify(page) !== JSON.stringify(confirmedPage)) continue;
            const replaced = new Set([...(page.replacedLiveMessageIds ?? []), ...page.items.map(i => i.id)]);
            const result = { ...base, session: snapshot.session, snapshot: { ...shell, items: page.items, hasMoreHistory: page.hasMore,
              replacedLiveMessageIds: page.replacedLiveMessageIds ?? [], activeItems: shell.activeItems.filter(row => !replaced.has(row.id)) } };
            c.connection.historyBoundaries.set(p.sessionId, page.items[0]?.id ?? null);
            return result;
          }
          throw stale();
        }
        case "session/history": {
          const p = check(select, params);
          if (p.itemId && (p.beforeItemId || p.limit !== undefined)) throw new RacpError("INVALID_ARGUMENT", "choose a single item or a history window");
          const boundary = p.beforeItemId ?? (p.itemId ? undefined : c.connection.historyBoundaries.get(p.sessionId));
          const page = boundary === null ? {items: [], hasMore: false} : await this.binding.history(p.sessionId, { ...p, beforeItemId: boundary }, budget);
          return { ...page, revision: hub.stream(p.sessionId).lastSequence };
        }
        case "subagent/list": { const p = check(childList, params); return this.binding.children(p.sessionId, p.cursor, Math.min(p.limit ?? 100, 200), budget); }
        case "subagent/read": { const p = check(childRead, params); return this.binding.read(p.sessionId, p.subagentId, p.cursor, Math.min(p.limit ?? 100, 200), budget); }
        case "plan/pending": { const p = check(pending, params); return this.binding.pending(p.sessionId, origin, budget, p.bodyCursor); }
        case "approval/respond": {
          if (!this.binding.planOwner(String(params.approvalId))) return fallback();
          const p = check(plan, params);
          if (p.context.expectedRevision === undefined || (p.decision === "approve") !== Boolean(p.permissionMode)) throw new RacpError("INVALID_ARGUMENT", "plan decision requires a reviewed version and matching mode selection");
          return this.binding.decide(p.approvalId, p.decision, p.permissionMode, p.context.expectedRevision, origin);
        }
        case "turn/steer": {
          const p = check(steer, params);
          if (!p.text.trim() || p.text.trimStart().startsWith("/")) throw new RacpError("CAPABILITY_UNAVAILABLE", "plain steering text required");
          if (Buffer.byteLength(p.text) > c.limits.maxPromptBytes) throw new RacpError("PAYLOAD_TOO_LARGE", "steering text too large");
          return this.host.steerRelay(c.principal, p.sessionId, p.expectedTurnId, p.text);
        }
        case "session/models": { const p = check(Type.Object({sessionId: id, context: readContext}, strict), params); return this.binding.models(p.sessionId); }
        case "session/configure": {
          const {sessionId, context, ...config} = check(configure, params);
          if (!Object.keys(config).length || context.expectedRevision === undefined) throw new RacpError("INVALID_ARGUMENT", "configuration requires a change and revision");
          return this.binding.configure(sessionId, config, context.expectedRevision, verify);
        }
        default: return fallback();
      }
    };
    const key = (params.context as {idempotencyKey?: string} | undefined)?.idempotencyKey;
    if (!key || !["turn/start", "turn/steer", "session/configure", "approval/respond", "input/respond"].includes(method)) return operation();
    const identity = JSON.stringify([origin.enrollment, origin.deviceId, session, key]);
    const hash = createHash("sha256").update(JSON.stringify(ordered([method, { ...params, context: { ...(params.context as object), requestId: undefined, traceparent: undefined } }]))).digest("hex");
    const previous = this.mutations.get(identity);
    if (previous) {
      if (hash !== previous.hash) throw new RacpError("IDEMPOTENCY_CONFLICT", "mutation key reused with different content");
      const accepted = await previous.promise;
      return (method === "input/respond" || method === "approval/respond") && accepted && typeof accepted === "object" ? { ...accepted, alreadyResolved: true } : accepted;
    }
    if (this.mutations.size >= 4096) {
      const completed = [...this.mutations].find(([, entry]) => entry.done);
      if (!completed) throw new RacpError("RATE_LIMITED", "too many pending mutations");
      this.mutations.delete(completed[0]);
    }
    const entry = { hash, promise: operation(), done: false };
    this.mutations.set(identity, entry);
    try { return await entry.promise; } finally { entry.done = true; }
  }
}

export function boundMobileEvent<T extends {payload: unknown}>(event: T, budget: number) {
  const p = event.payload as {itemId?: string; historyItemId?: string; itemType?: string; truncated?: boolean; event?: {type?: string}} | null;
  if (!p || (size(event) <= budget && !p.truncated)) return event;
  return { ...event, payload: { truncated: true, itemId: p.historyItemId ?? p.itemId,
    ...(p.historyItemId ? { liveItemId: p.itemId } : {}), itemType: p.itemType, event: {type: p.event?.type} } };
}

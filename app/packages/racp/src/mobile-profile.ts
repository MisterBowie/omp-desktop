import { RacpError, type AgentHost, type EventDraft, type Principal, type SessionSummary, type RelayOrigin } from "@pi-desktop/agent-host";
import { rolesAllowOperation, type RacpItemSummary, type RacpPendingPlan, type RacpOperation, type RacpPermissionMode, type RacpRole } from "@pi-desktop/shared";

export type MobileGrant = { roles: RacpRole[]; sessionIds: string[]; allOmpSessions?: true; scopeVersion?: string };
export type HistorySelector = { beforeItemId?: string; itemId?: string; limit?: number };
export type MobileConfig = { mode?: string; providerId?: string; modelId?: string; thinkingLevel?: string };
export type MobileBinding = {
  exchange(hash: string, label: string): { deviceId: string; deviceToken: string; roles: RacpRole[] } | null;
  grant(principal: Principal): MobileGrant | undefined;
  sessionAvailable(id: string): Promise<boolean>;
  ceiling(): RacpPermissionMode;
  history(id: string, selector: HistorySelector, budget: number): Promise<{items: RacpItemSummary[]; hasMore: boolean; replacedLiveMessageIds?: string[]}>;
  children(id: string, cursor: string | undefined, limit: number, budget: number): Promise<unknown>;
  read(id: string, child: string, cursor: string | undefined, limit: number, budget: number): Promise<unknown>;
  models(id: string): Promise<unknown>;
  configure(id: string, config: MobileConfig, revision: number, verify: () => void): Promise<unknown>;
  planOwner(id: string): string | undefined;
  pending(id: string, origin: RelayOrigin, budget: number, cursor?: string, metadataOnly?: boolean): Promise<{plans: RacpPendingPlan[]; revision: number}>;
  decide(id: string, decision: "approve" | "reject", mode: RacpPermissionMode | undefined, revision: number, origin: RelayOrigin): Promise<unknown>;
};
const methods = new Set<string>([
  "connection/initialize", "connection/ping", "session/list", "session/get", "session/attach", "session/history",
  "events/subscribe", "events/ack", "events/unsubscribe", "turn/get", "turn/start", "turn/stop", "turn/steer",
  "turn/interrupt", "approval/respond", "input/respond", "session/models", "session/configure", "plan/pending", "subagent/list", "subagent/read",
]);
export function includesMobileSession(grant: MobileGrant, sessionId: string) {
  return grant.allOmpSessions === true || grant.sessionIds.includes(sessionId);
}
export function requireMobileGrant(binding: MobileBinding, principal: Principal) {
  const grant = binding.grant(principal);
  if (!grant || !principal.relay) throw new RacpError("UNAUTHORIZED", "device is unavailable");
  return grant;
}
export async function authorizeMobile(binding: MobileBinding, principal: Principal, host: AgentHost, method: string, params: Record<string, unknown>) {
  const grant = requireMobileGrant(binding, principal);
  if (!methods.has(method)) {
    if (method === "connection/pair") throw new RacpError("FORBIDDEN", "a pairing credential is required");
    throw new RacpError("METHOD_NOT_FOUND", "unknown mobile operation");
  }
  if (!rolesAllowOperation(grant.roles, method as RacpOperation)) throw new RacpError("FORBIDDEN", "device role cannot perform operation");
  let sessionId = params.sessionId;
  if (["turn/get", "turn/stop", "turn/interrupt"].includes(method)) sessionId = host.getTurn(String(params.turnId)).sessionId;
  if (method === "approval/respond") {
    const id = String(params.approvalId);
    const plan = binding.planOwner(id);
    if (plan || params.kind === "plan") {
      if (!plan) throw new RacpError("APPROVAL_STALE", "plan unavailable");
      sessionId = plan;
    } else {
      const owner = host.approvals.owner(id);
      if (owner?.kind !== "tool" || (params.decision !== "deny" && params.decision !== "allow-once") || "permissionMode" in params || (params.kind !== undefined && params.kind !== "tool")) {
        throw new RacpError("CAPABILITY_UNAVAILABLE", "single tool decisions only");
      }
      sessionId = owner.sessionId;
    }
  }
  if (method === "input/respond") sessionId = host.inputOwner(String(params.inputId));
  if (method === "session/attach" && typeof params.role === "string" && !grant.roles.includes("owner") && !grant.roles.some(role => role === params.role)) throw new RacpError("FORBIDDEN", "requested role unavailable");
  if (method === "session/configure" && "permissionMode" in params) throw new RacpError("FORBIDDEN", "desktop permission setting");
  if (method === "turn/start") {
    const input = params.input;
    if (!input || typeof input !== "object" || Object.keys(input).some(k => k !== "text")) throw new RacpError("CAPABILITY_UNAVAILABLE", "mobile turns accept text only");
    if (typeof (input as { text?: string }).text === "string" && (input as { text: string }).text.trimStart().startsWith("/")) throw new RacpError("CAPABILITY_UNAVAILABLE", "desktop commands unavailable");
    const key = (params.context as { idempotencyKey?: unknown } | undefined)?.idempotencyKey;
    if (typeof key !== "string" || !key || key.length > 256 || (params.idempotencyKey !== undefined && params.idempotencyKey !== key)) throw new RacpError("INVALID_ARGUMENT", "a mutation key is required");
  }
  if (method.startsWith("connection/") || ["events/ack", "events/unsubscribe", "session/list"].includes(method) ||
    (method === "events/subscribe" && params.scope === "host" && sessionId === undefined)) return;
  if (typeof sessionId !== "string" || !includesMobileSession(grant, sessionId) || !(await binding.sessionAvailable(sessionId))) {
    throw new RacpError("FORBIDDEN", "session is outside the device grant");
  }
  checkScope(binding, principal, method as RacpOperation, sessionId);
  return sessionId;
}
export function checkScope(binding: MobileBinding, principal: Principal, method: RacpOperation, sessionId?: string) {
  const current = requireMobileGrant(binding, principal);
  if ((sessionId && !includesMobileSession(current, sessionId)) || !rolesAllowOperation(current.roles, method)) throw new RacpError("FORBIDDEN", "grant changed");
}
export function mobileSessionList(grant: MobileGrant, sessions: SessionSummary[]) {
  return sessions.filter(s => includesMobileSession(grant, s.id));
}
export function visibleEvent(host: AgentHost, grant: MobileGrant, e: EventDraft): boolean {
  if (!grant.roles.length || !e.sessionId || !includesMobileSession(grant, e.sessionId)) return false;
  const p = (e.payload ?? {}) as { kind?: string; approvalId?: string; event?: {kind?: string; type?: string} };
  if (p.kind === "goal" || p.event?.kind === "goal") return false;
  if (e.scope === "host") return ["session.created", "session.changed", "session.archived"].includes(e.kind);
  if (e.kind === "approval.requested") return p.kind === "tool" || p.kind === "plan";
  if (e.kind === "approval.resolved") return p.kind === "plan" || host.approvals.owner(p.approvalId ?? "")?.kind === "tool";
  return ["input.requested", "input.resolved", "turn.started", "turn.queued", "turn.completed", "turn.failed", "turn.interrupted",
    "turn.canceled", "session.changed", "item.started", "item.completed", "item.delta", "tool.progress", "turn.activity"].includes(e.kind);
}

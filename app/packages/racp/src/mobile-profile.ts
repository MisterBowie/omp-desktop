import { RacpError, type AgentHost, type AttachResult, type Principal, type SessionSummary } from "@pi-desktop/agent-host";
import { rolesAllowOperation, type RacpEventEnvelope, type RacpOperation, type RacpPermissionMode, type RacpRole } from "@pi-desktop/shared";

export type MobileGrant = { roles: RacpRole[]; sessionIds: string[] };
export type MobileBinding = {
  grant(principal: Principal): MobileGrant | undefined;
  sessionAvailable(id: string): Promise<boolean>;
  ceiling(): RacpPermissionMode;
};
const methods = new Set<string>([
  "connection/initialize", "connection/ping", "session/list", "session/get", "session/attach",
  "events/subscribe", "events/ack", "events/unsubscribe", "turn/get", "turn/start", "turn/stop",
  "turn/interrupt", "approval/respond", "input/respond",
]);
const later = new Set(["session/history", "turn/steer", "session/models", "session/configure", "plan/pending", "subagent/list", "subagent/read", "connection/pair"]);
export function requireMobileGrant(binding: MobileBinding, principal: Principal) {
  const grant = binding.grant(principal);
  if (!grant || !principal.relay) throw new RacpError("UNAUTHORIZED", "device is unavailable");
  return grant;
}

export async function authorizeMobile(binding: MobileBinding, principal: Principal, host: AgentHost, method: string, params: Record<string, unknown>) {
  const grant = requireMobileGrant(binding, principal);
  if (!methods.has(method)) {
    if (method === "session/configure" && "permissionMode" in params) throw new RacpError("FORBIDDEN", "desktop permission setting");
    if (later.has(method)) throw new RacpError("CAPABILITY_UNAVAILABLE", "mobile feature unavailable");
    throw new RacpError("METHOD_NOT_FOUND", "unknown mobile operation");
  }
  if (!rolesAllowOperation(grant.roles, method as RacpOperation)) throw new RacpError("FORBIDDEN", "device role cannot perform operation");
  let sessionId = params.sessionId;
  if (method.startsWith("turn/") && method !== "turn/start") sessionId = host.getTurn(String(params.turnId)).sessionId;
  if (method === "approval/respond") {
    const owner = host.approvals.owner(String(params.approvalId));
    if (owner?.kind !== "tool" || (params.decision !== "deny" && params.decision !== "allow-once") || "permissionMode" in params) {
      throw new RacpError("CAPABILITY_UNAVAILABLE", "only single tool decisions are available");
    }
    sessionId = owner.sessionId;
  }
  if (method === "input/respond") sessionId = host.inputOwner(String(params.inputId));
  if (method === "events/subscribe" && params.scope !== "session") throw new RacpError("CAPABILITY_UNAVAILABLE", "host event view unavailable");
  if (method === "turn/start") {
    const input = params.input;
    if (!input || typeof input !== "object" || Object.keys(input).some(k => k !== "text")) throw new RacpError("CAPABILITY_UNAVAILABLE", "mobile turns accept text only");
    if (typeof (input as { text?: string }).text === "string" && (input as { text: string }).text.trimStart().startsWith("/")) throw new RacpError("CAPABILITY_UNAVAILABLE", "desktop commands unavailable");
    const key = (params.context as { idempotencyKey?: unknown } | undefined)?.idempotencyKey;
    if (typeof key !== "string" || !key || key.length > 256 || (params.idempotencyKey !== undefined && params.idempotencyKey !== key)) throw new RacpError("INVALID_ARGUMENT", "a mutation key is required");
  }
  if (method.startsWith("connection/") || ["events/ack", "events/unsubscribe", "session/list"].includes(method)) return;
  if (typeof sessionId !== "string" || !grant.sessionIds.includes(sessionId) || !(await binding.sessionAvailable(sessionId))) {
    throw new RacpError("FORBIDDEN", "session is outside the device grant");
  }
  const current = requireMobileGrant(binding, principal);
  if (!current.sessionIds.includes(sessionId) || !rolesAllowOperation(current.roles, method as RacpOperation)) throw new RacpError("FORBIDDEN", "grant changed");
}

export function mobileSessionList(grant: MobileGrant, sessions: SessionSummary[]) {
  return sessions.filter(s => grant.sessionIds.includes(s.id));
}
export function mobileAttach(result: AttachResult): AttachResult {
  const snapshot = result.snapshot;
  if (snapshot) {
    snapshot.pendingApprovals = snapshot.pendingApprovals.filter(request => request.kind === "tool");
    // The mobile-native transcript and filtered replay view are delivered in MR3b.
    snapshot.items = [];
    snapshot.activeItems = [];
    snapshot.hasMoreHistory = false;
  }
  return result;
}
export function mobileEvent(binding: MobileBinding, principal: Principal, host: AgentHost, e: RacpEventEnvelope): boolean {
  const grant = binding.grant(principal);
  if (!grant?.roles.length || !e.sessionId || !grant.sessionIds.includes(e.sessionId)) return false;
  if (e.kind === "approval.requested") return (e.payload as { kind?: string }).kind === "tool";
  if (e.kind === "approval.resolved") return host.approvals.owner((e.payload as { approvalId: string }).approvalId)?.kind === "tool";
  return ["input.requested", "input.resolved", "turn.started", "turn.queued", "turn.completed", "turn.failed", "turn.interrupted", "turn.canceled"].includes(e.kind);
}

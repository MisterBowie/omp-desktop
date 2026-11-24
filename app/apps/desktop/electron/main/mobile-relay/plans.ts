import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { RacpError, type AgentHost, type RelayOrigin } from "@pi-desktop/agent-host";
import { narrowerPermissionMode, isGlobalPermissionMode, type PlanProposal, type PlanResolveRequest,
  type PlanResolutionResult, type RacpPermissionMode } from "@pi-desktop/shared";
import type { HostRpc } from "@pi-desktop/host-runtime";
import { digest, readJson, writeJson } from "./storage";

export type PlanBound = { origin: RelayOrigin; mode: RacpPermissionMode; role: "controller" | "approver" };
type Check = (bound: PlanBound, sessionId: string) => RacpPermissionMode;
type BodyCursor = { sessionId: string; id: string; version: number; offset: number };
type ExpiryNotice = { sessionId: string; proposalId: string; kind: "plan"; state: string; proposal: PlanProposal };
type Resolution = PlanResolveRequest & { relayOrigin?: RelayOrigin };

export class MobilePlans {
  private readonly directory: string;
  private readonly proposals = new Map<string, PlanProposal>();
  private readonly cursors = new Map<string, BodyCursor>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  agentHost?: AgentHost;

  private readonly host: () => HostRpc;
  private readonly check: Check;
  private readonly onExpiry?: (event: ExpiryNotice) => void;

  constructor(dataDir: string, host: () => HostRpc, check: Check, onExpiry?: (event: ExpiryNotice) => void) {
    this.onExpiry = onExpiry;
    this.host = host;
    this.check = check;
    this.directory = join(dataDir, "mobile-relay", "plan-policy");
  }

  private path(key: string[]) { return join(this.directory, digest(JSON.stringify(key)) + ".json"); }
  private read(key: string[]): PlanBound[] {
    const value = readJson<PlanBound[]>(this.path(key));
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some(b => !b.origin?.deviceId || !b.origin.enrollment ||
      !isGlobalPermissionMode(b.mode) || !["controller", "approver"].includes(b.role))) throw new RacpError("FORBIDDEN", "invalid stored plan policy");
    return value;
  }
  private save(key: string[], bounds: PlanBound[]) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    writeJson(this.path(key), bounds);
  }
  submission(sessionId: string, turnId: string, toolCallId: string, bounds: PlanBound[]) {
    this.save(["submit", sessionId, turnId, toolCallId], bounds);
  }
  private submitted(p: PlanProposal) { return this.read(["submit", p.sessionId, p.turnId, p.toolCallId]); }
  private max(bounds: PlanBound[], sessionId: string, initial: RacpPermissionMode) {
    return bounds.reduce((mode, b) => narrowerPermissionMode(mode, narrowerPermissionMode(b.mode, this.check(b, sessionId))), initial);
  }
  execution(sessionId: string, proposalId: string, selected: RacpPermissionMode) {
    const bounds = this.read(["execute", sessionId, proposalId]);
    if (!bounds.length) return {};
    const recheckCeiling = async () => this.max(bounds, sessionId, selected);
    return { permissionMode: this.max(bounds, sessionId, selected), recheckCeiling, planBounds: bounds,
      recordPlan: (turn: string, call: string, next: PlanBound[]) => this.submission(sessionId, turn, call, next) };
  }
  owner(id: string) { return this.proposals.get(id)?.sessionId; }
  changed(p?: PlanProposal) {
    if (!p || p.kind !== "plan") return;
    const prior = this.proposals.get(p.id);
    if (prior && (prior.version > p.version || (prior.status === p.status && prior.version === p.version && prior.expiresAt === p.expiresAt))) return;
    if (prior && prior.status !== "pending") return;
    // Keep only owner identity and terminal metadata. Each body page rereads the durable proposal.
    this.proposals.set(p.id, { ...p, markdown: "", plan: "" });
    clearTimeout(this.timers.get(p.id));
    this.timers.delete(p.id);
    if (p.status === "pending" && p.expiresAt) {
      const timer = setTimeout(() => { void this.pending(p.sessionId).catch(() => {}); }, Math.max(1, Date.parse(p.expiresAt) - Date.now() + 1));
      timer.unref();
      this.timers.set(p.id, timer);
    }
    const card = this.card(p);
    const payload = p.status === "pending" ? card : this.outcome(p);
    this.agentHost?.hub.publish({ scope: "session", sessionId: p.sessionId, turnId: p.turnId, revision: p.version,
      kind: p.status === "pending" ? "approval.requested" : "approval.resolved", payload });
    for (const scope of ["session", "host"] as const) this.agentHost?.hub.publish({ scope, sessionId: p.sessionId, revision: p.version,
      kind: "session.changed", payload: { sessionId: p.sessionId, proposalId: p.id, version: p.version, status: p.status } });
  }
  private card(p: PlanProposal) {
    return { kind: "plan" as const, id: p.id, approvalId: p.id, proposalId: p.id, sessionId: p.sessionId, turnId: p.turnId,
      toolCallId: p.toolCallId, version: p.version, revision: p.version, title: p.title, question: p.question, expiresAt: p.expiresAt };
  }
  private outcome(p: PlanProposal) {
    return { kind: "plan", approvalId: p.id, version: p.version, revision: p.version,
      status: p.status === "expired" ? "expired" : p.status === "interrupted" ? "canceled" : "resolved",
      ...(p.action ? { decision: p.action } : {}), ...(p.targetPermissionMode ? { permissionMode: p.targetPermissionMode } : {}) };
  }
  async pending(sessionId: string) {
    const { plans, state } = await this.host().call<{plans: PlanProposal[]; state: string}>("plans.pending", { sessionId });
    const rows = plans.filter(p => p.sessionId === sessionId && p.kind === "plan" && p.status === "pending");
    for (const row of rows) this.changed(row);
    for (const p of this.proposals.values()) {
      if (p.sessionId === sessionId && p.status === "pending" && p.expiresAt && Date.parse(p.expiresAt) <= Date.now() &&
        !rows.some(row => row.id === p.id)) {
        const expired = { ...p, status: "expired" as const, version: p.version + 1 };
        this.changed(expired);
        this.onExpiry?.({sessionId, proposalId: p.id, kind: "plan", state, proposal: expired});
      }
    }
    return rows;
  }
  private async sessionMode(sessionId: string) {
    const { session } = await this.host().call<{session?: {permissionMode?: string}}>("session.get", { id: sessionId, messageLimit: 1 });
    return isGlobalPermissionMode(session?.permissionMode) ? session.permissionMode : "ask";
  }
  async page(sessionId: string, ceiling: RacpPermissionMode, budget: number, token?: string, metadataOnly = false) {
    const rows = await this.pending(sessionId);
    const bookmark = token ? this.cursors.get(token) : undefined;
    if (token && (!bookmark || bookmark.sessionId !== sessionId || !rows.some(p => p.id === bookmark.id && p.version === bookmark.version))) {
      throw new RacpError("CURSOR_EXPIRED", "the reviewed plan version has changed");
    }
    const sessionMode = await this.sessionMode(sessionId);
    const plans = rows.map(p => {
      let maximum: RacpPermissionMode | undefined;
      try { maximum = this.max(this.submitted(p), sessionId, narrowerPermissionMode(sessionMode, ceiling)); }
      catch (error) { if (!(error instanceof RacpError && error.code === "FORBIDDEN")) throw error; }
      const card = { ...this.card(p), allowedPermissionModes: (["ask", "accept-edits", "auto"] as const).filter(m => maximum && narrowerPermissionMode(m, maximum) === m) };
      if (metadataOnly) return card;
      const body = Buffer.from(p.markdown, "utf8");
      const bodyOffset = bookmark?.offset ?? 0;
      const sha256 = createHash("sha256").update(body).digest("hex");
      // JSON escape expansion is measured on the actual response. Advance only over whole Unicode scalars.
      const shell = { ...card, bodyOffset, sha256, markdown: "", nextBodyCursor: randomUUID() };
      let room = budget - Buffer.byteLength(JSON.stringify(shell)) - 64;
      let offset = bodyOffset;
      for (const ch of body.toString("utf8", bodyOffset)) {
        const cost = Buffer.byteLength(JSON.stringify(ch)) - 2;
        if (cost > room) break;
        room -= cost;
        offset += Buffer.byteLength(ch);
      }
      if (offset === bodyOffset && offset < body.length) throw new RacpError("PAYLOAD_TOO_LARGE", "plan identity exceeds receive budget");
      const markdown = body.toString("utf8", bodyOffset, offset);
      if (offset === body.length) return { ...card, bodyOffset, markdown, sha256 };
      const nextBodyCursor = shell.nextBodyCursor;
      this.cursors.set(nextBodyCursor, { sessionId, id: p.id, version: p.version, offset });
      if (this.cursors.size > 4096) this.cursors.delete(this.cursors.keys().next().value!);
      return { ...card, bodyOffset, markdown, sha256, nextBodyCursor };
    });
    return { plans, revision: Math.max(0, ...rows.map(p => p.version)) };
  }

  /** Serialize desktop and relay decisions around the host's versioned transaction and policy intent. */
  async resolve(req: Resolution, commit: () => Promise<PlanResolutionResult>) {
    const prior = this.locks.get(req.proposalId);
    const work = (prior ?? Promise.resolve()).catch(() => {}).then(async () => {
      const rows = await this.pending(req.sessionId);
      if (req.relayOrigin) this.check({origin: req.relayOrigin, mode: "ask", role: "approver"}, req.sessionId);
      const p = rows.find(row => row.id === req.proposalId);
      if (!p) {
        const settled = this.proposals.get(req.proposalId);
        if (settled?.sessionId === req.sessionId && settled.status !== "pending") {
          if (settled.status === "expired") throw new RacpError("APPROVAL_EXPIRED", "plan expired");
          return { ok: true, state: settled.action === "approve" ? "inactive" : "planning", proposal: settled, action: settled.action, alreadyResolved: true };
        }
        if (req.relayOrigin) throw new RacpError("APPROVAL_STALE", "plan no longer pending");
        return commit();
      }
      if (req.turnId !== p.turnId || req.toolCallId !== p.toolCallId || (req.version !== undefined && p.version !== req.version)) {
        throw new RacpError("APPROVAL_STALE", "the displayed proposal is stale");
      }
      const mode = req.targetPermissionMode;
      if (req.action === "approve" && mode) {
        const bounds = this.submitted(p);
        if (req.relayOrigin) bounds.push({ origin: req.relayOrigin, mode, role: "approver" });
        if (bounds.length) {
          const cap = this.max(bounds, req.sessionId, await this.sessionMode(req.sessionId));
          if (narrowerPermissionMode(cap, mode) !== mode) throw new RacpError("FORBIDDEN", "permission mode exceeds the plan ceiling");
        }
        const key = ["execute", req.sessionId, p.id];
        if (bounds.length || this.read(key).length) this.save(key, bounds);
      }
      const result = await commit();
      this.changed(result.proposal);
      return result;
    });
    this.locks.set(req.proposalId, work);
    try { return await work; } finally { if (this.locks.get(req.proposalId) === work) this.locks.delete(req.proposalId); }
  }

  decision(id: string, version: number) {
    const p = this.proposals.get(id);
    if (!p) throw new RacpError("APPROVAL_STALE", "the plan is unavailable");
    if (p.status === "expired") throw new RacpError("APPROVAL_EXPIRED", "plan expired");
    if (p.status !== "pending") return { settled: { ...this.outcome(p), alreadyResolved: true }, proposal: p };
    if (p.version !== version) throw new RacpError("APPROVAL_STALE", "the reviewed plan version has changed");
    return { proposal: p };
  }
  result(p: PlanProposal) { return this.outcome(p); }
  close() { for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); }
}

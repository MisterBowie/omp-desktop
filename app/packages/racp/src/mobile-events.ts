import { randomUUID } from "node:crypto";
import { EventHub, RacpError, type AgentHost, type EventDraft, type Principal } from "@pi-desktop/agent-host";
import type { RacpLimits } from "@pi-desktop/shared";
import { requireMobileGrant, visibleEvent, type MobileBinding, type MobileGrant } from "./mobile-profile.js";

const signature = (grant: MobileGrant) =>
  JSON.stringify([grant.scopeVersion, grant.allOmpSessions, [...grant.roles].sort(), [...grant.sessionIds].sort()]);
type View = { principal: Principal; signature: string; visible: MobileGrant; hub: EventHub; engines: Map<string, boolean>; pending?: Promise<void>; queued: number };

export class MobileEvents {
  private readonly views = new Map<string, View>();
  private readonly detach: () => void;
  constructor(private readonly binding: MobileBinding, host: AgentHost, private readonly limits: RacpLimits) {
    this.detach = host.hub.observe(draft => {
      for (const [id, view] of this.views) {
        try {
          const grant = binding.grant(view.principal);
          if (grant && signature(grant) === view.signature) {
            if (visibleEvent(host, view.visible, draft)) this.publish(id, view, draft);
            continue;
          }
        } catch { /* A grant or transport failure closes only that device's view. */ }
        this.invalidate(id, view);
      }
    });
  }

  /** A session's engine is immutable. Resolve a newly observed session before
   * sequencing its first event, keeping later drafts behind that same check. */
  private publish(id: string, view: View, draft: EventDraft) {
    const sessionId = draft.sessionId!;
    if (!view.visible.allOmpSessions || (!view.pending && view.engines.has(sessionId))) {
      if (!view.visible.allOmpSessions || view.engines.get(sessionId)) this.deliver(view, draft);
      return;
    }
    if (++view.queued > this.limits.replayWindowEvents) { this.invalidate(id, view); return; }
    const pending = (view.pending ?? Promise.resolve()).then(async () => {
      if (this.views.get(id) !== view) return;
      if (!view.engines.has(sessionId)) view.engines.set(sessionId, await this.binding.sessionAvailable(sessionId));
      const grant = this.binding.grant(view.principal);
      if (this.views.get(id) !== view) return;
      if (!grant || signature(grant) !== view.signature) { this.invalidate(id, view); return; }
      if (view.engines.get(sessionId)) this.deliver(view, draft);
    }).catch(() => {
      if (this.views.get(id) === view) this.invalidate(id, view);
    }).finally(() => {
      view.queued--;
      if (view.pending === pending) view.pending = undefined;
    });
    view.pending = pending;
  }

  private deliver(view: View, draft: EventDraft) {
    view.hub.publish(draft);
    // Queue and waiter changes can occur without a desktop metadata edit or a new runtime status.
    if (draft.scope === "session" && ["turn.queued", "turn.started", "turn.canceled", "approval.requested",
      "approval.resolved", "input.requested", "input.resolved"].includes(draft.kind)) {
      view.hub.publish({scope: "host", sessionId: draft.sessionId, revision: draft.revision,
        kind: "session.changed", payload: {sessionId: draft.sessionId}});
    }
  }

  forgetDevice(deviceId: string) {
    for (const [id, view] of this.views) if (view.principal.relay?.deviceId === deviceId) this.invalidate(id, view);
  }

  async get(principal: Principal): Promise<EventHub> {
    const current = requireMobileGrant(this.binding, principal);
    const id = JSON.stringify(principal.relay);
    const key = signature(current);
    const cached = this.views.get(id);
    if (cached?.signature === key) {
      if (cached.pending) {
        await cached.pending;
        if (this.views.get(id) !== cached) throw new RacpError("CURSOR_EXPIRED", "the authorized mobile view changed");
      }
      return cached.hub;
    }
    if (cached) this.invalidate(id, cached);
    const eligible = await Promise.all(current.sessionIds.map(async sessionId =>
      await this.binding.sessionAvailable(sessionId) ? sessionId : undefined));
    if (signature(requireMobileGrant(this.binding, principal)) !== key) {
      throw new RacpError("CONFLICT", "device scope changed while opening the view", { retriable: true });
    }
    const concurrent = this.views.get(id);
    if (concurrent?.signature === key) return concurrent.hub;
    const hub = new EventHub({ clock: { now: Date.now }, ids: { next: prefix => prefix + "_" + randomUUID() }, limits: this.limits });
    const visible = { ...current, sessionIds: eligible.filter((s): s is string => s !== undefined) };
    this.views.set(id, { principal, signature: key, visible, hub, engines: new Map(), queued: 0 });
    return hub;
  }

  private invalidate(id: string, view: View) {
    this.views.delete(id);
    view.hub.close(new RacpError("CURSOR_EXPIRED", "the authorized mobile view changed"));
  }

  close() {
    this.detach();
    for (const [id, view] of this.views) this.invalidate(id, view);
  }
}

import { randomUUID } from "node:crypto";
import { EventHub, RacpError, type AgentHost, type Principal } from "@pi-desktop/agent-host";
import type { RacpLimits } from "@pi-desktop/shared";
import { requireMobileGrant, visibleEvent, type MobileBinding, type MobileGrant } from "./mobile-profile.js";

const signature = (grant: MobileGrant) =>
  JSON.stringify([grant.scopeVersion, [...grant.roles].sort(), [...grant.sessionIds].sort()]);
type View = { principal: Principal; signature: string; visible: MobileGrant; hub: EventHub };

export class MobileEvents {
  private readonly views = new Map<string, View>();
  private readonly detach: () => void;
  constructor(private readonly binding: MobileBinding, host: AgentHost, private readonly limits: RacpLimits) {
    this.detach = host.hub.observe(draft => {
      for (const [id, view] of this.views) {
        try {
          const grant = binding.grant(view.principal);
          if (grant && signature(grant) === view.signature) {
            if (visibleEvent(host, view.visible, draft)) view.hub.publish(draft);
            continue;
          }
        } catch { /* A grant or transport failure closes only that device's view. */ }
        this.invalidate(id, view);
      }
    });
  }

  async get(principal: Principal): Promise<EventHub> {
    const current = requireMobileGrant(this.binding, principal);
    const id = JSON.stringify(principal.relay);
    const key = signature(current);
    const cached = this.views.get(id);
    if (cached?.signature === key) return cached.hub;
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
    this.views.set(id, { principal, signature: key, visible, hub });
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

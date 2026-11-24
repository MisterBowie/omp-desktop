import { RacpError, type AgentHost } from "@pi-desktop/agent-host";
import { toSessionSummary, type HostRpc, type HostSessionRecord } from "@pi-desktop/host-runtime";
import type { MobileConfig } from "@pi-desktop/racp";
import { IPC, planGoalCursorRefusal, SESSION_THINKING_LEVELS } from "@pi-desktop/shared";
import type { RuntimeProvider } from "../runtime/provider-catalog";
import { fingerprint, type DesktopInvoke } from "./transcripts";

export function createMobileModels(invoke: DesktopInvoke, host: () => HostRpc, agent: AgentHost) {
  const session = async (id: string) => {
    const result = await host().call<{ session?: HostSessionRecord & MobileConfig }>("session.get", { id, messageLimit: 1 });
    if (!result.session) throw new RacpError("NOT_FOUND", "session unavailable");
    return result.session;
  };
  async function models(id: string) {
    const [row, catalog] = await Promise.all([session(id), invoke(IPC.invoke.providersList, []) as Promise<{providers: RuntimeProvider[]}>]);
    const options = catalog.providers.filter(p => p.enabled !== false).flatMap(p => {
      const bindings = p.models?.length ? p.models : [{ id: p.defaultModelId || p.modelId || "", alias: undefined, thinkingLevels: [] }];
      return bindings.filter(m => m.id).map(m => ({
        providerId: p.id, providerLabel: p.name, modelId: m.id, label: m.alias || m.id,
        thinkingLevels: ["omit", ...new Set(["off", ...(m.thinkingLevels ?? []).filter(level => SESSION_THINKING_LEVELS.includes(level))])],
      }));
    });
    const selected = options.find(o => o.providerId === row.providerId && o.modelId === row.modelId);
    const current = { mode: row.mode, providerId: row.providerId ?? null, modelId: row.modelId ?? null,
      providerLabel: selected?.providerLabel ?? row.providerId, label: selected?.label ?? row.modelId, thinkingLevel: row.thinkingLevel ?? "off" };
    const view = { current, options, allowedModes: ["agent", "plan"].filter(mode => !planGoalCursorRefusal(mode, current.providerId)) };
    return { ...view, revision: parseInt(fingerprint([id, view, row.updatedAt]).slice(0, 12), 16) };
  }
  async function configure(id: string, config: MobileConfig, revision: number, verify: () => void) {
    const guard = async () => {
      const view = await models(id);
      if (view.revision !== revision) throw new RacpError("CONFLICT", "model view changed");
      const summary = agent.describeSession(toSessionSummary(await session(id)));
      if (summary.activeTurnId || summary.queuedTurnIds.length) throw new RacpError("FORBIDDEN", "session has active or queued work");
      const { current } = view;
      const provider = config.providerId ?? current.providerId, model = config.modelId ?? current.modelId;
      const option = view.options.find(o => o.providerId === provider && o.modelId === model);
      const mode = config.mode ?? current.mode;
      if (!option || !["agent", "plan"].includes(mode ?? "") || planGoalCursorRefusal(mode, provider) ||
        (config.thinkingLevel !== undefined && !option.thinkingLevels.includes(config.thinkingLevel))) {
        throw new RacpError("CAPABILITY_UNAVAILABLE", "the requested model configuration is unavailable");
      }
      verify();
    };
    await invoke(IPC.invoke.sessionConfigure, [id, config, guard]);
    const summary = toSessionSummary(await session(id));
    const view = await models(id);
    return { session: agent.describeSession(summary), revision: view.revision, models: view };
  }
  return { models, configure };
}

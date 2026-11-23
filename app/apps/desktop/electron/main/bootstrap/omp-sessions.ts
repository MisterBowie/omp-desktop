/** Product composition for OMP sessions; the application entry only supplies services. */
import { session } from "electron";
import { createOmpMemoryService } from "../runtime/omp-memory";
import { createOmpMarketplaceService } from "../runtime/omp-marketplace";
import { ompProxyPolicy } from "../runtime/omp-network-proxy";
import { currentNetworkProxy } from "../network-proxy";
import { createDesktopEngineRuntimeForApp } from "../runtime/engine-runtime";
import { wireOmpSessions, type OmpSessionWiringDeps } from "../runtime/omp-session-wiring";
import { createOmpHostToolAdapter, createHostPlansEndpoints, type OmpHostToolAdapterDeps } from "../runtime/omp-host-tools";
import { createOmpDesktopCapabilities, type OmpDesktopCapabilitiesDeps } from "../runtime/omp-desktop-capabilities";
import { readRelaySettings } from "../mobile-relay/storage";
import { loadBuiltinSkillBody } from "../builtin-skills";
import type { AgentHostBridge } from "../agent-host-bridge";
import type { AgentEventEnvelope } from "@pi-desktop/shared";

type App = Parameters<typeof createDesktopEngineRuntimeForApp>[0]["app"];
type OmpSessionServicesDeps = {
  dataRoot: string;
  app: App;
  host: OmpSessionWiringDeps["host"];
  piRuntimeLive: () => boolean;
  logger: NonNullable<OmpSessionWiringDeps["logger"]>;
  plugins: OmpHostToolAdapterDeps["plugins"] & OmpDesktopCapabilitiesDeps["plugins"] & { drainToasts(): string[] };
  userMcp: OmpHostToolAdapterDeps["userMcp"];
  pluginActiveInProject: OmpHostToolAdapterDeps["pluginActiveInProject"];
  loadUserSkillBody: OmpHostToolAdapterDeps["loadUserSkillBody"];
  activeUserSkills: OmpDesktopCapabilitiesDeps["activeUserSkills"];
  emitAgentEvent: (event: AgentEventEnvelope, options?: { guardPiTurnOwnership?: boolean }) => void;
  emitToast: (message: string) => void;
  getAgentHostBridge: () => AgentHostBridge | null;
  announceTurnEnded: NonNullable<OmpSessionWiringDeps["onTurnEnd"]>;
  settleOmpTurnEnd: NonNullable<OmpSessionWiringDeps["onTurnEnd"]>;
};

export function createOmpSessionServices(deps: OmpSessionServicesDeps) {
  const engineRuntime = createDesktopEngineRuntimeForApp({
    dataRoot: deps.dataRoot, app: deps.app, getHost: deps.host, piRuntimeLive: deps.piRuntimeLive,
  });
  const ompMarketplace = createOmpMarketplaceService({
    dataRoot: deps.dataRoot,
    launcher: () => ({ path: engineRuntime.ompRuntime.launcher, error: engineRuntime.ompRuntime.launcherError }),
    networkProxy: currentNetworkProxy,
    systemProxy: (url) => session.defaultSession.resolveProxy(url),
    log: (level, message, data) => deps.logger.app("runtime", level, message, { data }),
  });
  const { bridge: ompSessions } = wireOmpSessions({
    dataRoot: deps.dataRoot,
    mobileEnabled: () => {
      try { return readRelaySettings(deps.dataRoot) !== null; } catch { return false; }
    },
    marketplacePlugins: () => ompMarketplace.runSnapshot(),
    resolveProxy: (targetUrl) => ompProxyPolicy({
      settings: currentNetworkProxy(),
      targetUrl,
      systemProxy: (url) => session.defaultSession.resolveProxy(url),
      label: "OMP session",
      log: (level, message, data) => deps.logger.app("runtime", level, message, { data }),
    }),
    host: deps.host,
    engineRuntime,
    logger: deps.logger,
    isPackaged: deps.app.isPackaged,
    resourcesPath: process.resourcesPath ?? null,
    appPath: deps.app.getAppPath(),
    // The OMP runner owns its turn fence. Pi's active-turn map cannot validate it.
    emitAgentEvent: (event) => deps.emitAgentEvent(event, { guardPiTurnOwnership: false }),
    hostTools: createOmpHostToolAdapter({
      plugins: deps.plugins,
      userMcp: deps.userMcp,
      pluginActiveInProject: deps.pluginActiveInProject,
      // Host submit/entry endpoints consume the owning run's durable identity.
      plans: createHostPlansEndpoints(deps.host),
      loadBuiltinSkillBody,
      loadUserSkillBody: deps.loadUserSkillBody,
      activeUserSkills: deps.activeUserSkills,
      drainToasts: () => deps.plugins.drainToasts(),
      emitToast: deps.emitToast,
      log: (level, message, data) => deps.logger.app("runtime", level, message, { data }),
    }),
    capabilities: createOmpDesktopCapabilities({
      host: deps.host,
      plugins: deps.plugins,
      pluginActiveInProject: deps.pluginActiveInProject,
      activeUserSkills: deps.activeUserSkills,
      log: deps.logger,
    }),
    onIdle: (sessionId) => deps.getAgentHostBridge()?.agentHost.kick(sessionId),
    onMemoryMaintenanceIdle: () => {
      void deps.host()?.call<{ sessions?: Array<{ id: string }> }>("session.list", {}).then(result => {
        for (const session of result.sessions ?? []) deps.getAgentHostBridge()?.agentHost.kick(session.id);
      }).catch(() => deps.logger.app("runtime", "warn", "memory queue wake failed"));
    },
    onTurnEnd: (info) => {
      deps.announceTurnEnded(info);
      deps.getAgentHostBridge()?.endTurn(info.sessionId, info.turnId,
        info.reason === "completed" ? "completed" : info.reason === "aborted" ? "interrupted" : "failed");
      // OMP owns its native transcript, so Pi's persistence pass cannot settle it.
      deps.settleOmpTurnEnd(info);
    },
  });
  const ompMemory = createOmpMemoryService({
    dataRoot: deps.dataRoot, host: deps.host, sessions: ompSessions,
    createSupervisor: options => engineRuntime.ompRuntime.createSupervisor(options),
  });
  const sessionsWithMemoryShutdown = {
    ...ompSessions,
    dispose: async (reason?: string) => {
      ompMarketplace.dispose();
      let memoryFailed = false;
      try { await ompMemory.dispose(); } catch { memoryFailed = true; }
      const result = await ompSessions.dispose(reason);
      return memoryFailed ? { ok: false, failures: [...result.failures, { sessionId: "omp-memory-service", detail: "memory runtime reclaim incomplete" }] } : result;
    },
  };
  return { engineRuntime, ompSessions: sessionsWithMemoryShutdown, ompMemory, ompMarketplace };
}

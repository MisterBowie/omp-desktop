import { watchFile, unwatchFile } from "node:fs";
import { join } from "node:path";
import { RacpError, type AgentHost, type RelayAuthority, type RelayOrigin } from "@pi-desktop/agent-host";
import { toSessionSummary, type HostRpc, type HostSessionRecord } from "@pi-desktop/host-runtime";
import { includesMobileSession, RacpServer } from "@pi-desktop/racp";
import { createMobileTranscripts, type DesktopInvoke } from "./transcripts";
import { MobilePlans } from "./plans";
import { createMobileModels } from "./models";
import { IPC, isGlobalPermissionMode, isMobileRelayUrl, type MobileRemoteState, type PlanProposal, rolesAllowOperation } from "@pi-desktop/shared";
import { DesktopRelayConnection, type RelayIo } from "./connection";
import { listMobileDevices, MobileDeviceStore, revokeMobileDevice } from "./devices";
import { readRelaySettings, relayPreferences, writeJson, RelayVault, type SecretStorage } from "./storage";

type SessionRow = HostSessionRecord & { engine?: string };
const unavailable = async (): Promise<never> => { throw new RacpError("CAPABILITY_UNAVAILABLE", "mobile feature unavailable"); };

export function createMobileRelayService(options: {
  limits?: Pick<import("@pi-desktop/shared").RacpLimits, "replayWindowEvents">;
  dataDir: string; invoke: DesktopInvoke; getHost(): HostRpc | null; storage: SecretStorage; io?: RelayIo;
  now?: () => number;
  report(): void;
  onPlanExpiry?: ConstructorParameters<typeof MobilePlans>[3];
}) {
  let connection: DesktopRelayConnection | undefined;
  let store: MobileDeviceStore | undefined;
  let activeUrl: string | undefined;
  let closed = false;
  let owner: AgentHost | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const settingsPath = join(options.dataDir, "mobile-relay.json");
  const settings = () => readRelaySettings(options.dataDir);
  const host = () => {
    const h = options.getHost();
    if (!h) throw new RacpError("AGENT_UNAVAILABLE", "host unavailable");
    return h;
  };
  const visible = async (id: string) => {
    const row = (await host().call<{ session?: SessionRow }>("session.get", { id, messageLimit: 1 })).session;
    return row?.engine === "omp";
  };
  function grant(origin?: RelayOrigin) {
    if (!origin || !store || origin.enrollment !== store.enrollment || !activeUrl || settings()?.relayUrl !== activeUrl) return undefined;
    return store.device(origin.deviceId);
  }
  const authorize: RelayAuthority = async (origin, sessionId) => {
    if (!(await visible(sessionId))) throw new RacpError("FORBIDDEN", "session is unavailable");
    const device = grant(origin);
    if (!device || !includesMobileSession(device, sessionId) || !rolesAllowOperation(device.roles, "turn/start")) throw new RacpError("FORBIDDEN", "mobile turn grant unavailable");
    return settings()!.remoteMaxPermissionMode;
  };

  const plans = new MobilePlans(options.dataDir, host, (bound, sessionId) => {
    let device = grant(bound.origin);
    // Startup can drain a durable execution before the outbound relay connection is established.
    const config = settings();
    if (!device && !store && config) {
      const vault = new RelayVault(options.dataDir, options.storage);
      const installation = vault.installation(config.relayUrl);
      if (installation) {
        const persisted = new MobileDeviceStore(options.dataDir, config.relayUrl, installation.serverId, vault.desktopKey().publicKey);
        if (persisted.enrollment === bound.origin.enrollment) device = persisted.device(bound.origin.deviceId);
      }
    }
    if (!device || !includesMobileSession(device, sessionId) || !rolesAllowOperation(device.roles, bound.role === "approver" ? "approval/respond" : "turn/start")) {
      throw new RacpError("FORBIDDEN", "plan device grant unavailable");
    }
    return settings()!.remoteMaxPermissionMode;
  }, options.onPlanExpiry);
  const transcripts = createMobileTranscripts(options.invoke);
  function disconnect() {
    clearTimeout(retry);
    connection?.close();
    connection = store = activeUrl = undefined;
  }
  async function refresh(agentHost: AgentHost) {
    if (closed) return;
    let config;
    try { config = settings(); }
    catch { disconnect(); options.report(); return; }
    if (config?.relayUrl === activeUrl) return;
    disconnect();
    if (!config) return;
    activeUrl = config.relayUrl;
    const url = activeUrl;
    let next: DesktopRelayConnection | undefined;
    try {
      next = new DesktopRelayConnection({
        dataDir: options.dataDir, relayUrl: url, io: options.io, now: options.now, vault: new RelayVault(options.dataDir, options.storage),
        server(devices, authenticator) {
          store = devices;
          return new RacpServer({ agentHost, authenticator, limits: options.limits, hostId: devices.enrollment, serverVersion: "1", serverName: "omp-desktop",
            mobile: { exchange: (hash, label) => store === devices && settings()?.relayUrl === url ? devices.exchange(hash, label) : null,
              grant: p => grant(p.relay), sessionAvailable: visible, ceiling: () => settings()?.remoteMaxPermissionMode ?? "ask",
              ...transcripts, ...createMobileModels(options.invoke, host, agentHost),
              planOwner: id => plans.owner(id),
              pending: (id, _origin, budget, cursor, metadata) => plans.page(id, settings()?.remoteMaxPermissionMode ?? "ask", budget, cursor, metadata),
              async decide(id, decision, mode, revision, relayOrigin) {
                const { proposal, settled } = plans.decision(id, revision);
                if (settled) return settled;
                const result = await options.invoke(IPC.invoke.plansResolve, [{ proposalId: id, sessionId: proposal.sessionId,
                  turnId: proposal.turnId, toolCallId: proposal.toolCallId, version: revision, action: decision,
                  ...(mode ? { targetPermissionMode: mode } : {}), relayOrigin }]) as { proposal: PlanProposal; alreadyResolved?: boolean };
                return { ...plans.result(result.proposal), ...(result.alreadyResolved ? { alreadyResolved: true } : {}) };
              },
            },
            operations: { sessions: {
              async list() {
                const rows = await host().call<{ sessions: SessionRow[] }>("session.list");
                return rows.sessions.filter(s => s.engine === "omp").map(toSessionSummary);
              },
              create: unavailable, configure: unavailable, fork: unavailable, rename: unavailable, delete: unavailable, compact: unavailable,
            } },
            log: level => { if (level === "error") options.report(); },
          });
        },
      });
      connection = next;
      await next.start();
    } catch {
      if (connection !== next || activeUrl !== url || closed) return;
      disconnect();
      options.report();
      retry = setTimeout(() => void refresh(agentHost), 30_000 + Math.random() * 10_000);
    }
  }
  const preferences = () => relayPreferences(options.dataDir);
  function offer() {
    if (!store || !connection?.online || settings()?.relayUrl !== activeUrl) throw Error("relay offline");
    return store.offer();
  }
  return {
    authorize, plans, offer,
    state(): MobileRemoteState {
      return { ...preferences(), online: connection?.online === true, offerId: store?.offerId, devices: listMobileDevices(options.dataDir) };
    },
    async enable(relayUrl: string, consent: boolean) {
      if (consent !== true || !isMobileRelayUrl(relayUrl)) throw Error("relay consent required");
      const previous = preferences();
      if (closed || !owner || previous.enabled) throw Error("relay unavailable");
      writeJson(settingsPath, { ...previous, enabled: true, relayUrl });
      const started = refresh(owner);
      const pending = connection;
      await started;
      if (!pending || connection !== pending) throw Error("relay enrollment unavailable");
      await pending.waitForRegistration();
      if (connection !== pending) throw Error("relay changed");
      return offer();
    },
    disable() {
      writeJson(settingsPath, { ...preferences(), enabled: false });
      disconnect();
    },
    setCeiling(mode: unknown) {
      if (!isGlobalPermissionMode(mode)) throw Error("invalid permission ceiling");
      writeJson(settingsPath, { ...preferences(), remoteMaxPermissionMode: mode });
    },
    async revoke(enrollment: string, deviceId: string) {
      if (!revokeMobileDevice(options.dataDir, enrollment, deviceId, new Date().toISOString())) throw Error("unknown device");
      if (enrollment === store?.enrollment) connection?.disconnectDevice(deviceId);
      await owner?.cancelRelayQueue({ enrollment, deviceId });
    },
    get online() { return connection?.online === true; },
    async start(agentHost: AgentHost) {
      if (closed) return;
      owner = agentHost;
      plans.agentHost = agentHost;
      // Finish interrupted revocations after the broker restores its durable queue.
      for (const device of listMobileDevices(options.dataDir)) {
        if (device.revokedAt) await agentHost.cancelRelayQueue({ enrollment: device.enrollment, deviceId: device.deviceId });
      }
      if (closed) return;
      watchFile(settingsPath, { persistent: false, interval: 1000 }, () => void refresh(agentHost));
      return refresh(agentHost);
    },
    async rotate() { if (!connection) throw Error("relay disabled"); await connection.rotate(); },
    close() { plans.close(); closed = true; unwatchFile(settingsPath); disconnect(); },
  };
}

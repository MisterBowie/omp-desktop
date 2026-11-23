import { watchFile, unwatchFile } from "node:fs";
import { join } from "node:path";
import { RacpError, type AgentHost, type RelayAuthority, type RelayOrigin } from "@pi-desktop/agent-host";
import { toSessionSummary, type HostRpc, type HostSessionRecord } from "@pi-desktop/host-runtime";
import { RacpServer } from "@pi-desktop/racp";
import { rolesAllowOperation } from "@pi-desktop/shared";
import { DesktopRelayConnection, type RelayIo } from "./connection";
import { readRelaySettings, RelayVault, type MobileDeviceStore, type SecretStorage } from "./storage";

type SessionRow = HostSessionRecord & { engine?: string };
const unavailable = async (): Promise<never> => { throw new RacpError("CAPABILITY_UNAVAILABLE", "mobile feature unavailable"); };

export function createMobileRelayService(options: {
  dataDir: string; getHost(): HostRpc | null; storage: SecretStorage; io?: RelayIo;
  report(): void;
}) {
  let connection: DesktopRelayConnection | undefined;
  let store: MobileDeviceStore | undefined;
  let activeUrl: string | undefined;
  let closed = false;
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
    if (!device?.sessionIds.includes(sessionId) || !rolesAllowOperation(device.roles, "turn/start")) throw new RacpError("FORBIDDEN", "mobile turn grant unavailable");
    return settings()!.remoteMaxPermissionMode;
  };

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
    try {
      const next = new DesktopRelayConnection({
        dataDir: options.dataDir, relayUrl: url, io: options.io, vault: new RelayVault(options.dataDir, options.storage),
        server(devices, authenticator) {
          store = devices;
          return new RacpServer({ agentHost, authenticator, hostId: devices.enrollment, serverVersion: "1", serverName: "omp-desktop",
            mobile: { grant: p => grant(p.relay), sessionAvailable: visible, ceiling: () => settings()?.remoteMaxPermissionMode ?? "ask" },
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
      if (activeUrl !== url || closed) return;
      disconnect();
      options.report();
      retry = setTimeout(() => void refresh(agentHost), 30_000 + Math.random() * 10_000);
    }
  }
  return {
    authorize,
    get online() { return connection?.online === true; },
    start(agentHost: AgentHost) {
      watchFile(settingsPath, { persistent: false, interval: 1000 }, () => void refresh(agentHost));
      return refresh(agentHost);
    },
    async rotate() { if (!connection) throw Error("relay disabled"); await connection.rotate(); },
    close() { closed = true; unwatchFile(settingsPath); disconnect(); },
  };
}

import assert from "node:assert/strict";
import { createHash, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import net from "node:net";
import tls from "node:tls";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { register } from "node:module";
import { HostProcess } from "@pi-desktop/host-runtime";
import { ENGINE_ADAPTER_VERSION, IPC } from "@pi-desktop/shared";
import { OmpRuntimeProcess, OmpRuntimeSupervisor, ensureSessionStateDir } from "@pi-desktop/omp-runtime";
import { newDeviceToken, hashToken } from "@pi-desktop/racp";
import { FakeProvider } from "../../../../experiments/omp-bridge/lib/provider.mjs";
import { writeModelsConfig } from "../../../../experiments/omp-bridge/lib/models-config.mjs";
import { openPhone } from "./phone.mjs";

register(new URL("../helpers/ts-import-hooks.mjs", import.meta.url));
const main = path => import(new URL("../../electron/main/" + path + ".ts", import.meta.url));
const { createAgentHostBridge } = await main("agent-host-bridge");
register(new URL("./electron-shell-loader.mjs", import.meta.url));
const { registerSessionIpc } = await main("ipc/session-ipc");
const { buildPlanRuntime } = await import("../helpers/plan-runtime.mjs");
const { registerAgentIpc } = await main("ipc/agent-ipc");
const { createAgentEventFanout } = await main("runtime/agent-event-fanout");
const { createEngineRouter } = await main("runtime/engine-router");
const { createOmpSessionBridge } = await main("runtime/omp-session");
const { createOmpHostTurnLifecycle } = await main("runtime/omp-session-wiring");
const { createOmpHostToolAdapter, createHostPlansEndpoints } = await main("runtime/omp-host-tools");
const { createMobileRelayService } = await main("mobile-relay/service");
const { MobileDeviceStore } = await main("mobile-relay/devices");
const { RelayVault } = await main("mobile-relay/storage");

const appRoot = fileURLToPath(new URL("../../../../", import.meta.url));
export async function until(fn, label, ms = 20000) {
  const end = Date.now() + ms;
  do { const value = await fn(); if (value) return value; await delay(20); } while (Date.now() < end);
  throw Error("timed out waiting for " + label);
}
export const tool = (id, name, args) => ({ text: "fixture", finish: "tool_calls", toolCalls: [{ id, name, args }] });
export const stopped = { text: "fixture complete", finish: "stop" };

export function testStorage() {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    decryptString(data) {
      const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString();
    },
  };
}

export async function fixture({ limits, firstPair = false, desktopOnly = false, now } = {}) {
  const resources = process.env.OMP_E2E_PACKAGED_RESOURCES ?? "/Applications/OMP Desktop.app/Contents/Resources";
  const gate = process.env.OMP_E2E_GATE;
  const tlsKey = process.env.OMP_E2E_TLS_KEY, cert = process.env.NODE_EXTRA_CA_CERTS;
  const port = Number(process.env.OMP_E2E_RELAY_PORT);
  assert.ok(gate && cert && tlsKey && port > 0 && port < 65536, "supply a built candidate gate and a loopback TLS edge");
  const launcher = join(resources, "omp-runtime/omp");
  const provenance = JSON.parse(readFileSync(join(dirname(launcher), "provenance.json")));
  const manifest = JSON.parse(readFileSync(join(appRoot, "patches/oh-my-pi/manifest.json")));
  assert.equal(provenance.fork.commit, manifest.fork.commit);
  assert.equal(createHash("sha256").update(readFileSync(launcher)).digest("hex"), provenance.binary.sha256);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "omp-mr3a-")));
  const project = join(dir, "project"), dataDir = join(dir, "desktop");
  mkdirSync(project); mkdirSync(dataDir);
  const sessionDir = ensureSessionStateDir(dataDir);
  const sockets = new Set();
  let networkAvailable = true;
  let relayConnections = 0;
  const edge = tls.createServer({ key: readFileSync(tlsKey), cert: readFileSync(process.env.OMP_E2E_TLS_CERT ?? cert) }, external => {
    if (!networkAvailable) { external.destroy(); return; }
    relayConnections++;
    const inner = net.connect(port, "127.0.0.1");
    for (const [source, other] of [[external, inner], [inner, external]]) {
      sockets.add(source);
      source.on("error", () => other.destroy());
      source.once("close", () => { sockets.delete(source); other.destroy(); });
      source.pipe(other);
    }
  });
  edge.listen(0, "127.0.0.1");
  await once(edge, "listening");
  const relayUrl = "wss://127.0.0.1:" + edge.address().port + "/ws";
  const configure = (remoteMaxPermissionMode = "ask", enabled = true) =>
    writeFileSync(join(dataDir, "mobile-relay.json"), JSON.stringify({ enabled, relayUrl, remoteMaxPermissionMode }));
  const provider = await FakeProvider.start();
  const host = new HostProcess({ binaryPath: join(resources, "bin/pi-desktop-host-core"), dataDir, onStderr() {} });

  const storage = testStorage(), phones = [], terminal = [], desktop = [], raw = [], errors = [];
  const expiryEvents = [];
  const settings = { native: false, timeout: undefined };
  const handlers = new Map();
  const hooks = new Map();
  const invoke = async (channel, args) => {
    const result = await handlers.get(channel)(...args);
    await hooks.get(channel)?.(result);
    return result;
  };
  const getHost = () => host;
  const logger = { app() {}, flushChild() {} };
  let bridge, broker, relay, route, store, id, plans;
  host.onNotification((method, params) => { if (method === "plans.changed") relay?.plans.changed(params.proposal); });
  const close = async () => {
    for (const phone of phones) { await phone.client.close(); phone.socket.terminate(); }
    relay?.close();
    const result = await bridge?.dispose("fixture closed");
    await host.dispose(); await provider.close();
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => edge.close(resolve));
    rmSync(dir, { force: true, recursive: true });
    if (result) assert.ok(result.ok);
  };
  try {
    await host.handshake();
    const createSession = async title => (await host.call("session.create", { title, engine: "omp", projectPath: project,
      providerId: "m1fake", modelId: "local-model", mode: "agent" })).session.id;
    id = await createSession("mobile fixture");
    await host.call("session.configure", { id, mode: "agent", permissionMode: "auto" });
    const fan = createAgentEventFanout({ isStaleTerminalEvent: () => false, ingest: e => broker.ingest(e), send: e => desktop.push(e) });
    bridge = createOmpSessionBridge({
      createSupervisor(spec) {
        const s = new OmpRuntimeSupervisor({ desktopStateRequired: true, dataRoot: dataDir, launcherPath: launcher,
          expectedRuntimeVersion: provenance.ompVersion, sessionDir, args: ["--model", "m1fake/" + spec.modelId, "--trusted-extension", gate],
          prepareRun(paths) {
            writeModelsConfig(paths.agentDir, { baseUrl: provider.baseUrl, modelId: spec.modelId });
            if (settings.native) writeFileSync(join(paths.agentDir, "config.yml"), "tools:\n  approval:\n    write: prompt\n");
          },
          runtimeFactory: async options => {
            if (settings.timeout) options.env = { ...options.env, OMP_DESKTOP_GATE_TIMEOUT_MS: String(settings.timeout) };
            const runtime = await OmpRuntimeProcess.start(options);
            runtime.onFrame(frame => raw.push(frame));
            return runtime;
          },
        });
        s.setWorkingDirectory(project); return s;
      },
      launcher, isPackaged: false, appPath: appRoot, sessionDir, gateResolver: () => gate, mobileEnabled: () => !desktopOnly,
      sessionPolicy: { policy: async sessionId => {
        const { session } = await host.call("session.get", { id: sessionId });
        return { mode: session.mode, permissionMode: session.permissionMode };
      } },
      hostTools: createOmpHostToolAdapter({ plugins: { getTools: () => [], getSkills: () => [] }, userMcp: { toolsForProject: async () => [] },
        pluginActiveInProject: () => false, plans: createHostPlansEndpoints(getHost) }),
      persistConfig: ({ sessionId, ...fields }) => host.call("session.configure", { id: sessionId, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v != null)) }),
      hostTurns: createOmpHostTurnLifecycle(getHost),
      persistNativeSession: info => host.call("session.bindEngine", { id: info.sessionId, adapterVersion: ENGINE_ADAPTER_VERSION,
        runtimeVersion: info.runtimeVersion, nativeSessionId: info.nativeSessionId, nativeSessionPath: info.nativeSessionPath }),
      emitAgentEvent: e => fan(e, { guardPiTurnOwnership: false }),
      onIdle: sessionId => broker.agentHost.kick(sessionId),
      onTurnEnd: info => { plans?.settleOmpTurnEnd(info); terminal.push(info); broker.endTurn(info.sessionId, info.turnId,
        info.reason === "completed" ? "completed" : info.reason === "aborted" ? "interrupted" : "failed"); },
      logger,
    });
    plans = buildPlanRuntime({ host, bridge, getBroker: () => broker });
    const bind = async () => {
      relay?.close();
      relay = createMobileRelayService({ dataDir, getHost, invoke, storage, limits, now, onPlanExpiry: event => expiryEvents.push(event), report: () => errors.push("relay unavailable") });
      broker = createAgentHostBridge({ invoke, channels: IPC.invoke, getHost, isSessionBusy: sid => bridge.isBusy(sid), relayAuthority: relay.authorize, mobilePlans: relay.plans, log() {} });
      await broker.agentHost.start();
      await relay.start(broker.agentHost);
      if (relay.state().enabled) await until(() => relay.online, "registered desktop control");
    };
    const engineRouter = createEngineRouter({ sessionEngine: async sid => (await host.call("session.get", { id: sid })).session?.engine,
      status: engine => ({ engine, phase: "running", runtimeVersion: provenance.ompVersion, protocolVersion: 2 }) });
    const catalog = { providers: [{ id: "m1fake", name: "Local", baseUrl: provider.baseUrl, secretRef: "fixture-ref",
      apiKey: "fixture-hidden", enabled: true, models: ["local-model", "local-second"].map(id => ({ id, alias: id, thinkingLevels: ["off"] })) }] };
    handlers.set(IPC.invoke.providersList, () => catalog);
    registerSessionIpc({ onSessionMutation: (sid, kind) => broker?.agentHost.sessionMetadataChanged(sid, kind), registrar: { handle: (key, fn) => handlers.set(key, fn) }, getHost, getSidecar: () => null, dataDir,
      activeTurns: new Map(), sessionProjects: new Map(), engineRouter, ompSessions: bridge, logger,
      plugins: { broadcastEvent() {} }, enrichSession: row => row, sessionCapabilityContext: async () => ({ ...catalog, defaults: {} }) });
    registerAgentIpc({ ...plans, registrar: { handle: (key, fn) => handlers.set(key, fn) }, getHost, getSidecar: () => null,
      getAgentHostBridge: () => broker, ompSessions: bridge, logger, engineRouter, dataDir,
      acquireSessionOperation: async () => () => {}, setNotificationViewingSessionId() {}, activeTurns: new Map() });
    await bind();
    assert.ok(!existsSync(join(dataDir, "mobile-relay")), "off by default");
    if (desktopOnly) return {id, host, invoke, provider, terminal, bridge, relay: () => relay, close,
      connectionsOpened: () => relayConnections};
    let code;
    if (firstPair) {
      await assert.rejects(relay.enable(relayUrl, false));
      assert.equal(relayConnections, 0);
      assert.equal(existsSync(join(dataDir, "mobile-relay")), false);
      code = await relay.enable(relayUrl, true);
    } else {
      configure();
      await bind();
    }
    const vault = new RelayVault(dataDir, storage);
    const installation = vault.installation(relayUrl);
    assert.ok(installation, "relay enrollment");
    const desktopKey = vault.desktopKey().publicKey;
    route = { relayUrl, serverId: installation.serverId, desktopKey };
    store = new MobileDeviceStore(dataDir, relayUrl, route.serverId, desktopKey);
    async function issue(roles, sessionIds = [id]) {
      const token = newDeviceToken(), deviceId = "device-" + randomBytes(8).toString("hex");
      await store.saveDevice({ tokenHash: hashToken(token), deviceId, label: "test", roles, sessionIds, createdAt: new Date().toISOString() });
      return { token, deviceId };
    }
    async function phone(credential, options = {}) {
      const p = await openPhone({ ...route, ...credential, ...options });
      phones.push(p);
      return p;
    }
    return { id, dir, project, dataDir, host, bridge, bind, code, liveTlsConnections: () => sockets.size / 2, hooks, expiryEvents, broker: () => broker, relay: () => relay, vault, route, store, settings,
      createSession, configure, issue, phone, invoke, raw, desktop, terminal, provider, errors, close,
      network(available) {
        networkAvailable = available;
        if (!available) for (const socket of sockets) socket.destroy();
      } };
  } catch (error) { await close(); throw error; }
}

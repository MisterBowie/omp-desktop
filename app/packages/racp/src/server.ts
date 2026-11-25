import { randomUUID } from "node:crypto";

import { AgentHost, RacpError, type Principal } from "@pi-desktop/agent-host";
import {
  RACP_DEFAULT_LIMITS,
  RACP_DEFAULT_POLICY,
  RACP_EVENT_NOTIFICATION,
  RACP_INITIALIZED_NOTIFICATION,
  RACP_OPERATIONS,
  RACP_PROTOCOL_VERSION,
  RACP_SUBSCRIPTION_CLOSED_NOTIFICATION,
  RacpInitializeParamsSchema,
  protocolVersionsCompatible,
  rolesAllowOperation,
  type RacpEventEnvelope,
  type RacpInitializeResult,
  type RacpLimits,
  type RacpOperation,
  type RacpPolicy,
  type RacpServerCapabilities,
} from "@pi-desktop/shared";
import * as Value from "typebox/value";

import { MobileOperations, boundMobileEvent } from "./mobile-operations.js";
import { authorizeMobile, checkScope, mobileSessionList, requireMobileGrant, type MobileBinding } from "./mobile-profile.js";
import type { ConnectionAuth, DeviceTokenAuthenticator } from "./auth.js";
import type { RacpHostOperations } from "./host-operations.js";
import {
  encodeFrame,
  errorObjectFrom,
  isNotification,
  isRequest,
  isResponse,
  parseFrame,
  type JsonRpcErrorObject,
  type JsonRpcId,
  type JsonRpcMessage,
} from "./jsonrpc.js";
import { createOperations, type OperationContext, type OperationHandler } from "./operations.js";

/** One accepted transport connection, as the server drives it. */
export interface ServerConnectionTransport {
  send(frame: string): void;
  close(code: number, reason: string): void;
  onMessage(handler: (frame: string, byteLength: number) => void): void;
  onClose(handler: () => void): void;
}

export type RacpServerOptions = {
  agentHost: AgentHost;
  mobile?: MobileBinding;
  operations: RacpHostOperations;
  authenticator: DeviceTokenAuthenticator;
  /** Stable Host identity (D448). */
  hostId: string;
  serverName?: string;
  serverVersion: string;
  limits?: Partial<RacpLimits>;
  policy?: Partial<RacpPolicy>;
  log: (level: "info" | "warn" | "error", message: string, data?: Record<string, unknown>) => void;
  now?: () => number;
  /** Deadline for `connection/initialize` after the socket opened (spec §12). */
  initializeTimeoutMs?: number;
};

type Subscription = { id: string; sessionId?: string; hub?: import("@pi-desktop/agent-host").EventHub };

type ServerRequestWaiter = {
  resolve: (value: unknown) => void;
  reject: (error: RacpError) => void;
  timer: ReturnType<typeof setTimeout>;
};

/** Per-connection state; the server keeps one per accepted socket. */
export class RacpConnection {
  readonly id = `conn_${randomUUID()}`;
  principal: Principal;
  phase: "new" | "replying" | "awaiting-notification" | "ready" = "new";
  get initialized(): boolean { return this.phase === "ready"; }
  receiveLimit?: number;
  readonly subscriptions = new Map<string, Subscription>();
  readonly historyBoundaries = new Map<string, string | null>();
  readonly terminals = new Set<string>();
  private readonly pendingServerRequests = new Map<string, ServerRequestWaiter>();
  private serverRequestCounter = 0;
  private closed = false;

  constructor(
    readonly auth: ConnectionAuth,
    readonly transport: ServerConnectionTransport,
    private readonly server: RacpServer,
  ) {
    this.principal = { ...auth.principal, connectionId: this.id };
  }

  send(message: JsonRpcMessage): void {
    if (this.closed) return;
    try {
      const frame = encodeFrame(message);
      if (this.receiveLimit && Buffer.byteLength(frame) > this.receiveLimit) { this.close(1009, "frame too large"); return; }
      this.transport.send(frame);
    } catch (error) {
      this.server.log("warn", "racp send failed", { connectionId: this.id, error: String(error) });
    }
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  /** A server-initiated request (spec §4.3); resolves with the client's result. */
  request<T = unknown>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    if (this.server.isMobile) return Promise.reject(new RacpError("CAPABILITY_UNAVAILABLE", "mobile server requests unavailable"));
    this.serverRequestCounter += 1;
    const id = `srv_${this.serverRequestCounter}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingServerRequests.delete(id);
        reject(new RacpError("TOOL_FAILED", `client did not answer ${method} in time`));
      }, timeoutMs);
      timer.unref?.();
      this.pendingServerRequests.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  handleResponse(id: JsonRpcId, result: unknown, error: JsonRpcErrorObject | undefined): void {
    const waiter = this.pendingServerRequests.get(String(id));
    if (!waiter) return;
    this.pendingServerRequests.delete(String(id));
    clearTimeout(waiter.timer);
    if (error) waiter.reject(new RacpError(error.data?.code ?? "TOOL_FAILED", error.message));
    else waiter.resolve(result);
  }

  close(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.pendingServerRequests.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new RacpError("AGENT_UNAVAILABLE", "connection closed"));
    }
    this.pendingServerRequests.clear();
    try {
      this.transport.close(code, reason);
    } catch {
      // Already gone.
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }
}

/**
 * The `RACP-WS` server core: connection admission, initialization, request
 * dispatch with role checks from the operation catalog, event fan-out from
 * the Agent Host hub, and connection teardown that releases every
 * subscription and terminal the connection held. Transport framing is
 * injected so the same core runs over `ws` in `pi-host` and over an
 * in-memory pair in tests.
 */
export class RacpServer {
  readonly limits: RacpLimits;
  readonly policy: RacpPolicy;
  readonly capabilities: RacpServerCapabilities;
  private readonly mobileOps?: MobileOperations;
  private readonly connections = new Map<string, RacpConnection>();
  private readonly handlers: Map<RacpOperation, OperationHandler>;
  private readonly now: () => number;
  private closed = false;

  constructor(private readonly options: RacpServerOptions) {
    this.limits = { ...RACP_DEFAULT_LIMITS, ...options.limits };
    this.policy = { ...RACP_DEFAULT_POLICY, ...options.policy };
    this.now = options.now ?? (() => Date.now());
    this.capabilities = {
      eventReplay: true,
      snapshot: true,
      approvals: true,
      inputRequests: true,
      attachments: false,
      serverRequests: true,
      turnQueue: true,
      hostEvents: true,
      history: true,
      remoteHostProfile: true,
      toolRelay: false,
      terminal: Boolean(options.operations.terminal),
      ...(options.mobile ? { mobileRelayProfile: 1, serverRequests: false, remoteHostProfile: false, history: true, hostEvents: true, eventReplay: true, terminal: false } as const : {}),
      notifications: false,
      bindings: ["RACP-WS"],
    };
    this.handlers = createOperations();
    if (options.mobile) this.mobileOps = new MobileOperations(options.mobile, options.agentHost, this.limits);
  }

  get isMobile() { return Boolean(this.options.mobile); }

  get log(): RacpServerOptions["log"] {
    return this.options.log;
  }

  connectionCount(): number {
    return this.connections.size;
  }

  /**
   * Admit one authenticated transport. Returns the connection, or `null`
   * when the Host is at its client limit (the transport is closed with
   * `RATE_LIMITED`).
   */
  accept(auth: ConnectionAuth, transport: ServerConnectionTransport): RacpConnection | null {
    if (this.options.mobile && auth.kind === "device" && !this.options.mobile.grant(auth.principal)) {
      transport.close(4001, "authentication failed");
      return null;
    }
    if (this.closed) {
      transport.close(1001, "server closing");
      return null;
    }
    if (this.connections.size >= this.limits.maxConnectedClients) {
      this.options.log("warn", "racp connection refused: client limit", { limit: this.limits.maxConnectedClients });
      transport.close(1013, "RATE_LIMITED");
      return null;
    }
    const connection = new RacpConnection(auth, transport, this);
    this.connections.set(connection.id, connection);
    const initializeTimer = setTimeout(() => {
      if (!connection.initialized) {
        this.options.log("warn", "racp connection closed: initialize deadline", { connectionId: connection.id });
        connection.close(1002, "PROTOCOL_MISMATCH");
      }
    }, this.options.initializeTimeoutMs ?? 10_000);
    initializeTimer.unref?.();
    transport.onMessage((frame, byteLength) => {
      if (byteLength > this.limits.maxFrameBytes) {
        connection.send({
          jsonrpc: "2.0",
          id: 0,
          error: errorObjectFrom(new RacpError("PAYLOAD_TOO_LARGE", "frame exceeds maxFrameBytes"), this.traceId()),
        });
        return;
      }
      void this.handleFrame(connection, frame);
    });
    transport.onClose(() => {
      clearTimeout(initializeTimer);
      this.release(connection);
    });
    this.options.log("info", "racp connection accepted", {
      connectionId: connection.id,
      subject: auth.principal.subject,
      kind: auth.kind,
    });
    return connection;
  }

  disconnectDevice(deviceId: string): void {
    for (const connection of this.connections.values()) {
      if (connection.auth.kind === "device" && connection.auth.device.deviceId === deviceId) {
        connection.close(4001, "authentication failed");
        this.release(connection);
      }
    }
    this.mobileOps?.events.forgetDevice(deviceId);
  }

  /** Stop accepting and close every connection; running turns are untouched. */
  close(): void {
    this.closed = true;
    this.mobileOps?.events.close();
    for (const connection of [...this.connections.values()]) {
      connection.close(1001, "server closing");
      this.release(connection);
    }
  }

  private traceId(): string {
    return `trace_${randomUUID()}`;
  }

  private release(connection: RacpConnection): void {
    if (!this.connections.delete(connection.id)) return;
    for (const subscription of connection.subscriptions.values()) {
      if (subscription.hub) subscription.hub.unsubscribe(subscription.id);
      else this.options.agentHost.unsubscribe(subscription.id, subscription.sessionId);
    }
    connection.subscriptions.clear();
    for (const terminalId of connection.terminals) {
      this.options.operations.terminal?.detach(terminalId);
    }
    connection.terminals.clear();
    connection.close(1000, "closed");
    this.options.log("info", "racp connection released", { connectionId: connection.id });
  }

  private async handleFrame(connection: RacpConnection, frame: string): Promise<void> {
    const message = parseFrame(frame);
    if (!message) {
      connection.send({
        jsonrpc: "2.0",
        id: 0,
        error: errorObjectFrom(new RacpError("INVALID_ARGUMENT", "frame is not a JSON-RPC 2.0 message"), this.traceId()),
      });
      return;
    }
    if (isResponse(message)) {
      if (this.isMobile) { connection.close(1008, "unexpected response"); return; }
      connection.handleResponse(message.id, message.result, message.error);
      return;
    }
    if (!isRequest(message)) {
      if (this.isMobile && (connection.phase !== "awaiting-notification" || message.method !== RACP_INITIALIZED_NOTIFICATION)) {
        connection.close(1008, "unexpected notification");
        return;
      }
      if (isNotification(message) && message.method === RACP_INITIALIZED_NOTIFICATION) connection.phase = "ready";
      return;
    }
    const traceId = this.traceId();
    try {
      const result = await this.dispatch(connection, message.method, message.params, traceId);
      connection.send({ jsonrpc: "2.0", id: message.id, result });
      if (this.isMobile && message.method === "connection/pair") connection.close(1000, "paired");
      if (this.isMobile && message.method === "connection/initialize") connection.phase = "awaiting-notification";
    } catch (error) {
      if (!(error instanceof RacpError)) {
        this.options.log("error", "racp operation failed", { method: message.method, traceId, error: String(error) });
      }
      connection.send({ jsonrpc: "2.0", id: message.id, error: errorObjectFrom(error, traceId) });
    }
  }

  private async dispatch(connection: RacpConnection, method: string, params: unknown, traceId: string): Promise<unknown> {
    if (method === "connection/initialize") {
      if (connection.phase !== "new") throw new RacpError("CONFLICT", "the connection is already initialized");
      return this.initialize(connection, params);
    }
    if (!connection.initialized) {
      throw new RacpError("PROTOCOL_MISMATCH", "connection/initialize must complete first");
    }
    const mobile = this.options.mobile;
    let session: string | undefined;
    if (mobile && connection.auth.kind === "pairing") {
      if (method !== "connection/pair") throw new RacpError("FORBIDDEN", "only pairing is available");
      const label = (params as { deviceLabel?: unknown } | null)?.deviceLabel;
      if (!params || Object.keys(params).length !== 1 || typeof label !== "string" || !label.trim() ||
          [...label].length > 80 || /[\u0000-\u001f\u007f-\u009f]/u.test(label)) {
        throw new RacpError("INVALID_ARGUMENT", "invalid device label");
      }
      const paired = mobile.exchange(connection.auth.tokenHash, label.trim());
      if (!paired) throw new RacpError("PAIRING_FAILED", "offer unavailable");
      return paired;
    }
    if (mobile) {
      if (params != null && (typeof params !== "object" || Array.isArray(params))) {
        throw new RacpError("INVALID_ARGUMENT", "mobile operation parameters must be an object");
      }
      session = await authorizeMobile(mobile, connection.principal, this.options.agentHost, method, (params ?? {}) as Record<string, unknown>);
      if (connection.isClosed) throw new RacpError("HOST_DISCONNECTED", "connection closed");
      if (method === "session/list") {
        for (let attempt = 0; attempt < 5; attempt++) {
          const hub = await this.mobileOps!.events.get(connection.principal);
          const fence = hub.hostStream().cursor();
          const summaries = await this.options.operations.sessions.list();
          if (await this.mobileOps!.events.get(connection.principal) !== hub || hub.hostStream().lastSequence !== fence.sequence) continue;
          const visible = mobileSessionList(requireMobileGrant(mobile, connection.principal), summaries);
          return { sessions: visible.map(s => this.options.agentHost.describeSession(s)), cursor: fence };
        }
        throw new RacpError("CONFLICT", "session list changed during recovery", { retriable: true });
      }
    }
    if (!(method in RACP_OPERATIONS)) throw new RacpError("METHOD_NOT_FOUND", `unknown operation ${method}`);
    const operation = method as RacpOperation;
    const handler = this.handlers.get(operation);
    if (!handler && !mobile) throw new RacpError("METHOD_NOT_FOUND", `unknown operation ${method}`);
    if (!rolesAllowOperation(connection.principal.roles, operation)) {
      throw new RacpError("FORBIDDEN", `principal lacks the role for ${operation}`);
    }
    const context: OperationContext = {
      connection,
      principal: connection.principal,
      mobileHub: await this.mobileOps?.events.get(connection.principal),
      agentHost: this.options.agentHost,
      operations: this.options.operations,
      authenticator: this.options.authenticator,
      limits: this.limits,
      capabilities: this.capabilities,
      traceId,
      now: this.now,
      deliverEvent: (envelope) => this.deliverEvent(connection, envelope),
      closeSubscription: (subscriptionId, error, lastSafeCursor) => {
        connection.subscriptions.delete(subscriptionId);
        connection.notify(RACP_SUBSCRIPTION_CLOSED_NOTIFICATION, {
          subscriptionId,
          error: error.toRemoteError(this.traceId()),
          lastSafeCursor,
        });
      },
      log: this.options.log,
    };
    const input = (params ?? {}) as Record<string, unknown>;
    const fallback = () => handler!(context, input);
    if (!mobile || !this.mobileOps) return fallback();
    const verify = () => checkScope(mobile, connection.principal, operation, session);
    verify();
    if (connection.isClosed) throw new RacpError("HOST_DISCONNECTED", "connection closed");
    const result = await this.mobileOps.perform(context, method, input, session, verify, fallback);
    verify();
    if (Buffer.byteLength(JSON.stringify(result)) > (connection.receiveLimit ?? this.limits.maxFrameBytes) - 128) throw new RacpError("PAYLOAD_TOO_LARGE", "response exceeds negotiated limit");
    return result;
  }

  private deliverEvent(connection: RacpConnection, envelope: RacpEventEnvelope): void {
    connection.notify(RACP_EVENT_NOTIFICATION, this.isMobile ? boundMobileEvent(envelope, (connection.receiveLimit ?? this.limits.maxFrameBytes) - 128) : envelope);
  }

  private initialize(connection: RacpConnection, params: unknown): RacpInitializeResult {
    if (!Value.Check(RacpInitializeParamsSchema, params)) {
      throw new RacpError("INVALID_ARGUMENT", "invalid connection/initialize params");
    }
    if (!protocolVersionsCompatible(RACP_PROTOCOL_VERSION, params.protocolVersion)) {
      throw new RacpError("PROTOCOL_MISMATCH", `protocol ${params.protocolVersion} is not compatible with ${RACP_PROTOCOL_VERSION}`);
    }
    if (!params.bindings.includes("RACP-WS")) {
      throw new RacpError("PROTOCOL_MISMATCH", "client does not offer the RACP-WS binding");
    }
    // A pairing connection may only pair; everything else needs the device's roles.
    if (this.isMobile) {
      if (connection.auth.kind === "device") requireMobileGrant(this.options.mobile!, connection.principal);
      if (params.protocolVersion !== RACP_PROTOCOL_VERSION) throw new RacpError("PROTOCOL_MISMATCH", "unsupported mobile protocol version");
      connection.receiveLimit = Math.min(params.maxReceiveBytes ?? this.limits.maxFrameBytes, this.limits.maxFrameBytes);
    }
    connection.phase = this.isMobile ? "replying" : "ready";
    return {
      protocolVersion: RACP_PROTOCOL_VERSION,
      server: { name: this.options.serverName ?? "pi-host", version: this.options.serverVersion, hostId: this.options.hostId },
      connectionId: connection.id,
      principal: { subject: connection.principal.subject, roles: [...connection.principal.roles] },
      capabilities: this.isMobile && connection.auth.kind === "pairing"
        ? { ...this.capabilities, eventReplay: false, snapshot: false, approvals: false, inputRequests: false,
          turnQueue: false, hostEvents: false, history: false }
        : this.capabilities,
      limits: this.limits,
      policy: this.options.mobile ? { remoteMaxPermissionMode: connection.auth.kind === "pairing" ? "ask" : this.options.mobile.ceiling(), applyCeilingToPairedDevices: true, approvalLifetimeMs: 120_000 } : this.policy,
    };
  }
}

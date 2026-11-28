import { connectMobile, MobileEventStream, type MobileCall } from "@pi-desktop/racp/mobile-client";
import type { RacpCursor, RacpEventEnvelope, RacpSession } from "@pi-desktop/shared/racp";
import { Conversation } from "./conversation";
import type { Enrollment } from "./vault";

interface List {sessions: RacpSession[]; cursor: RacpCursor}

/** Owned by one foreground unlock. Socket callbacks, RPC results and timers expire with their attempt. */
export class RemoteSessions {
  rows: RacpSession[] = [];
  selected?: Conversation;
  online = false;
  fresh = false;
  private hostCursor?: RacpCursor;
  private call?: MobileCall;
  private attempt?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private refresh?: Promise<void>;
  private dirty = false;
  private host: MobileEventStream<List>;
  private listeners = new Set<() => void>();
  private version = 0;
  versionOf = () => this.version;
  listen = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private changed = () => { this.version++; for (const fn of this.listeners) fn(); };

  constructor(private enrollment: Enrollment, private lifetime: AbortSignal, private dial: typeof connectMobile,
    private fatal: (error: unknown) => void) {
    this.host = new MobileEventStream({scope: "host"}, call => call<List>("session/list", {}), {
      install: list => this.install(list), save: cursor => { this.hostCursor = cursor; },
      apply: e => this.hostEvent(e), gap: () => { this.hostCursor = undefined; this.retry(); },
    });
    lifetime.addEventListener("abort", () => {
      this.enrollment.deviceToken = "";
      clearTimeout(this.timer);
      this.detach();
      this.rows = [];
      this.selected = undefined;
      this.hostCursor = undefined;
      this.changed();
    }, {once: true});
  }
  private install(list: List) {
    this.rows = list.sessions;
    if (this.selected && !this.rows.some(s => s.id === this.selected!.id)) this.select();
    this.changed();
  }
  private hostEvent(event: RacpEventEnvelope) {
    if (event.kind === "session.archived") {
      this.rows = this.rows.filter(row => row.id !== event.sessionId);
      if (this.selected?.id === event.sessionId) this.select();
    }
    this.dirty = true;
    this.fresh = false;
    this.changed();
    this.refreshList();
  }
  private refreshList() {
    const call = this.call;
    if (this.refresh || !call) return;
    this.refresh = (async () => {
      while (this.dirty && this.call === call) {
        this.dirty = false;
        const list = await call<List>("session/list", {});
        if (this.call === call) this.install(list);
      }
    })().then(() => {
      if (this.call === call) { this.fresh = true; this.changed(); }
    }).catch(() => { if (this.call === call) this.retry(); })
      .finally(() => { if (this.call === call) { this.refresh = undefined; if (this.dirty) this.refreshList(); } });
  }
  private detach() {
    clearTimeout(this.heartbeat);
    this.attempt?.abort();
    this.attempt = undefined;
    this.call = this.refresh = undefined;
    this.online = this.fresh = this.dirty = false;
    this.host.disconnect();
    this.selected?.disconnect();
  }
  private checkHealth(call: MobileCall) {
    this.heartbeat = setTimeout(async () => {
      if (call !== this.call) return;
      try {
        await call("connection/ping", {});
        if (call === this.call) this.checkHealth(call);
      } catch { if (call === this.call) this.retry(); }
    }, 15000);
  }
  private retry = () => {
    if (this.lifetime.aborted || this.timer) return;
    this.detach();
    const ceiling = Math.min(15000, 500 * 2 ** Math.min(this.failures++, 5));
    this.timer = setTimeout(() => { this.timer = undefined; void this.connect(); }, ceiling * (0.5 + Math.random() / 2));
    this.changed();
  };
  async connect() {
    if (this.lifetime.aborted || this.attempt) return;
    const attempt = this.attempt = new AbortController();
    const {signal} = attempt;
    try {
      const client = await this.dial(this.enrollment, this.enrollment.deviceToken, {
        signal, onEvent: event => {
          if (!signal.aborted) { this.host.receive(event); this.selected?.stream.receive(event); }
        }, onDisconnect: revoked => {
          if (!signal.aborted) {
            if (revoked) this.fatal({code: "UNAUTHORIZED"});
            else this.retry();
          }
        }, onSubscriptionClosed: () => { if (!signal.aborted) this.retry(); },
      });
      if (signal.aborted) return;
      this.online = true;
      this.call = client.request.bind(client);
      this.checkHealth(this.call);
      this.changed();
      await this.host.resume(this.call, this.hostCursor);
      if (signal.aborted) return;
      this.fresh = !this.refresh;
      if (this.selected) await this.open(this.selected, this.call);
      if (!signal.aborted) { this.failures = 0; this.changed(); }
    } catch (error) {
      if (signal.aborted) return;
      const code = (error as {code?: string}).code;
      if (["HOST_DISCONNECTED","REMOTE_CONNECTION_FAILED","CONFLICT","TIMEOUT","RATE_LIMITED"].includes(code ?? "")) this.retry();
      else this.fatal(error);
    }
  }
  private async open(view: Conversation, call: MobileCall) {
    try { await view.resume(call); }
    catch (e) {
      if (this.selected !== view || this.call !== call) return;
      if (["FORBIDDEN","NOT_FOUND"].includes((e as {code: string}).code)) {
        this.select();
        this.dirty = true;
        this.refreshList();
      } else this.retry();
    }
  }
  select(id?: string) {
    if (id && (!this.call || !this.fresh || !this.rows.some(row => row.id === id))) return;
    this.selected?.disconnect();
    this.selected = id ? new Conversation(id, this.changed, this.retry) : undefined;
    this.changed();
    if (this.selected && this.call) return this.open(this.selected, this.call);
  }
}

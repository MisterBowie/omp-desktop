import { RacpError } from "@pi-desktop/agent-host";
import type { RacpCursor, RacpEventEnvelope, RacpSessionSnapshot } from "@pi-desktop/shared";

/** Owned by one pinned desktop/device/session. The caller persists only successfully applied cuts. */
export class MobileSessionStream {
  private cursor?: RacpCursor;
  private subscription?: string;
  private buffer?: RacpEventEnvelope[];
  private generation = 0;
  private call?: <T>(method: string, params: unknown) => Promise<T>;

  constructor(private readonly sessionId: string, private readonly target: {
    install(snapshot: RacpSessionSnapshot): void;
    apply(event: RacpEventEnvelope): void;
    save(cursor: RacpCursor): void;
    gap(): void;
  }) {}

  receive(event: RacpEventEnvelope) {
    if (event.scope !== "session" || event.sessionId !== this.sessionId || !this.call) return;
    if (this.buffer) {
      if (this.buffer.length < 10000) this.buffer.push(event);
      else { this.disconnect(); this.target.gap(); }
    } else if (!this.apply(event)) { this.disconnect(); this.target.gap(); }
  }

  disconnect() {
    ++this.generation;
    this.subscription = this.call = this.buffer = undefined;
  }

  private applied(cursor: RacpCursor) { this.target.save(cursor); this.cursor = cursor; }

  private apply(event: RacpEventEnvelope) {
    const after = this.cursor;
    if (after?.epoch !== event.epoch) return false;
    if (event.sequence !== undefined) {
      if (event.sequence <= after.sequence) return true;
      if (event.sequence !== after.sequence + 1) return false;
      this.target.apply(event);
      this.applied({epoch: event.epoch, sequence: event.sequence});
      if (this.subscription) void this.call?.("events/ack", {subscriptionId: this.subscription, sequence: event.sequence}).catch(() => {});
    } else if (event.afterSequence === after.sequence) this.target.apply(event);
    return true;
  }

  async resume(call: <T>(method: string, params: unknown) => Promise<T>, lastApplied?: RacpCursor) {
    const generation = ++this.generation;
    this.call = call;
    this.cursor = lastApplied;
    const check = () => { if (generation !== this.generation) throw new RacpError("HOST_DISCONNECTED", "mobile stream disconnected"); };
    for (let attempt = 0; attempt < 5; attempt++) {
      this.buffer = [];
      if (!this.cursor) {
        const { snapshot } = await call<{ snapshot: RacpSessionSnapshot }>("session/attach", {sessionId: this.sessionId});
        check();
        this.target.install(snapshot);
        this.applied(snapshot.cursor);
        this.buffer = [];
      }
      const result = await call<{ subscriptionId: string; replayComplete: boolean }>("events/subscribe", {
        scope: "session", sessionId: this.sessionId, after: this.cursor });
      check();
      this.subscription = result.subscriptionId;
      if (result.replayComplete && this.buffer.every(event => this.apply(event))) {
        this.buffer = undefined;
        return;
      }
      await call("events/unsubscribe", {subscriptionId: result.subscriptionId});
      check();
      this.cursor = this.subscription = undefined;
    }
    this.disconnect();
    throw new RacpError("CONFLICT", "mobile snapshot moved beyond the replay window", {retriable: true});
  }
}

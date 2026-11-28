import { RacpError } from "@pi-desktop/shared/racp-error";
import type { RacpCursor, RacpEventEnvelope, RacpSessionSnapshot } from "@pi-desktop/shared/racp";

export type MobileCall = <T>(method: string, params: unknown) => Promise<T>;
interface StreamTarget<T> {
  install(snapshot: T): void;
  apply(event: RacpEventEnvelope): void;
  save(cursor: RacpCursor): void;
  gap(): void;
}

/** The cursor belongs to applied UI state, never to a socket's received-frame counter. */
export class MobileEventStream<T extends {cursor: RacpCursor}> {
  private cursor?: RacpCursor;
  private subscription?: string;
  private buffer?: RacpEventEnvelope[];
  private generation = 0;
  private call?: MobileCall;

  constructor(private readonly scope: {scope: "session"; sessionId: string} | {scope: "host"},
    private readonly snapshot: (call: MobileCall) => Promise<T>, private readonly target: StreamTarget<T>) {}

  receive(event: RacpEventEnvelope) {
    if (!this.call || event.scope !== this.scope.scope ||
      (this.scope.scope === "session" && event.sessionId !== this.scope.sessionId)) return;
    if (this.buffer && this.buffer.length < 10000) this.buffer.push(event);
    else if (this.buffer || !this.apply(event)) {
      this.disconnect();
      this.target.gap();
    }
  }

  disconnect() {
    ++this.generation;
    const id = this.subscription;
    if (id) void this.call?.("events/unsubscribe", {subscriptionId: id}).catch(() => {});
    this.subscription = this.call = this.buffer = undefined;
  }

  private applied(cursor: RacpCursor) { this.target.save(cursor); this.cursor = cursor; }

  private apply(event: RacpEventEnvelope): boolean {
    const after = this.cursor;
    if (!after || after.epoch !== event.epoch || event.kind === "resync.required") return false;
    if (event.sequence !== undefined) {
      if (event.sequence <= after.sequence) return true;
      if (event.sequence !== after.sequence + 1) return false;
      this.target.apply(event);
      this.applied({epoch: event.epoch, sequence: event.sequence});
      if (this.subscription) void this.call?.("events/ack", {subscriptionId: this.subscription, sequence: event.sequence}).catch(() => {});
    } else if (event.afterSequence === after.sequence) this.target.apply(event);
    return true;
  }

  async resume(call: MobileCall, lastApplied?: RacpCursor) {
    this.disconnect();
    const generation = this.generation;
    this.call = call;
    this.cursor = lastApplied;
    const check = () => {
      if (generation !== this.generation) throw new RacpError("HOST_DISCONNECTED", "Mobile stream disconnected");
    };
    for (let attempt = 0; attempt < 5; attempt++) {
      this.buffer = [];
      if (!this.cursor) {
        const cut = await this.snapshot(call);
        check();
        this.target.install(cut);
        this.applied(cut.cursor);
        this.buffer = [];
      }
      const result = await call<{subscriptionId: string; replayComplete: boolean}>("events/subscribe", {...this.scope, after: this.cursor});
      if (generation !== this.generation) {
        void call("events/unsubscribe", {subscriptionId: result.subscriptionId}).catch(() => {});
        check();
      }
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
    throw new RacpError("CONFLICT", "Mobile snapshot moved beyond the replay window", {retriable: true});
  }
}

export class MobileSessionStream extends MobileEventStream<RacpSessionSnapshot> {
  constructor(sessionId: string, target: StreamTarget<RacpSessionSnapshot>) {
    super({scope: "session", sessionId}, async call =>
      (await call<{snapshot: RacpSessionSnapshot}>("session/attach", {sessionId})).snapshot, target);
  }
}

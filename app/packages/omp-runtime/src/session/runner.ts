/**
 * One desktop session, driven against one pinned runtime process.
 *
 * The runner is the seam between three things that must stay apart: the
 * runtime's frames, the desktop's event vocabulary, and the user's decisions.
 * It owns exactly four responsibilities.
 *
 *   1. **Prompting and reporting.** `prompt` starts a run generation and sends
 *      `prompt`; every frame the runtime emits is converted (see `events.ts`)
 *      and handed to `emit` as an `AgentEventEnvelope`, with the run's `turnId`
 *      attached so the desktop can tell two runs apart.
 *   2. **Asking.** Dialog frames are classified (`ui-requests.ts`) and passed
 *      to `onUiRequest`; the desktop answers with `resolveUiRequest`, and only
 *      the answer that is still pending, current and unspent is written back.
 *   3. **Stopping, in the order the pinned runtime needs.** `abort` first
 *      (`rpc-mode.ts` awaits `session.abort`, which is what reclaims a running
 *      command and its descendants), then `abort_bash` *only* while a bash tool
 *      call is still open, then a bounded wait for the turn to converge; the
 *      process-group teardown M2 owns is the last resort, never the first step.
 *   4. **Refusing stale work.** A run generation is closed when it stops; frames
 *      and decisions that arrive afterwards are counted as late instead of
 *      being attributed to whatever runs next.
 */
import { stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { AgentEvent, AgentEventEnvelope, AppError, UiMessage } from "@pi-desktop/shared";

import { OmpRuntimeError } from "../errors.js";
import type { OmpFrame } from "../protocol.js";
import { appError, OmpEventConverter, type OmpEventConverterOptions } from "./events.js";
import {
  OmpHostToolCalls,
  type OmpHostToolCounters,
  type OmpHostToolExecutor,
} from "./host-tools.js";
import {
  normalizeFromByte,
  parseSubagentEventFrame,
  parseSubagentLifecycleFrame,
  parseSubagentProgressFrame,
  parseSubagentSnapshots,
  subagentFrameKind,
  validateSubagentMessages,
} from "./subagent-frames.js";
import {
  SubagentTracker,
  type SubagentDiagnostics,
  type SubagentListEntry,
  type SubagentSynthesis,
} from "./subagents.js";
import { classifyUiRequest } from "./ui-requests.js";
import { parseStartRefusalNotice, type OmpStartRefusal } from "./start-refusal.js";
import { parseTurnFailureNotice, type OmpTurnFailure } from "./turn-failure.js";
import { retryActivityFromFrame, type RetryActivity } from "./retry-activity.js";
import {
  mintTurnToken,
  OMP_TURN_COMMAND,
  parseTurnAckNotice,
  turnCommandMessage,
  type OmpTurnAck,
} from "./turn-fence.js";
import {
  admissionDigest,
  encodeTurnAdmission,
  type OmpTurnAdmission,
} from "./turn-admission.js";
import {
  OmpUiRequests,
  type OmpUiDecision,
  type OmpUiRequest,
  type OmpUiRecord,
} from "./ui-requests.js";

/** The part of the runtime handle this module needs. */
export type OmpSessionRuntime = {
  readonly pid: number | null;
  /** Write one frame to the runtime. */
  write(frame: OmpFrame): boolean;
  /** Send one command and resolve with its response frame. */
  request(
    command: OmpFrame,
    options?: { timeoutMs?: number; id?: string },
  ): Promise<{ success?: boolean; error?: string; data?: unknown }>;
  /** Observe frames that are not responses to our own requests. */
  onFrame(handler: (frame: OmpFrame) => void): () => void;
  /** Observe the failure that makes the transport unusable. */
  onFailure(handler: (error: OmpRuntimeError) => void): () => void;
  readonly usable: boolean;
};

export type OmpRunState = "idle" | "running" | "stopping";

/** One inline image for a user input; sent as the runtime's own `ImageContent`. */
export type OmpPromptImage = { data: string; mimeType: string };

function imageContent(images: readonly OmpPromptImage[] | undefined): { images?: { type: "image"; data: string; mimeType: string }[] } {
  return images?.length ? { images: images.map(({ data, mimeType }) => ({ type: "image", data, mimeType })) } : {};
}

export type OmpStopOutcome = {
  /** The runtime acknowledged the in-protocol abort. */
  aborted: boolean;
  /** A bash tool call was still open when the abort was acknowledged. */
  abortBashSent: boolean;
  /** The turn stopped without tearing the process down. */
  converged: boolean;
  /** The process-group teardown ran (the protocol stop did not converge). */
  toreDown: boolean;
  steps: string[];
  errors: string[];
};

export type OmpSessionRunnerOptions = {
  sessionId: string;
  runtime: OmpSessionRuntime;
  /** Deliver one desktop event envelope. */
  emit: (envelope: AgentEventEnvelope) => void;
  /** The desktop's chance to answer a dialog. */
  onUiRequest?: (request: OmpUiRequest, info: { sessionId: string; generation: number }) => void;
  /** Diagnostic trail for every dialog decision. */
  onUiRecord?: (record: OmpUiRecord) => void;
  /**
   * A dialog is no longer answerable (retracted by the runtime, or cancelled
   * because its run ended, stopped, failed or was replaced).
   *
   * The desktop's own bookkeeping is keyed by request id and must forget it in
   * step with this registry, or a later question would report a dialog as
   * pending that the runtime has already abandoned.
   */
  onUiClosed?: (requestId: string, reason: string) => void;
  /**
   * Last resort for `stop`: the M2 process teardown. Absent in tests that only
   * exercise the protocol path.
   */
  teardown?: (options: { abortBash: boolean }) => Promise<{
    reaped: boolean;
    cleaned: boolean;
  }>;
  now?: () => number;
  /**
   * Generation the run counter starts at. The bridge passes the retired
   * runner's last generation when it rebuilds a runtime, so a turn that runs
   * after a reclaim never reuses the turn id of a turn that already ended.
   */
  generationSeed?: number;
  /**
   * Sequence the live message-id counter starts at. The bridge passes the
   * retired runner's last sequence when it rebuilds a runtime, so a reply on
   * the replacement never remints an id the renderer already projected (rows
   * are upserted by id, so a reused id would collapse an earlier reply).
   */
  messageSequenceSeed?: number;
  /**
   * A token unique to one desktop execution context (one SessionEntry). Live
   * turn and message ids embed it, so a turn or reply minted after the entry
   * was removed and recreated — a model change, an archive/reopen — never
   * remints an id the renderer already projected. It is stable across a
   * within-entry runtime replacement (the entry keeps the same token), so the
   * seed counters still order turns and messages inside one context.
   */
  contextId?: string;
  /** Persists inline user images for live rows (see `OmpEventConverterOptions.storeImage`). */
  storeImage?: OmpEventConverterOptions["storeImage"];
  /**
   * The native session id this runner's entry owns, read live (the entry
   * persists it when the native session is created or restored, after the
   * runner exists). A structured start refusal is honored only when it names
   * this session, so a delegate's or another session's signal can never close
   * this runner's generation.
   */
  nativeSessionIdentity?: () => string | null | undefined;
  /** How long to wait for one convergence step before escalating. */
  convergeTimeoutMs?: number;
  /** How long to wait for `abort` itself to be answered. */
  abortTimeoutMs?: number;
  /**
   * How long to wait for the runtime to answer the turn-boundary handshake
   * (availability query plus acknowledgment) before the prompt is refused.
   */
  turnFenceTimeoutMs?: number;
  /**
   * How long the next prompt waits for the runtime to end a run the desktop
   * already failed (a structured turn failure) before it aborts that run, and
   * again after the abort before the prompt is refused.
   */
  turnFailureSettleTimeoutMs?: number;
  /**
   * The desktop's host-tool executor (M5/T19-B). When set, `host_tool_call`
   * frames are served through it — executed at most once, cancelled by
   * `host_tool_cancel`/stop/dispose/transport failure, and answered with a
   * real `host_tool_result`. Without it, every call is failed closed with an
   * `isError` result so the runtime is never left waiting on an answer.
   */
  hostToolExecutor?: OmpHostToolExecutor;
  /**
   * One turn's terminal announcement (M5/T19-B), called exactly once per
   * generation when the run that owns it first truly closes. The runner is
   * the source of truth for the end reason — it never guesses from ordinary
   * envelopes: `completed` for a normal `agent_end`, `aborted` when the run
   * closes under a stop (including an `agent_end` that arrives while
   * stopping) or a dispose with a live turn, `error` for a prompt or
   * transport failure. The callback is isolated: a throwing announcement
   * must not block the run close or the event fan-out.
   *
   * `hostTurnId` is the durable host turn this run was bound to at prompt
   * time (null when none was bound), reported from the run record itself.
   * A real terminal can arrive before the prompt request's response — the
   * RPC acknowledges the prompt immediately and `agent_end` may be emitted
   * before or after that response — so the id the run was created with is
   * the only attribution that cannot depend on when the caller's promise
   * happened to resolve.
   */
  onTurnEnd?: (info: {
    sessionId: string;
    turnId: string;
    reason: "completed" | "aborted" | "error";
    hostTurnId: string | null;
  }) => void;
};

type RunRecord = {
  generation: number;
  /** The live generation identity (`omp-turn:…`), never a host id. */
  turnId: string;
  /**
   * The durable host turn bound to this run (M5/T20-B2), captured when the
   * prompt was accepted; null when no host turn was bound. Submit tools read
   * this binding, never a model-supplied value.
   */
  hostTurnId: string | null;
  promptMessage: string;
  startedAt: number;
  bashOpen: boolean;
  settled: boolean;
  /**
   * True once the runtime emitted `agent_start` for this generation. A start
   * refusal can only be produced before the provider request, so a refusal
   * that arrives after this flag is set is late and must not close the run.
   */
  started: boolean;
  /**
   * The turn token installed in the runtime for this generation (the turn
   * fence). Every structured start refusal must echo it; a descriptor that
   * carries any other token — a duplicate, or an unseen delayed descriptor
   * from an earlier generation — is ignored.
   */
  turnToken: string;
  /**
   * True once the runtime acknowledged the handshake, proving the token is
   * installed. Before that point no refusal can be attributed to this run.
   */
  fenceArmed: boolean;
  /**
   * The desktop session's policy admission for this turn (M5/T20-C review
   * repair), installed in the runtime together with the token. Null for a
   * caller that has no admission to send (a fixture-driven runtime); the
   * wired bridge always sends one, and the gate then decides every call from
   * this immutable snapshot instead of the mutable run-scoped file.
   */
  admission: OmpTurnAdmission | null;
};

const DEFAULT_CONVERGE_TIMEOUT_MS = 10_000;
const DEFAULT_ABORT_TIMEOUT_MS = 5_000;
const DEFAULT_TURN_FENCE_TIMEOUT_MS = 10_000;
const DEFAULT_TURN_FAILURE_SETTLE_TIMEOUT_MS = 5_000;

export class OmpSessionRunner {
  private steeringInFlight = false;
  private deferredTerminal: OmpFrame | null = null;

  canSteer(expectedTurnId: string): boolean {
    return this.disposed === null && this.run?.turnId === expectedTurnId && this.run.started && this.state === "running" && !this.stopping && !this.steeringInFlight;
  }

  async steer(message: string, expectedTurnId: string, userMessageId?: string | null, images?: readonly OmpPromptImage[]): Promise<{ accepted: true; turnId: string }> {
    this.throwIfDisposed();
    const run = this.run;
    if (!run || !this.canSteer(expectedTurnId)) {
      throw Object.assign(new Error("The target turn cannot accept steering"), { errorCode: "TURN_NOT_FOUND" });
    }
    this.steeringInFlight = true;
    if (userMessageId) this.converter.queueSteeringUserMessageId(userMessageId);
    let answered = false;
    try {
      const result = await this.runtime.request({ type: "steer", message, ...imageContent(images) }, { timeoutMs: 15_000 });
      answered = true;
      if (result.success !== true) throw new Error(result.error ?? "The runtime refused steering");
      return { accepted: true, turnId: run.turnId };
    } catch (error) {
      if (userMessageId) this.converter.discardSteeringUserMessageId(userMessageId);
      // A timeout does not prove the command was rejected. Retire the process
      // before another turn can consume an input whose admission is unknown.
      if (!answered) {
        this.state = "stopping";
        this.pendingReclaim = true;
        try {
          const result = await this.teardown?.({ abortBash: this.run?.bashOpen ?? false });
          this.pendingReclaim = !result?.reaped || !result.cleaned;
        } finally {
          if (this.run === run) this.onTransportFailure(new OmpRuntimeError("transport-failed", "Steering admission could not be confirmed; the runtime was retired"));
        }
      }
      throw error;
    } finally {
      this.steeringInFlight = false;
      const terminal = this.deferredTerminal;
      this.deferredTerminal = null;
      if (terminal && this.run === run) this.onFrame(terminal);
    }
  }
  private readonly sessionId: string;
  private readonly runtime: OmpSessionRuntime;
  private readonly emitEnvelope: (envelope: AgentEventEnvelope) => void;
  private readonly contextId: string | undefined;
  private readonly onUiRequest:
    | ((request: OmpUiRequest, info: { sessionId: string; generation: number }) => void)
    | undefined;
  private readonly onUiRecord: ((record: OmpUiRecord) => void) | undefined;
  private readonly onUiClosed: ((requestId: string, reason: string) => void) | undefined;
  private readonly teardown: OmpSessionRunnerOptions["teardown"];
  private readonly now: () => number;
  private readonly convergeTimeoutMs: number;
  private readonly abortTimeoutMs: number;
  private readonly turnFenceTimeoutMs: number;
  private readonly turnFailureSettleTimeoutMs: number;
  /**
   * The terminal `agent_end` the runtime still owes for a run the desktop
   * closed early on a structured turn failure (see `settleFailedRun`).
   */
  private failedRunEnd: { settled: Promise<boolean>; settle: (settled: boolean) => void } | null = null;
  private readonly nativeSessionIdentity: OmpSessionRunnerOptions["nativeSessionIdentity"];

  private readonly converter: OmpEventConverter;
  private readonly ui: OmpUiRequests;
  private readonly subagents: SubagentTracker;
  private readonly hostTools: OmpHostToolCalls;
  private readonly onTurnEnd: OmpSessionRunnerOptions["onTurnEnd"];
  /**
   * The highest generation whose turn end was announced. Generations only
   * increase and only the live run ever closes, so a monotonic guard is
   * provably replay-free — unlike a bounded set, it can never evict an id and
   * let a repeated terminal announce twice.
   */
  private lastTurnEndGeneration = -1;
  private readonly detachFrame: () => void;
  private readonly detachFailure: () => void;

  private state: OmpRunState = "idle";
  private run: RunRecord | null = null;
  /** The runtime's provider retry in progress for the current run, if any. */
  private retryActivity: RetryActivity | null = null;
  private lastClosedGeneration = 0;
  private readonly bashCallIds = new Set<string>();
  /** Parent `task` tool call → the generation/turn that spawned it, so a child
   * frame that arrives after its parent turn closed (a detached child) is still
   * attributed to the turn that owns it rather than whatever runs next. */
  private readonly taskCallTurn = new Map<string, { generation: number; turnId: string }>();
  private subagentSubscription: "off" | "progress" | "events" = "off";
  private subscriptionRequested = false;
  private malformedSubagentFrames = 0;
  /**
   * Generations that presented at least one dialog to the desktop.
   *
   * A dialog the user can see must be withdrawn when its run dies; a run that
   * never showed one needs no terminal event of its own (its caller already
   * received the failure).
   */
  private readonly generationsWithDialogs = new Set<number>();
  /** Generations whose terminal event was already emitted (emit at most once). */
  private readonly terminalSignalled = new Set<number>();
  private lateFrames = 0;
  /** Structured start refusals that closed the awaiting generation. */
  private startRefusals = 0;
  /** Structured start refusals ignored as late, duplicate, foreign or unbound. */
  private ignoredStartRefusals = 0;
  /** Structured mid-turn transition failures that closed a started generation. */
  private turnFailures = 0;
  /** Structured mid-turn transition failures ignored as late, duplicate, foreign or unbound. */
  private ignoredTurnFailures = 0;
  /** Turn fences acknowledged by the runtime (one per armed generation). */
  private turnFences = 0;
  /**
   * Fence acknowledgments that matched no pending handshake — a late or stale
   * acknowledgment, or a handshake whose own deadline elapsed first.
   */
  private ignoredTurnAcks = 0;
  /**
   * The one handshake this runner is currently waiting on. At most one exists:
   * a prompt is admitted only while the runner is idle, and the fence is armed
   * before the prompt is submitted.
   */
  private pendingTurnAck: {
    token: string;
    digest: string | null;
    settle: (ok: boolean) => void;
  } | null = null;
  /**
   * True once the runtime advertised the turn-boundary command as an extension
   * command. The check is cached for the runner's lifetime: the trusted gate
   * registers the command at load and cannot unregister it.
   */
  private turnCommandAdvertised = false;
  private readonly waiters = new Set<() => void>();
  private disposed: { code: string; message: string } | null = null;
  /** Single-flight stop: concurrent callers share one attempt, so a racing stop
   * and retry can never overlap two teardowns against the same supervisor. */
  private stopping: Promise<OmpStopOutcome> | null = null;
  /**
   * A teardown that could not fully reclaim the process group or run root.
   *
   * While set, `prompt` is refused and the next `stop` re-runs the same
   * teardown instead of reporting "nothing running". It is cleared only when
   * the teardown confirms both `reaped` and `cleaned`, matching the
   * supervisor's ownership-retained-for-retry semantics.
   */
  private pendingReclaim: boolean = false;

  constructor(options: OmpSessionRunnerOptions) {
    this.sessionId = options.sessionId;
    this.runtime = options.runtime;
    this.emitEnvelope = options.emit;
    this.contextId = options.contextId;
    this.onUiRequest = options.onUiRequest;
    this.onUiRecord = options.onUiRecord;
    this.onUiClosed = options.onUiClosed;
    this.teardown = options.teardown;
    this.now = options.now ?? Date.now;
    this.convergeTimeoutMs = options.convergeTimeoutMs ?? DEFAULT_CONVERGE_TIMEOUT_MS;
    this.abortTimeoutMs = options.abortTimeoutMs ?? DEFAULT_ABORT_TIMEOUT_MS;
    this.turnFenceTimeoutMs = options.turnFenceTimeoutMs ?? DEFAULT_TURN_FENCE_TIMEOUT_MS;
    this.turnFailureSettleTimeoutMs = options.turnFailureSettleTimeoutMs ?? DEFAULT_TURN_FAILURE_SETTLE_TIMEOUT_MS;
    this.nativeSessionIdentity = options.nativeSessionIdentity;
    this.converter = new OmpEventConverter({
      sessionId: this.sessionId,
      now: this.now,
      ...(options.messageSequenceSeed !== undefined ? { sequenceSeed: options.messageSequenceSeed } : {}),
      ...(options.contextId !== undefined ? { contextId: options.contextId } : {}),
      ...(options.storeImage ? { storeImage: options.storeImage } : {}),
    });
    this.onTurnEnd = options.onTurnEnd;
    this.subagents = new SubagentTracker({ sessionId: this.sessionId, now: this.now });
    this.hostTools = new OmpHostToolCalls({
      ...(options.hostToolExecutor ? { execute: options.hostToolExecutor } : {}),
      write: (frame) => this.runtime.write(frame as OmpFrame),
    });
    this.ui = new OmpUiRequests({
      sessionId: this.sessionId,
      write: (frame) => this.runtime.write(frame as OmpFrame),
      now: this.now,
      ...(options.generationSeed !== undefined ? { generationSeed: options.generationSeed } : {}),
    });
    this.detachFrame = this.runtime.onFrame((frame) => this.onFrame(frame));
    this.detachFailure = this.runtime.onFailure((error) => this.onTransportFailure(error));
  }

  /** What `agentGetStatus` answers for this session. */
  status(): {
    isRunning: boolean;
    currentTurnId?: string;
    pendingToolConfirmations: number;
    activity?: RetryActivity;
  } {
    return {
      isRunning: this.state === "running",
      ...(this.run ? { currentTurnId: this.run.turnId } : {}),
      pendingToolConfirmations: this.ui.open().length,
      ...(this.retryActivity && this.state === "running" ? { activity: this.retryActivity } : {}),
    };
  }

  runState(): OmpRunState {
    return this.state;
  }

  /**
   * True while a teardown obligation from a previous stop is still owed.
   *
   * The owning bridge reads this to decide whether a runner that lost its
   * runtime handle is merely mid-cleanup (keep it, so the retry stays
   * reachable) or fully reclaimed (retire it and rebuild on the next prompt).
   */
  hasPendingReclaim(): boolean {
    return this.pendingReclaim;
  }

  /**
   * The run generation this runner last assigned. The bridge reads it when it
   * retires a runner so the replacement's turn counter continues where the old
   * one left off, keeping turn identities distinct across a runtime swap.
   */
  currentGeneration(): number {
    return this.ui.currentGeneration();
  }

  /**
   * The live message-id sequence this runner last minted. The bridge reads it
   * when it retires a runner so the replacement's message ids continue where
   * the old one left off, keeping live rows distinct across a runtime swap.
   */
  currentMessageSequence(): number {
    return this.converter.currentSequence();
  }

  /**
   * True while a stop is in flight.
   *
   * `runState()` becomes idle the moment `agent_end` closes the run, but the
   * stop still owns the lifecycle through the child snapshot and the teardown.
   * The bridge reads this to refuse a replacement while a stop is unresolved,
   * so a racing prompt cannot build a second runtime mid-teardown.
   */
  isStopping(): boolean {
    return this.stopping !== null;
  }

  /** Open dialog requests, for the desktop's status surface. */
  openRequests(): Array<{ requestId: string; request: OmpUiRequest; generation: number }> {
    return this.ui.open();
  }

  diagnostics(): {
    lateFrames: number;
    startRefusals: number;
    ignoredStartRefusals: number;
    turnFailures: number;
    ignoredTurnFailures: number;
    turnFences: number;
    ignoredTurnAcks: number;
    conversion: ReturnType<OmpEventConverter["snapshot"]>;
    uiRecords: readonly OmpUiRecord[];
    state: OmpRunState;
    malformedSubagentFrames: number;
    subagentDiagnostics: SubagentDiagnostics;
    hostTools: OmpHostToolCounters;
  } {
    return {
      lateFrames: this.lateFrames,
      startRefusals: this.startRefusals,
      ignoredStartRefusals: this.ignoredStartRefusals,
      turnFailures: this.turnFailures,
      ignoredTurnFailures: this.ignoredTurnFailures,
      turnFences: this.turnFences,
      ignoredTurnAcks: this.ignoredTurnAcks,
      conversion: this.converter.snapshot(),
      uiRecords: this.ui.records(),
      state: this.state,
      malformedSubagentFrames: this.malformedSubagentFrames,
      subagentDiagnostics: this.subagents.diagnostics(),
      hostTools: this.hostTools.snapshot(),
    };
  }

  /**
   * Enable the subagent frame subscription on the runtime.
   *
   * Sent once per runner, after readiness (the supervisor has validated the
   * `ready` frame and the native session is established). Idempotent: a second
   * call reports the already-requested level without re-sending. A refused or
   * failed subscription leaves the runner with the subscription off, and the
   * child list/read paths then report a typed capability-unavailable rather
   * than silently presenting a partial subagent picture.
   */
  async enableSubagentSubscription(
    level: "progress" | "events" = "events",
  ): Promise<{ ok: boolean; level: string; error?: string }> {
    if (this.subscriptionRequested) {
      return { ok: this.subagentSubscription === level, level: this.subagentSubscription };
    }
    this.subscriptionRequested = true;
    try {
      const response = await this.runtime.request(
        { type: "set_subagent_subscription", level },
        { timeoutMs: 10_000 },
      );
      if (response.success === false) {
        this.subagentSubscription = "off";
        return { ok: false, level: "off", error: response.error ?? "the runtime refused the subagent subscription" };
      }
      this.subagentSubscription = level;
      return { ok: true, level };
    } catch (error) {
      this.subagentSubscription = "off";
      return { ok: false, level: "off", error: describe(error) };
    }
  }

  subagentSubscriptionLevel(): "off" | "progress" | "events" {
    return this.subagentSubscription;
  }

  /**
   * List live children, reconciling the runtime's `get_subagents` snapshot into
   * the registry so a missed lifecycle/progress frame is repaired while the
   * runtime is alive.
   */
  async listSubagents(): Promise<SubagentListEntry[]> {
    this.throwIfDisposed();
    this.requireSubagentSubscription();
    const response = await this.runtime.request({ type: "get_subagents" }, { timeoutMs: 10_000 });
    if (response.success === false) {
      throw new OmpRuntimeError(
        "not-started",
        `the runtime refused get_subagents: ${response.error ?? "unknown error"}`,
      );
    }
    const snapshots = parseSubagentSnapshots(response.data);
    if (snapshots === null) {
      throw new OmpRuntimeError("transport-failed", "get_subagents returned a malformed snapshot");
    }
    for (const synthesis of this.subagents.reconcile(snapshots)) this.emitSynthesis(synthesis);
    return this.subagents.list();
  }

  /**
   * Read a bounded slice of one child's durable transcript by opaque child id.
   *
   * The native `sessionFile` is consumed here and never returned; the caller
   * gets only the byte cursor plus the mapped rows. `fromByte` is validated and
   * clamped; a `reset: true` result means the cursor was ahead of the file and
   * the read started over.
   */
  async readSubagentTranscript(
    subagentId: string,
    fromByte?: number,
    identifyRecording = false,
  ): Promise<{ recordingId?: string; recordingSize?: number; cursor: { fromByte: number; nextByte: number; reset: boolean }; messages: UiMessage[] }> {
    this.throwIfDisposed();
    this.requireSubagentSubscription();
    const start = normalizeFromByte(fromByte);
    const response = await this.runtime.request(
      { type: "get_subagent_messages", subagentId, fromByte: start },
      { timeoutMs: 15_000 },
    );
    if (response.success === false) {
      throw new OmpRuntimeError(
        "not-started",
        `the runtime refused get_subagent_messages: ${response.error ?? "unknown error"}`,
      );
    }
    const validated = validateSubagentMessages(response.data);
    if (!validated.ok) {
      if (validated.reason === "invalid-cursor") {
        throw new OmpRuntimeError(
          "transport-failed",
          "get_subagent_messages returned an inconsistent cursor (nextByte < fromByte)",
        );
      }
      if (validated.reason === "over-limit") {
        throw new OmpRuntimeError(
          "transport-failed",
          "get_subagent_messages exceeded the product bound for a single read",
        );
      }
      throw new OmpRuntimeError("transport-failed", "get_subagent_messages returned a malformed result");
    }
    const parsed = validated.value;
    // The owning parent tool call and agent name are the caller's context; the
    // read itself maps each finished entry through a fresh child converter. The
    // entry's own id keeps row identity stable across reopen/incremental reads.
    const attribution = this.subagents.lookup(subagentId);
    const converter = new OmpEventConverter({
      sessionId: `${this.sessionId}:subagent:${subagentId}`,
      now: this.now,
      ...(attribution?.parentToolCallId ? { parentToolCallId: attribution.parentToolCallId } : {}),
      ...(attribution ? { agentName: attribution.agent } : {}),
    });
    const messages: UiMessage[] = [];
    for (const entry of parsed.entries) {
      const row = converter.convertEntry(entry);
      if (row) messages.push(row);
    }
    return {
      ...(identifyRecording ? await (async () => {
        const info = await stat(parsed.sessionFile, { bigint: true });
        const identity = [parsed.sessionFile, info.dev, info.ino, info.birthtimeNs].join("\0");
        return { recordingId: createHash("sha256").update(identity).digest("hex"), recordingSize: Number(info.size) };
      })() : {}),
      cursor: { fromByte: parsed.fromByte, nextByte: parsed.nextByte, reset: parsed.reset },
      messages,
    };
  }

  /**
   * The pinned runtime exposes no per-child stop command (the RPC command
   * union has no stop/cancel for a subagent, and a child session has
   * `hasUI=false`), so a targeted stop is refused with an accurate reason
   * rather than silently aborted through the parent.
   */
  stopSubagent(_subagentId: string): { ok: false; reason: "capability-unavailable"; detail: string } {
    return {
      ok: false,
      reason: "capability-unavailable",
      detail:
        "the pinned OMP runtime exposes no per-child stop command; stopping a child is not available in this build",
    };
  }

  /**
   * Start a run.
   *
   * Refused while a previous run is still stopping: the runtime runs one agent
   * loop at a time, so a second prompt would be answered into the turn the user
   * just cancelled.
   */
  async prompt(
    message: string,
    options: {
      admission?: OmpTurnAdmission;
      recheckAdmission?: () => Promise<void>;
      hostTurnId?: string | null;
      /**
       * The renderer's optimistic identity for this prompt (D288). The native
       * user frame that echoes the prompt is reported as
       * `user_message_persisted` against this id, so the user's row exists
       * once — the optimistic bubble is re-keyed, not duplicated. Ignored
       * (the frame becomes a normal row) when absent, e.g. the approved-plan
       * execution prompt, which no renderer bubble announced.
       */
      userMessageId?: string | null;
      /** Inline images that ride the prompt beside its text. */
      images?: readonly OmpPromptImage[];
    } = {},
  ): Promise<{ accepted: boolean; turnId: string; generation: number; hostTurnId: string | null }> {
    this.throwIfDisposed();
    // Only a failed run's pending terminal defers the prompt; every other
    // check below stays synchronous with the call.
    if (this.failedRunEnd) await this.settleFailedRun();
    if (this.pendingReclaim) {
      throw new OmpRuntimeError(
        "stopping",
        "the previous run's process group was not fully reclaimed; stop the session again to finish reclaiming before prompting",
      );
    }
    if (this.state !== "idle") {
      throw new OmpRuntimeError(
        "not-started",
        `the runtime is ${this.state}; stop it before prompting again`,
      );
    }
    // A stop owns the lifecycle for its whole span — abort, convergence, the
    // child snapshot and the teardown — not just until the turn reports idle.
    // `agent_end` closes the run (state becomes idle) while the stop is still
    // waiting on get_subagents/teardown, so state alone cannot gate this: the
    // in-flight stop operation is the ownership that refuses a new prompt.
    if (this.stopping) {
      throw new OmpRuntimeError(
        "stopping",
        "a stop is already in progress; wait for it to finish before prompting",
      );
    }
    if (!this.runtime.usable) {
      throw new OmpRuntimeError("transport-failed", "the runtime transport is not usable");
    }
    // Defence in depth: a dialog from an earlier run can never be answered into
    // this one, so it is closed before the new generation exists.
    this.cancelOpenDialogs("the run was replaced by a new prompt");
    const generation = this.ui.beginRun();
    const turnId = this.contextId
      ? `omp-turn:${this.sessionId}:${this.contextId}:${generation}`
      : `omp-turn:${this.sessionId}:${generation}`;
    // The admitted generation this call owns for its whole span: the async
    // preparation below revalidates against this record, never against
    // whatever `this.run` happens to be by the time an await resumes.
    const run: RunRecord = {
      generation,
      turnId,
      hostTurnId: options.hostTurnId ?? null,
      promptMessage: message,
      startedAt: this.now(),
      bashOpen: false,
      settled: false,
      started: false,
      turnToken: mintTurnToken(),
      fenceArmed: false,
      admission: options.admission ?? null,
    };
    this.run = run;
    this.state = "running";
    // The optimistic user row is bound before the prompt is written: the
    // runtime echoes the prompt as its own user message, and the converter
    // must know which renderer row that frame belongs to before any frame can
    // arrive. A prompt without an optimistic id clears an unconsumed binding
    // from an earlier run, so a stale id can never re-key this turn's row.
    if (options.userMessageId) this.converter.adoptUserMessageId(options.userMessageId);
    else this.converter.discardAdoptedUserMessageId();
    try {
      // Bind this generation before the prompt reaches the runtime: the token
      // is installed through the runtime's own command path and acknowledged
      // through its own notify channel, so a start refusal produced for this
      // turn is distinguishable from a replayed one (see `turn-fence.ts`).
      await this.armTurnFence();
      if (options.recheckAdmission) await options.recheckAdmission();
      // Revalidate immediately before user content is written. The fence's
      // awaits are the only gap between admission and submission, and the
      // runtime's own `abort` cannot cancel a command that has not been
      // dispatched yet: a stop that landed during preparation must refuse this
      // prompt instead of submitting it after the abort. Nothing can interleave
      // between this synchronous check and the write below.
      if (!this.isCurrentRun(run)) throw this.refuseCanceledPreparation(run);
      const response = await this.runtime.request({ type: "prompt", message, ...imageContent(options.images) }, { timeoutMs: 30_000 });
      if (response.success === false) {
        throw new OmpRuntimeError(
          "not-started",
          `the runtime refused the prompt: ${response.error ?? "unknown error"}`,
        );
      }
      return { accepted: true, turnId, generation, hostTurnId: run.hostTurnId };
    } catch (error) {
      if (this.isCurrentRun(run)) {
        // The run never started, so anything it raised on the way is
        // unanswerable: close the generation (cancelling its dialogs exactly
        // once) and leave the runner idle before the original failure reaches
        // the caller.
        this.closeGeneration(generation, "the prompt was refused by the runtime", {
          error: appError(
            `OMP_${(error as OmpRuntimeError)?.code
              ? String((error as OmpRuntimeError).code).toUpperCase().replace(/-/g, "_")
              : "PROMPT_FAILED"}`,
            error instanceof Error ? error.message : String(error),
          ),
          whenCardsPresented: true,
        });
      } else {
        // A stop or dispose cancelled this generation while its failure was in
        // flight: that path owns the close (as `aborted`, exactly once). When
        // the run is still this runner's to close, it is closed here so the
        // stop's convergence sees it at once instead of waiting for its
        // deadline; a generation another path already closed, or a
        // replacement, is never touched.
        this.closeCancelledRun(run, "the run was stopped");
      }
      throw error;
    }
  }

  /**
   * True while this exact run still owns the right to submit content.
   *
   * A stop moves the runner to `stopping` synchronously — before its first
   * await — and a dispose clears the run; both cancel the admitted generation.
   * Either can land while the preparation awaits the runtime (command
   * discovery, the handshake response, the acknowledgment), where the
   * runtime's own `abort` cannot reach a prompt that has not been dispatched
   * yet. The preparation therefore re-checks this after every await and
   * immediately before it writes user content.
   */
  private isCurrentRun(run: RunRecord): boolean {
    return this.state === "running" && this.run === run;
  }

  /**
   * Close a generation a stop or dispose cancelled, when it is still this
   * runner's to close.
   *
   * The close is `aborted` — the reason the stop owns — and it is what lets
   * the stop converge instead of waiting out its window and tearing the
   * process down. A generation already closed by the other path (dispose, a
   * teardown) and a replacement generation are both left untouched.
   */
  private closeCancelledRun(run: RunRecord, reason: string): void {
    if (this.run !== run) return;
    this.cancelOpenDialogs(reason);
    this.closeRun(run.generation, "aborted");
  }

  /**
   * Refuse a preparation whose generation a stop or a dispose cancelled.
   *
   * The canceled generation is closed first (see `closeCancelledRun`), then
   * the caller receives a typed `stopping` refusal: the prompt it was
   * preparing must not be submitted.
   */
  private refuseCanceledPreparation(run: RunRecord): OmpRuntimeError {
    this.closeCancelledRun(run, "the run was stopped");
    return new OmpRuntimeError("stopping", "the run was stopped while the prompt was being prepared");
  }

  /**
   * Install this generation's turn token in the runtime.
   *
   * The command is verified to be advertised *before* it is used: a runtime
   * that does not know it would forward the raw handshake text to the provider
   * as a user prompt, so the prompt is refused instead (fail before provider).
   * The handshake itself is a locally-handled extension command — the runtime
   * consumes it before any provider loop — and the gate acknowledges it
   * through the runtime's own `notify` channel. Only after that acknowledgment
   * is the generation allowed to be closed by a start refusal.
   */
  private async armTurnFence(): Promise<void> {
    const run = this.run;
    if (!run) return;
    if (!this.turnCommandAdvertised) {
      const response = await this.runtime.request(
        { type: "get_available_commands" },
        { timeoutMs: this.turnFenceTimeoutMs },
      );
      // A stop or dispose that landed while the answer was in flight cancelled
      // this generation: it is closed before anything is cached, sent or
      // armed, so the late continuation cannot touch runtime or run state.
      if (!this.isCurrentRun(run)) throw this.refuseCanceledPreparation(run);
      if (response.success === false) {
        throw new OmpRuntimeError(
          "not-started",
          `the runtime refused get_available_commands: ${response.error ?? "unknown error"}`,
        );
      }
      const advertised = parseAdvertisedCommands(response.data);
      if (!advertised) {
        throw new OmpRuntimeError(
          "transport-failed",
          "get_available_commands returned a malformed command list",
        );
      }
      if (!advertised.some((command) => command.name === OMP_TURN_COMMAND && command.source === "extension")) {
        throw new OmpRuntimeError(
          "capability-unavailable",
          `the runtime does not advertise the desktop turn-boundary command /${OMP_TURN_COMMAND}; refusing to prompt without a bound turn`,
        );
      }
      this.turnCommandAdvertised = true;
    }
    if (!this.isCurrentRun(run)) throw this.refuseCanceledPreparation(run);
    // The admission is encoded and digested once, before the wait is armed:
    // the gate echoes the digest of the exact argument it installed, so a
    // handshake that never carried this policy can never acknowledge it.
    let encoded: string | null = null;
    let digest: string | null = null;
    if (run.admission) {
      try {
        encoded = encodeTurnAdmission(run.admission);
      } catch (error) {
        throw new OmpRuntimeError(
          "not-started",
          `the turn admission could not be encoded: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      digest = admissionDigest(encoded);
    }
    const waiter = this.expectTurnAck(run.turnToken, digest);
    let response: { success?: boolean; error?: string; data?: unknown };
    try {
      response = await this.runtime.request(
        {
          type: "prompt",
          message: encoded === null
            ? turnCommandMessage(run.turnToken)
            : turnCommandMessage(run.turnToken, encoded),
        },
        { timeoutMs: this.turnFenceTimeoutMs },
      );
    } catch (error) {
      waiter.cancel();
      if (!this.isCurrentRun(run)) throw this.refuseCanceledPreparation(run);
      throw error;
    }
    if (!this.isCurrentRun(run)) {
      waiter.cancel();
      throw this.refuseCanceledPreparation(run);
    }
    if (response.success === false) {
      waiter.cancel();
      throw new OmpRuntimeError(
        "not-started",
        `the runtime refused the desktop turn-boundary command: ${response.error ?? "unknown error"}`,
      );
    }
    if (!(await waiter.acknowledged)) {
      // A stop settles the wait (see `performStop`) rather than letting the
      // fence deadline expire; the canceled generation is refused, never armed.
      if (!this.isCurrentRun(run)) throw this.refuseCanceledPreparation(run);
      throw new OmpRuntimeError(
        "request-timeout",
        "the runtime did not acknowledge the desktop turn-boundary handshake; refusing to prompt with an unbound turn",
      );
    }
    if (!this.isCurrentRun(run)) throw this.refuseCanceledPreparation(run);
    run.fenceArmed = true;
    this.turnFences += 1;
  }

  /**
   * Wait for the gate's acknowledgment of one token, bounded by
   * `turnFenceTimeoutMs`. The waiter is installed before the handshake is
   * sent, so a synchronous delivery on the frame stream cannot be missed.
   *
   * The acknowledgment must carry exactly the admission digest this run sent
   * (`null` for a handshake without one): an acknowledgment for the right
   * token but a different policy cannot settle the wait, so the prompt is
   * never submitted against a policy the gate did not install.
   */
  private expectTurnAck(
    token: string,
    digest: string | null,
  ): { acknowledged: Promise<boolean>; cancel: () => void } {
    let resolveAck: (ok: boolean) => void = () => undefined;
    const acknowledged = new Promise<boolean>((resolve) => {
      resolveAck = resolve;
    });
    const timer = setTimeout(() => {
      if (this.pendingTurnAck?.token === token) {
        this.pendingTurnAck = null;
        this.ignoredTurnAcks += 1;
        resolveAck(false);
      }
    }, this.turnFenceTimeoutMs);
    const pending = {
      token,
      digest,
      settle: (ok: boolean) => {
        clearTimeout(timer);
        if (this.pendingTurnAck === pending) this.pendingTurnAck = null;
        resolveAck(ok);
      },
    };
    this.pendingTurnAck = pending;
    return { acknowledged, cancel: () => pending.settle(false) };
  }

  /** Settle one fence acknowledgment; anything else is counted and dropped. */
  private handleTurnAck(ack: OmpTurnAck): void {
    const pending = this.pendingTurnAck;
    if (pending && pending.token === ack.token && pending.digest === ack.admissionDigest) {
      pending.settle(true);
      return;
    }
    this.ignoredTurnAcks += 1;
  }

  /**
   * Answer one open dialog with the user's decision.
   *
   * `value` names the option a question's user actually picked; approvals
   * ignore it, because their meaning is the decision, not a label.
   * `freeText` is an answer the user typed instead: it is delivered through the
   * runtime's own free-text follow-up (see `OmpUiRequests.answerFollowUp`).
   *
   * `sessionId` and `generation` are the identity the *desktop* stored when it
   * surfaced the request. Supplying them is how a decision is bound to the
   * session and run it was raised for: a decision that names another session,
   * or whose dialog was raised by a run that has since been superseded, is
   * refused here rather than being delivered to whatever is running now.
   */
  resolveUiRequest(
    requestId: string,
    decision: OmpUiDecision,
    options: { value?: string; freeText?: string; sessionId?: string; generation?: number } = {},
  ): { ok: boolean; reason?: string; detail?: string } {
    if (options.sessionId !== undefined && options.sessionId !== this.sessionId) {
      return { ok: false, reason: "unknown", detail: "the decision names another session" };
    }
    const result = this.ui.resolve(requestId, decision, {
      ...(options.value === undefined ? {} : { value: options.value }),
      ...(options.freeText === undefined ? {} : { freeText: options.freeText }),
      ...(options.generation === undefined ? {} : { generation: options.generation }),
    });
    for (const record of this.ui.records().slice(-1)) this.onUiRecord?.(record);
    return result.ok ? { ok: true } : { ok: false, reason: result.reason, detail: result.detail };
  }

  /**
   * Fail closed for one dialog the desktop can no longer deliver an answer to.
   *
   * Used when a user skips a question or picks something the runtime's protocol
   * cannot carry: the request is answered `cancelled` and both layers forget it,
   * so the runtime is never left waiting on a card the user has dismissed.
   */
  cancelUiRequest(requestId: string, reason: string): boolean {
    const cancelled = this.ui.cancel(requestId, reason);
    if (cancelled) this.onUiClosed?.(requestId, reason);
    return cancelled;
  }

  /** Cancel every open dialog, notifying the owner of each id. */
  private cancelOpenDialogs(reason: string): string[] {
    const cancelled = this.ui.cancelPending(reason);
    for (const requestId of cancelled) this.onUiClosed?.(requestId, reason);
    return cancelled;
  }

  /**
   * Stop the current run: the protocol first, the process only as a last resort.
   */
  async stop(): Promise<OmpStopOutcome> {
    if (this.stopping) return this.stopping;
    const attempt = this.performStop();
    this.stopping = attempt;
    try {
      return await attempt;
    } finally {
      if (this.stopping === attempt) this.stopping = null;
    }
  }

  private async performStop(): Promise<OmpStopOutcome> {
    const steps: string[] = [];
    const errors: string[] = [];
    const run = this.run;

    // A previous teardown failed and left a retryable obligation: there is no
    // live turn to abort, but the supervisor still owns a process group or run
    // root. Re-run the same teardown rather than reporting "nothing running",
    // and never re-send the old turn's abort into whatever runs next.
    if (!run && this.pendingReclaim) {
      return this.retryPendingReclaim(steps, errors);
    }

    if (!run || this.state === "idle") {
      return { aborted: false, abortBashSent: false, converged: true, toreDown: false, steps: ["nothing running"], errors };
    }
    this.state = "stopping";
    // A preparation still waiting on the fence's acknowledgment is cancelled
    // by the same stop: settling the wait lets the late continuation observe
    // the cancellation at once (and it can never arm the fence afterwards)
    // instead of holding the stop open until the fence deadline.
    this.pendingTurnAck?.settle(false);
    // Fail closed first: every open dialog is answered "cancelled", so a tool
    // waiting on a user who is now stopping cannot be left mid-decision.
    const cancelled = this.cancelOpenDialogs("the run was stopped");
    if (cancelled.length > 0) steps.push(`cancelled ${cancelled.length} pending request(s)`);
    // Same for every pending host tool call: the desktop-side execution is
    // aborted before the protocol abort, so a plugin tool cannot keep running
    // (or answer late) into a turn the user just cancelled.
    const cancelledHostCalls = this.hostTools.cancelAll("the run was stopped");
    if (cancelledHostCalls > 0) steps.push(`cancelled ${cancelledHostCalls} pending host tool call(s)`);

    let aborted = false;
    try {
      const response = await this.runtime.request({ type: "abort" }, { timeoutMs: this.abortTimeoutMs });
      aborted = response.success === true;
      steps.push(aborted ? "abort acknowledged" : `abort refused: ${response.error ?? "unknown"}`);
    } catch (error) {
      errors.push(`abort failed: ${describe(error)}`);
      steps.push("abort did not complete");
    }

    // `abort_bash` is only meaningful while a command is still running: the
    // runtime's own `abortBash` targets the in-flight bash call.
    let abortBashSent = false;
    if (run.bashOpen) {
      try {
        const response = await this.runtime.request({ type: "abort_bash" }, { timeoutMs: this.abortTimeoutMs });
        abortBashSent = response.success === true;
        steps.push(abortBashSent ? "abort_bash acknowledged" : "abort_bash refused");
      } catch (error) {
        errors.push(`abort_bash failed: ${describe(error)}`);
      }
    }

    const converged = aborted && (await this.waitForConvergence(run.generation));
    steps.push(converged ? "turn converged" : "turn did not converge in time");
    // Even when the parent turn converged, a detached child may still be running
    // in the same process group. Always reconcile against the live snapshot: a
    // missed lifecycle frame, a lost subscription, or a list that was never
    // opened leaves the local registry empty while the child is alive, so the
    // snapshot — not the registry — is the authority for "no child".
    const children = converged ? await this.hasActiveChildren() : { active: false };
    if (children.active) {
      steps.push(`a detached child is still running after the parent converged${children.reason ? ` (${children.reason})` : ""}`);
    }
    if (converged && !children.active) {
      this.closeRun(run.generation, "aborted");
      return { aborted, abortBashSent, converged: true, toreDown: false, steps, errors };
    }

    // The protocol could not stop it (or a detached child survives). The M2
    // teardown is the fallback and owns the process group from here; it reclaims
    // the parent and every child it spawned. The run is closed either way,
    // because the desktop must not keep reporting a turn the user cancelled.
    let toreDown = false;
    let reclaimed = false;
    if (this.teardown) {
      try {
        const result = await this.teardown({ abortBash: run.bashOpen });
        toreDown = result.reaped;
        reclaimed = result.reaped && result.cleaned;
        steps.push(`process teardown: reaped=${String(result.reaped)} cleaned=${String(result.cleaned)}`);
        if (!reclaimed) {
          errors.push("the runtime process group or run root could not be fully reclaimed");
        }
      } catch (error) {
        errors.push(`process teardown failed: ${describe(error)}`);
      }
    } else {
      errors.push("no process teardown is available");
    }
    this.closeRun(run.generation, "aborted");
    // Only once the process group is confirmed gone AND the run root removed can
    // a detached child not come back and nothing remain owed. A failed teardown
    // retains the child registry, the task-call ownership and a retryable
    // obligation — matching the supervisor's ownership-retained-for-retry
    // semantics: a late frame can still be attributed, and a later stop re-runs
    // this teardown.
    if (reclaimed) {
      this.pendingReclaim = false;
      this.subagents.reset();
      this.taskCallTurn.clear();
    } else if (this.teardown) {
      this.pendingReclaim = true;
    }
    return { aborted, abortBashSent, converged: false, toreDown, steps, errors };
  }

  /**
   * Re-run the teardown for an obligation a previous stop left behind.
   *
   * There is no live turn, so the protocol phase does not apply: this is the
   * second stop the defect described, and it must reach the same supervisor
   * teardown — never re-send the old parent turn's abort. The obligation is
   * cleared only when the teardown reports both `reaped` and `cleaned`.
   */
  private async retryPendingReclaim(steps: string[], errors: string[]): Promise<OmpStopOutcome> {
    this.state = "stopping";
    let toreDown = false;
    let reclaimed = false;
    if (this.teardown) {
      try {
        const result = await this.teardown({ abortBash: false });
        toreDown = result.reaped;
        reclaimed = result.reaped && result.cleaned;
        steps.push(`process teardown retry: reaped=${String(result.reaped)} cleaned=${String(result.cleaned)}`);
        if (!reclaimed) {
          errors.push("the runtime process group or run root could not be fully reclaimed");
        }
      } catch (error) {
        errors.push(`process teardown failed: ${describe(error)}`);
      }
    } else {
      errors.push("no process teardown is available");
    }
    if (reclaimed) {
      this.pendingReclaim = false;
      this.subagents.reset();
      this.taskCallTurn.clear();
    }
    this.state = "idle";
    this.wakeWaiters();
    return { aborted: false, abortBashSent: false, converged: false, toreDown, steps, errors };
  }

  /**
   * Whether any owned child is still running, reconciled against the live
   * snapshot. This always asks the runtime: the local registry is only as good
   * as the lifecycle frames it saw, and the snapshot repairs a missed started
   * frame or a subscription that never delivered. A refused, malformed, or
   * failing snapshot is conservative — when a task call was observed it reports
   * an unresolved child (and why) rather than claiming the process group is
   * child-free.
   */
  private async hasActiveChildren(): Promise<{ active: boolean; reason?: string }> {
    let response: { success?: boolean; error?: string; data?: unknown };
    try {
      response = await this.runtime.request({ type: "get_subagents" }, { timeoutMs: 10_000 });
    } catch (error) {
      return { active: this.conservativeChildVerdict(), reason: `get_subagents failed: ${describe(error)}` };
    }
    if (response.success === false) {
      return { active: this.conservativeChildVerdict(), reason: `get_subagents refused: ${response.error ?? "unknown error"}` };
    }
    const snapshots = parseSubagentSnapshots(response.data);
    if (snapshots === null) {
      return { active: this.conservativeChildVerdict(), reason: "get_subagents returned a malformed snapshot" };
    }
    for (const synthesis of this.subagents.reconcile(snapshots)) this.emitSynthesis(synthesis);
    return { active: this.subagents.hasRunningChildren() };
  }

  /**
   * The conservative verdict when the live snapshot cannot be read: a locally
   * running child, or an observed `task` call whose detached child may have
   * been missed, means the process group cannot be declared child-free.
   */
  private conservativeChildVerdict(): boolean {
    return this.subagents.hasRunningChildren() || this.subagents.hasObservedTaskCalls();
  }

  /**
   * Close the session: cancel every open dialog and detach.
   *
   * Windows closing and application shutdown both land here, so nothing is left
   * waiting on a UI that no longer exists.
   */
  dispose(reason = "the session was closed"): number {
    const cancelled = this.cancelOpenDialogs(reason).length;
    this.failedRunEnd?.settle(false);
    this.hostTools.cancelAll(reason);
    // A live turn torn down by a dispose ends as "aborted": the run closes
    // through the same choke point as every other end, so the announcement
    // fires exactly once with the right reason.
    const run = this.run;
    if (run) this.closeRun(run.generation, "aborted");
    this.hostTools.clearGenerations();
    this.detachFrame();
    this.detachFailure();
    this.subagents.reset();
    this.taskCallTurn.clear();
    // The runner is detaching; the actual reclaim is delegated to the
    // supervisor (via the bridge's dispose → reclaimAll), so the retryable
    // obligation this runner carried is no longer this runner's to hold.
    this.pendingReclaim = false;
    this.state = "idle";
    this.run = null;
    this.wakeWaiters();
    return cancelled;
  }

  // -------------------------------------------------------------------------

  private onFrame(frame: OmpFrame): void {
    if (frame.type === "extension_ui_request") {
      const ack = parseTurnAckNotice(frame);
      if (ack) {
        this.handleTurnAck(ack);
        return;
      }
      const refusal = parseStartRefusalNotice(frame);
      if (refusal) {
        this.handleStartRefusal(refusal);
        return;
      }
      const failure = parseTurnFailureNotice(frame);
      if (failure) {
        this.handleTurnFailure(failure);
        return;
      }
      const classified = classifyUiRequest(frame);
      if (!classified) return;
      if (classified.kind === "approval" || classified.kind === "question") {
        // A dialog belongs to the run that raised it. With no run in flight —
        // not started, already ended, or stopping — it can never be answered
        // into anything, so it is refused immediately: presenting it would
        // create a card whose decision the runtime has no turn to apply to.
        if (this.state !== "running") {
          this.ui.decline(
            classified,
            this.state === "stopping"
              ? "the run was stopping when the dialog arrived"
              : "no run is active for this dialog",
          );
          for (const record of this.ui.records().slice(-1)) this.onUiRecord?.(record);
          return;
        }
        // The free-text dialog an `ask` question raises once the user typed an
        // answer: the text is already known, so it is answered, not presented.
        if (this.ui.answerFollowUp(classified)) {
          for (const record of this.ui.records().slice(-1)) this.onUiRecord?.(record);
          return;
        }
        this.ui.observe(frame);
        this.generationsWithDialogs.add(this.ui.currentGeneration());
        this.onUiRequest?.(classified, {
          sessionId: this.sessionId,
          generation: this.ui.currentGeneration(),
        });
        for (const record of this.ui.records().slice(-1)) this.onUiRecord?.(record);
        return;
      }
      const request = this.ui.observe(frame);
      if (request?.kind === "cancel") {
        // The runtime withdrew its own request; the dialog disappears from the
        // runtime's side, so the desktop must forget it too.
        this.onUiClosed?.(request.targetId, "the runtime retracted its request");
      }
      for (const record of this.ui.records().slice(-1)) this.onUiRecord?.(record);
      return;
    }

    // Host tool frames belong to the host-tool bridge, never to the event
    // converter. A call is bound to the active run (a call with none is failed
    // closed by the bridge); a cancel is correlated by `targetId` only.
    if (frame.type === "host_tool_call") {
      this.hostTools.handleCall(
        frame,
        this.state === "running" && this.run
          ? {
              sessionId: this.sessionId,
              turnId: this.run.turnId,
              generation: this.run.generation,
              hostTurnId: this.run.hostTurnId,
            }
          : null,
      );
      return;
    }
    if (frame.type === "host_tool_cancel") {
      this.hostTools.handleCancel(frame);
      return;
    }

    // The parent `task` tool is the delegation node: capture its identity and
    // augment its result with the delegation fields the renderer reads. The
    // capture happens before the idle check so a child's terminal frame can
    // still find its owning turn after the parent turn has closed.
    if (frame.type === "tool_execution_start" && frame.toolName === "task") {
      const toolCallId = stringField(frame.toolCallId);
      if (toolCallId) {
        this.subagents.observeTaskStart(toolCallId, frame.args);
        if (this.run) {
          this.taskCallTurn.set(toolCallId, { generation: this.run.generation, turnId: this.run.turnId });
          if (this.taskCallTurn.size > 256) {
            const oldest = this.taskCallTurn.keys().next().value;
            if (oldest !== undefined) this.taskCallTurn.delete(oldest);
          }
        }
      }
    }
    if (frame.type === "tool_execution_end" && frame.toolName === "task") {
      const toolCallId = stringField(frame.toolCallId);
      if (toolCallId) {
        frame = { ...frame, result: this.subagents.augmentTaskResult(toolCallId, frame.result) };
      }
    }

    // Subagent frames are owned by the tracker, never by the parent converter.
    if (subagentFrameKind(frame) !== null) {
      this.handleSubagentFrame(frame);
      return;
    }

    if (this.state === "idle") {
      // A frame that arrives with no run in flight belongs to a run that was
      // already closed: attributing it to whatever runs next is exactly the
      // cross-run contamination the generation exists to prevent.
      if (frame.type === "agent_end" && frame.isTerminal !== false) this.failedRunEnd?.settle(true);
      this.lateFrames += 1;
      return;
    }
    let events: AgentEvent[];
    // An admitted control command must settle before a successor turn may
    // start. A non-terminal native end belongs to its queued continuation.
    if (frame.type === "agent_end" && frame.isTerminal !== false && this.steeringInFlight) {
      this.deferredTerminal = frame;
      return;
    }
    if (frame.type === "agent_start" && this.run?.started) return;
    if (frame.type === "auto_retry_start" || frame.type === "auto_retry_end") {
      this.onAutoRetry(frame);
      return;
    }
    try {
      events = this.converter.convert(frame);
    } catch (error) {
      this.emitEnvelope({
        sessionId: this.sessionId,
        ...(this.run ? { turnId: this.run.turnId } : {}),
        ts: this.now(),
        event: {
          type: "error",
          error: appError("OMP_EVENT_UNROUTABLE", describe(error), { frameType: String(frame.type) }),
        },
      });
      return;
    }
    // The retried request is answering: the retry status gives way to its stream.
    if (this.retryActivity && events.some((event) => event.type === "message_start" && event.message.role === "assistant")) {
      this.retryActivity = null;
      events.push({ type: "status", status: { sessionId: this.sessionId, ...this.status() } });
    }
    for (const event of events) {
      if (event.type === "status" && this.run) event.status.currentTurnId = this.run.turnId;
      this.trackRunState(event);
      this.emitEnvelope({
        sessionId: this.sessionId,
        ...(this.run ? { turnId: this.run.turnId } : {}),
        ts: this.now(),
        event,
      });
      if (event.type === "agent_start" && this.run) {
        this.emitEnvelope({ sessionId: this.sessionId, turnId: this.run.turnId, ts: this.now(), event: {
          type: "status", status: { sessionId: this.sessionId, ...this.status() },
        } });
      }
      if (event.type === "agent_end") {
        // The run is over: any dialog it raised can no longer be answered into
        // it, so it is cancelled rather than left pending for the next run.
        this.cancelOpenDialogs("the run ended before the dialog was answered");
        this.closeRun(this.run?.generation ?? 0, this.state === "stopping" ? "aborted" : "completed");
      }
    }
  }

  /**
   * Reflect OMP's provider retry in the run's status.
   *
   * `auto_retry_start` withdraws the failed attempt it supersedes and shows
   * the retry (attempt, backoff, error); `auto_retry_end` clears it. Either way
   * one `status` event carries the change, the same channel `agent_start` uses.
   */
  private onAutoRetry(frame: OmpFrame): void {
    const events: AgentEvent[] = [];
    if (frame.type === "auto_retry_start") {
      events.push(...this.converter.retractFailedAttempt());
      this.retryActivity = retryActivityFromFrame(frame as Record<string, unknown>, this.now());
    } else {
      this.retryActivity = null;
    }
    events.push({ type: "status", status: { sessionId: this.sessionId, ...this.status() } });
    for (const event of events) {
      this.emitEnvelope({
        sessionId: this.sessionId,
        ...(this.run ? { turnId: this.run.turnId } : {}),
        ts: this.now(),
        event,
      });
    }
  }

  /** Route one validated subagent frame and emit its syntheses. */
  private handleSubagentFrame(frame: OmpFrame): void {
    const kind = subagentFrameKind(frame);
    let syntheses: SubagentSynthesis[] = [];
    if (kind === "subagent_lifecycle") {
      const parsed = parseSubagentLifecycleFrame(frame);
      if (!parsed) {
        this.malformedSubagentFrames += 1;
        return;
      }
      syntheses = this.subagents.handleLifecycle(parsed.payload);
    } else if (kind === "subagent_progress") {
      const parsed = parseSubagentProgressFrame(frame);
      if (!parsed) {
        this.malformedSubagentFrames += 1;
        return;
      }
      this.subagents.handleProgress(parsed.payload);
      return;
    } else {
      const parsed = parseSubagentEventFrame(frame);
      if (!parsed) {
        this.malformedSubagentFrames += 1;
        return;
      }
      syntheses = this.subagents.handleEvent(parsed.payload);
    }
    for (const synthesis of syntheses) this.emitSynthesis(synthesis);
  }

  /** Emit one tracker synthesis, attributed to its owning turn. */
  private emitSynthesis(synthesis: SubagentSynthesis): void {
    const owner = synthesis.owningToolCallId ?? synthesis.parentToolCallId;
    const turn = owner ? this.taskCallTurn.get(owner) : undefined;
    if (owner && !turn) {
      // The owning task call has no recorded turn. Attributing this to the
      // current run would contaminate a newer generation, so it is dropped
      // rather than guessed.
      return;
    }
    this.emitEnvelope({
      sessionId: this.sessionId,
      ...(turn ? { turnId: turn.turnId } : {}),
      ts: this.now(),
      event: synthesis.event,
      ...(synthesis.parentToolCallId ? { parentToolCallId: synthesis.parentToolCallId } : {}),
      ...(synthesis.agentName ? { agentName: synthesis.agentName } : {}),
    });
  }

  /**
   * Honor one structured start refusal from the desktop gate.
   *
   * The gate's `before_agent_start` handler runs before the provider request,
   * so a genuine refusal can only describe the generation currently awaiting
   * its start. Attribution is therefore: the descriptor must name the native
   * session this entry owns, carry the turn token this run armed through the
   * fence, the fence must be acknowledged, and the live run must not have
   * emitted `agent_start` yet. Anything else is counted and ignored — a
   * delegate's refusal (its own native id), a duplicate delivery, an unseen
   * delayed descriptor from an earlier generation (an older token), or a
   * signal that lost the race with the start must never close a newer
   * generation. The run lifecycle closes a generation at most once, and the
   * terminal error envelope carries the refused turn's own id, so the desktop
   * clears exactly that turn instead of leaving it running.
   */
  private handleStartRefusal(refusal: OmpStartRefusal): void {
    const expected = this.nativeSessionIdentity?.() ?? null;
    const run = this.run;
    if (
      expected === null ||
      refusal.sessionId !== expected ||
      this.state !== "running" ||
      !run ||
      run.started ||
      !run.fenceArmed ||
      refusal.turnToken !== run.turnToken
    ) {
      this.ignoredStartRefusals += 1;
      return;
    }
    this.startRefusals += 1;
    this.closeGeneration(run.generation, "the desktop runtime state refused the turn", {
      error: appError("OMP_RUNTIME_STATE_REFUSED", refusal.reason, {
        refusalId: refusal.refusalId,
        code: refusal.code,
        at: refusal.at,
      }),
      // The runtime emitted no terminal agent event for the aborted start, so
      // the desktop needs this one even though the refused turn never
      // presented a dialog.
      whenCardsPresented: false,
    });
  }

  /**
   * Honor one structured mid-turn failure from the desktop gate (M5/T20-D).
   *
   * A failed host-confirmed mode transition aborts the live run, but a plain
   * `agent_end` would be read as a *completed* turn. This descriptor is the
   * formal signal that the started generation failed: it must name the native
   * session this entry owns, carry the turn token this run armed through the
   * fence, and arrive while the run is live and running (a run already being
   * stopped is closed by the stop path instead; a delegate's signal names its
   * own native id and is ignored). Anything else is counted and ignored, so a
   * duplicate, a stale descriptor from an earlier generation (an older token),
   * or a replay can never close a newer generation. The close emits one
   * terminal `error` envelope and announces the turn end as `error`, so the
   * bridge settles the durable host turn as failed and the next prompt
   * recovers from the authoritative host row.
   */
  private handleTurnFailure(failure: OmpTurnFailure): void {
    const expected = this.nativeSessionIdentity?.() ?? null;
    const run = this.run;
    if (
      expected === null ||
      failure.sessionId !== expected ||
      this.state !== "running" ||
      !run ||
      !run.fenceArmed ||
      failure.turnToken !== run.turnToken
    ) {
      this.ignoredTurnFailures += 1;
      return;
    }
    this.turnFailures += 1;
    this.closeGeneration(run.generation, "the desktop failed the turn after a mode transition error", {
      error: appError("OMP_RUNTIME_TURN_FAILED", failure.reason, {
        failureId: failure.failureId,
        code: failure.code,
        at: failure.at,
      }),
      // The runtime was aborted inside the tool result handler, so the turn
      // already presented its rows; the desktop still needs the terminal error
      // to settle the durable host turn as failed.
      whenCardsPresented: false,
    });
    // The desktop closed the run before the runtime's aborted loop ended, so
    // its own `agent_end` is still on the way, unless steering already held
    // it back (that frame was received and is dropped with the run).
    if (!this.deferredTerminal) this.expectFailedRunEnd();
  }

  private expectFailedRunEnd(): void {
    let settle: (settled: boolean) => void = () => undefined;
    const settled = new Promise<boolean>((resolve) => {
      settle = resolve;
    });
    const pending = {
      settled,
      settle: (value: boolean) => {
        if (this.failedRunEnd === pending) this.failedRunEnd = null;
        settle(value);
      },
    };
    this.failedRunEnd = pending;
  }

  /**
   * Wait for the runtime to end a run the desktop already failed.
   *
   * A structured turn failure closes the generation at once, but the runtime
   * is still unwinding the aborted loop and emits its own `agent_end` after.
   * A prompt sent before that terminal lands in the dying loop: the runtime
   * consumes it without calling the model, and the stale `agent_end` closes
   * the new generation as completed. The next prompt therefore waits for that
   * terminal; if it does not come, the run is aborted once more, and a run
   * that still does not end refuses this prompt (visibly) instead of
   * swallowing it. The refusal is one-shot, so a resend is not held again.
   */
  private async settleFailedRun(): Promise<void> {
    const pending = this.failedRunEnd;
    if (!pending) return;
    const within = (ms: number) =>
      new Promise<"ended" | "released" | "timeout">((resolve) => {
        const timer = setTimeout(() => resolve("timeout"), ms);
        void pending.settled.then((ended) => {
          clearTimeout(timer);
          resolve(ended ? "ended" : "released");
        });
      });
    const released = () => new OmpRuntimeError("stopping", "the session runner was closed while the previous turn was ending");
    let outcome = await within(this.turnFailureSettleTimeoutMs);
    if (outcome === "ended") return;
    if (outcome === "released") throw released();
    try {
      await this.runtime.request({ type: "abort" }, { timeoutMs: this.abortTimeoutMs });
    } catch {
      // Whether the abort was answered or not, the terminal decides below.
    }
    outcome = await within(this.turnFailureSettleTimeoutMs);
    if (outcome === "ended") return;
    if (outcome === "released") throw released();
    if (this.failedRunEnd === pending) this.failedRunEnd = null;
    throw new OmpRuntimeError(
      "not-started",
      "the previous turn has not finished ending in the runtime; send the message again",
    );
  }

  private trackRunState(event: AgentEvent): void {
    if (!this.run) return;
    if (event.type === "agent_start") {
      this.run.started = true;
      return;
    }
    if (event.type === "tool_start" && event.toolName === "bash") {
      this.bashCallIds.add(event.toolCallId);
      this.run.bashOpen = true;
      return;
    }
    if (event.type === "tool_end" && this.bashCallIds.delete(event.toolCallId)) {
      // Only the bash calls that are still open count: a parallel tool
      // finishing must not clear the flag for a command that is still running.
      this.run.bashOpen = this.bashCallIds.size > 0;
    }
  }

  private onTransportFailure(error: OmpRuntimeError): void {
    // A dead transport ends the run *and* everything waiting on a dialog: the
    // desktop must see one definite failure rather than a turn that hangs.
    const cancelled = this.ui.open().length;
    this.hostTools.cancelAll(`the runtime transport failed: ${error.code}`);
    const run = this.run;
    this.closeGeneration(
      run?.generation ?? this.ui.currentGeneration(),
      `the runtime transport failed: ${error.code}`,
      {
        error: appError(`OMP_${error.code.toUpperCase().replace(/-/g, "_")}`, error.message, {
          detail: error.detail,
          cancelledRequests: cancelled,
        }),
        // A dead runtime is a failure of the run itself: the desktop is told
        // even when no dialog was involved.
        whenCardsPresented: false,
      },
    );
  }

  /**
   * Emit the one event that tells the desktop this run is over.
   *
   * The transcript's terminal events (`agent_end`, `error`) are what the store
   * clears a session's pending permissions and asks on, so a run that presented
   * a dialog and then failed must emit exactly one of them — otherwise the card
   * the user can see stays queued for a run that no longer exists. Emitting is
   * idempotent per generation: a prompt failure and a transport failure can
   * race, and the user must not see two errors for one failure.
   */
  private signalTerminal(generation: number, error: AppError): void {
    if (this.terminalSignalled.has(generation)) return;
    this.terminalSignalled.add(generation);
    if (this.terminalSignalled.size > 16) {
      const oldest = this.terminalSignalled.values().next().value;
      if (oldest !== undefined) this.terminalSignalled.delete(oldest);
    }
    this.emitEnvelope({
      sessionId: this.sessionId,
      ...(this.run && this.run.generation === generation ? { turnId: this.run.turnId } : {}),
      ts: this.now(),
      event: { type: "error", error },
    });
  }

  /**
   * Close one generation: cancel its dialogs, forget the run, go idle.
   *
   * Idempotent on purpose — a prompt failure and a transport failure can race,
   * and the second caller must not write a second cancellation or re-close a
   * run that is already gone.
   */
  private closeGeneration(
    generation: number,
    reason: string,
    failure: { error: AppError; whenCardsPresented: boolean } | null = null,
  ): void {
    const presented = this.generationsWithDialogs.delete(generation);
    const open = this.ui.open();
    if (open.length > 0) this.cancelOpenDialogs(reason);
    // A generation that already ended is never told twice. The terminal error
    // exists to withdraw a run the desktop can still see; a transport failure
    // that arrives while the bridge reclaims the runtime for a rebuild already
    // describes a *closed* run, and emitting an error there would attach a
    // second terminal to a turn the desktop reported as completed.
    if (failure && generation > this.lastClosedGeneration && (!failure.whenCardsPresented || presented)) {
      // The run's dialogs are gone, so the desktop needs the terminal event that
      // withdraws them; the failure itself is reported either way by the caller
      // that received the exception.
      this.signalTerminal(generation, failure.error);
    }
    if (this.run?.generation === generation || this.state !== "idle") {
      this.closeRun(generation, "error");
    }
    // A concurrent path already closed the run; the dialogs (if any survived it)
    // were cancelled above, so there is nothing left to do.
  }

  private closeRun(generation: number, reason: "completed" | "aborted" | "error"): void {
    // A completion (or failure) that names an older generation must never close
    // a run this runner has already superseded: `agent_end` and the prompt/
    // transport failure paths carry the generation they end, and only that
    // generation's run may be cleared. With no run in flight the close is
    // already a no-op, but it still resets the shared fields so a late terminal
    // signal cannot resurrect or leave stale state behind.
    if (this.run && this.run.generation !== generation) return;
    const closed = this.run !== null;
    const turnId = this.run?.turnId;
    // The durable host turn this run was created with (M5/T20-B2 review
    // repair): read before the record is cleared, so the announcement carries
    // the run's own binding even when the terminal arrives before the prompt
    // request's response was delivered.
    const hostTurnId = this.run?.hostTurnId ?? null;
    // A handshake still waiting for its acknowledgment cannot outlive the run
    // it belongs to: settling it false makes `armTurnFence` fail closed
    // instead of holding the prompt open until the fence timeout.
    this.pendingTurnAck?.settle(false);
    this.lastClosedGeneration = Math.max(this.lastClosedGeneration, generation);
    this.state = "idle";
    this.run = null;
    this.retryActivity = null;
    this.bashCallIds.clear();
    // A binding whose user frame never arrived dies with its run: a later
    // prompt must not be re-keyed onto the row of a prompt that was refused.
    this.converter.discardAdoptedUserMessageId();
    this.generationsWithDialogs.delete(generation);
    // The turn is over: a host tool call still executing can no longer feed a
    // result into it, so it is aborted here rather than answered late — and
    // the generation's at-most-once record is reclaimed, because a frame that
    // arrives after this point has no owning run and fails closed instead.
    this.hostTools.cancelAll("the run ended");
    this.hostTools.closeGeneration(generation);
    if (closed && turnId) this.signalTurnEnd(generation, turnId, reason, hostTurnId);
    this.wakeWaiters();
  }

  /**
   * Announce one turn's end, at most once per generation.
   *
   * The monotonic guard is replay-proof: generations only increase and only
   * the live run ever closes, so a repeated terminal for an old generation can
   * never pass it. The callback is isolated — a throwing announcement must not
   * block the run close or the event fan-out.
   */
  private signalTurnEnd(
    generation: number,
    turnId: string,
    reason: "completed" | "aborted" | "error",
    hostTurnId: string | null,
  ): void {
    if (!this.onTurnEnd || generation <= this.lastTurnEndGeneration) return;
    this.lastTurnEndGeneration = generation;
    try {
      this.onTurnEnd({ sessionId: this.sessionId, turnId, reason, hostTurnId });
    } catch {
      // The announcement is advisory: its failure is swallowed so the close
      // path and the renderer's event fan-out are never held up by it.
    }
  }

  /** Wait until the turn reports completion, bounded by `convergeTimeoutMs`. */
  private async waitForConvergence(generation: number): Promise<boolean> {
    const deadline = this.now() + this.convergeTimeoutMs;
    while (this.now() < deadline) {
      if (this.runClosed(generation)) return true;
      const remaining = Math.max(0, deadline - this.now());
      await this.waitForChange(Math.min(250, remaining));
    }
    return this.runClosed(generation);
  }

  /**
   * True when this run is over.
   *
   * Read through a method, not inline: the state changes while this waits, and
   * a narrowed property read would keep the value the loop started with.
   */
  private runClosed(generation: number): boolean {
    return this.state === "idle" || this.run?.generation !== generation;
  }

  private waitForChange(timeoutMs: number): Promise<boolean> {
    if (timeoutMs <= 0) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(wake);
        resolve(false);
      }, timeoutMs);
      const wake = () => {
        clearTimeout(timer);
        resolve(true);
      };
      this.waiters.add(wake);
    });
  }

  private wakeWaiters(): void {
    for (const wake of [...this.waiters]) wake();
    this.waiters.clear();
  }

  /** Frames a closed run received after it ended, for the validation report. */
  lateFrameCount(): number {
    return this.lateFrames;
  }

  private throwIfDisposed(): void {
    if (this.disposed) {
      throw new OmpRuntimeError("stopping", `the session runner is closed (${this.disposed.code})`);
    }
  }

  /**
   * Fail closed when the subagent subscription never came up: a list/read with
   * the subscription off would present a partial picture (lifecycle/progress
   * frames may still arrive, but the event stream is unwired). The prompt is
   * unaffected; only the child-surface feature is unavailable.
   */
  private requireSubagentSubscription(): void {
    if (this.subagentSubscription === "off") {
      throw new OmpRuntimeError(
        "capability-unavailable",
        "the subagent event subscription is unavailable; child list/read cannot present a complete picture",
      );
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A non-empty string value, or undefined. */
function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * The command list `get_available_commands` must return for the turn fence: a
 * bounded array of entries with a non-empty name and a source. Anything else
 * is a malformed response, which fails the fence closed rather than guessing
 * that the handshake command is registered.
 */
function parseAdvertisedCommands(data: unknown): Array<{ name: string; source: string }> | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  if (!("commands" in data)) return null;
  const commands = data.commands;
  if (!Array.isArray(commands) || commands.length > 512) return null;
  const parsed: Array<{ name: string; source: string }> = [];
  for (const entry of commands) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null;
    if (!("name" in entry) || !("source" in entry)) return null;
    const { name, source } = entry;
    if (typeof name !== "string" || name.length === 0) return null;
    if (typeof source !== "string") return null;
    parsed.push({ name, source });
  }
  return parsed;
}

const { createPlanRuntime } = await import("../../electron/main/runtime/plans.ts");
const { createSessionCoordination } = await import("../../electron/main/runtime/session-coordination.ts");
const { createEngineRouter } = await import("../../electron/main/runtime/engine-router.ts");

/** The production plan runtime over the real host and the real OMP bridge. */
export function buildPlanRuntime({ host, bridge, getBroker = () => null }) {
  const runtimeState = { host, sidecar: null, get agentHostBridge() { return getBroker(); } };
  const activeTurns = new Map();
  const coordination = createSessionCoordination({
    activeTurns,
    getMainWindow: () => null,
    getViewingSessionId: () => null,
  });
  const engineRouter = createEngineRouter({
    status: (engine) => ({
      engine,
      phase: "running",
      runtimeVersion: "18.3.0",
      protocolVersion: 2,
      reason: null,
      capabilities: {},
    }),
    sessionEngine: async (sessionId) => {
      const { session } = await host.call("session.get", { id: sessionId });
      return session?.engine ?? "pi";
    },
  });
  const planRuntime = createPlanRuntime({
    runtimeState,
    getEngineRouter: () => engineRouter,
    getOmpSessions: () => bridge,
    planState: { approvedExecutionDrain: null },
    logger: { app: () => undefined },
    sendToRenderer: () => undefined,
    coordination,
    scheduledRunsBySession: new Map(),
    activeToolCalls: new Map(),
    planSubmissionTurnIds: new Set(),
    approvedExecutionIdsBySession: new Map(),
    claimedExecutionSessions: new Map(),
    approvedExecutionTurns: new Map(),
    startedApprovedExecutions: new Set(),
    finishedApprovedExecutions: new Set(),
    dispatchingApprovedExecutions: new Set(),
    inFlightExecutionFinishes: new Set(),
    pendingExecutionFinishes: new Map(),
    announceTurnEnded: () => undefined,
    emitAgentEvent: () => undefined,
    acquireSessionOperation: coordination.acquireSessionOperation,
    resolveAgentRuntimeLaunch: async () => {
      throw new Error("the Pi launch path must not be used for an OMP session");
    },
    isQuitting: () => false,
  });
  return planRuntime;
}

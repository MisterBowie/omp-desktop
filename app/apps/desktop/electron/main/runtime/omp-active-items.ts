import { applyMessageUpdate, type AgentEventEnvelope, type RacpItemSummary, type UiMessage } from "@pi-desktop/shared";

/** The OMP owner keeps only open rows, including delegates, across broker reconnections. */
export class OmpActiveItems {
  private readonly rows = new Map<string, RacpItemSummary>();

  observe({ event, turnId, parentToolCallId, agentName, ts }: AgentEventEnvelope) {
    if (event.type === "agent_end" || event.type === "error") {
      if (!parentToolCallId) this.rows.clear();
      return;
    }
    if (event.type === "message_end" || event.type === "tool_end") {
      this.rows.delete(event.type === "message_end" ? event.message.id : event.toolCallId);
      return;
    }
    if (event.type === "message_update") {
      const row = this.rows.get(event.message.id);
      if (row) row.content = applyMessageUpdate(row.content as UiMessage, event);
      return;
    }
    if (event.type !== "message_start" && event.type !== "tool_start") return;
    const message = event.type === "message_start";
    const id = message ? event.message.id : event.toolCallId;
    this.rows.set(id, { id, turnId, createdAt: new Date(ts).toISOString(), parentToolCallId, agentName,
      itemType: message ? "message" : "tool", status: "streaming",
      content: message ? event.message : { toolCallId: id, toolName: event.toolName, args: event.args } });
  }

  snapshot(): RacpItemSummary[] {
    return [...this.rows.values()].map(row => ({ ...row }));
  }
}

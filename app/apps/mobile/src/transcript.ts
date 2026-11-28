import type { AgentEvent, UiMessage } from "@pi-desktop/shared";
import { applyMessageUpdate } from "@pi-desktop/shared/message-stream";
import type { RacpEventEnvelope, RacpItemSummary } from "@pi-desktop/shared/racp";

export type Item = RacpItemSummary & { lookupId?: string };
export function mergeItems(first: Item[], second: Item[]): Item[] {
  const rows = new Map(first.map(row => [row.id, row]));
  for (const row of second) rows.set(row.id, row);
  return [...rows.values()];
}

export function applyItem(rows: Item[], envelope: RacpEventEnvelope): Item[] {
  const payload = envelope.payload as {itemId?: string; liveItemId?: string; historyItemId?: string;
    itemType?: Item["itemType"]; truncated?: boolean; event?: AgentEvent};
  const id = payload.itemId;
  if (!id || !payload.itemType) return rows;
  const event = payload.event;
  const former = payload.liveItemId ?? (event?.type === "user_message_persisted" ? event.optimisticMessageId : id);
  const previous = rows.find(row => row.id === former);
  let content: unknown = previous?.content;
  if (!payload.truncated && event) {
    switch (event.type) {
      case "message_update": content = applyMessageUpdate(previous?.content as UiMessage | undefined, event); break;
      case "message_start": case "message_end": case "user_message_persisted": content = event.message; break;
      case "tool_start": content = {toolName: event.toolName, args: event.args}; break;
      case "tool_update": content = {...previous?.content as object, partialResult: event.partialResult}; break;
      case "tool_end": content = {...previous?.content as object, result: event.result, isError: event.isError}; break;
      default: content = event;
    }
  }
  const row: Item = {id, itemType: payload.itemType, content, status: envelope.kind === "item.completed" ? "completed" : "streaming",
    createdAt: previous?.createdAt ?? envelope.occurredAt, turnId: envelope.turnId, agentName: envelope.agentName,
    parentToolCallId: envelope.parentToolCallId, truncated: payload.truncated, lookupId: payload.historyItemId ?? id};
  return replaceItem(rows, former, row);
}

export function replaceItem(rows: Item[], previous: string, replacement: Item) {
  return mergeItems(rows.map(row => row.id === previous ? replacement : row), [replacement]);
}

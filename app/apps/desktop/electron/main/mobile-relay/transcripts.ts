import { createHash, randomUUID } from "node:crypto";
import { HISTORY_LOCATOR_PREFIX, historyLocator } from "@pi-desktop/shared/history-locator";
import { RacpError } from "@pi-desktop/agent-host";
import { IPC, type RacpItemSummary, type UiMessage } from "@pi-desktop/shared";
import type { SubagentListEntry } from "@pi-desktop/omp-runtime";

export type DesktopInvoke = (channel: string, args: readonly unknown[]) => Promise<unknown>;
export const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
export const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

type NativePage = { messages: UiMessage[]; messageStart: number; replacedLiveMessageIds?: string[] };
type ChildPage = { messages: UiMessage[]; cursor: { fromByte: number; nextByte: number; reset: boolean }; recordingId: string; recordingSize: number };
type ChildCursor = { session: string; child: string; from: number; consumed: number; prefix: string; recording: string; size: number };
type ListCursor = { session: string; last: string };

function item(message: UiMessage): RacpItemSummary {
  const { id, role, createdAt, parentToolCallId, agentName } = message;
  const result = message.toolResult as {truncated?: boolean; details?: {truncated?: boolean}} | undefined;
  const truncated = message.truncated || result?.truncated === true || result?.details?.truncated === true;
  return { id, ...(truncated ? { truncated: true } : {}), itemType: role === "tool" ? "tool" : "message", createdAt, status: "completed",
    ...(parentToolCallId ? { parentToolCallId } : {}), ...(agentName ? { agentName } : {}), content: message };
}

export function boundedItem(row: RacpItemSummary, budget: number): RacpItemSummary {
  if (bytes(row) <= budget) return row;
  const message = row.content as UiMessage | undefined;
  const preview = typeof message?.content === "string" ? Array.from(message.content.slice(0, 400)).slice(0, 160).join("") : "";
  const summary = { ...row, truncated: true, content: { truncated: true, ...(message?.role ? { role: message.role } : {}),
    ...(message?.toolCallId ? { toolCallId: message.toolCallId } : {}), ...(message?.isError ? { isError: true } : {}),
    ...(bytes(preview) + 400 < budget ? { preview } : {}) } };
  if (bytes(summary) > budget) throw new RacpError("PAYLOAD_TOO_LARGE", "item identity exceeds receive budget");
  return summary;
}

export function createMobileTranscripts(invoke: DesktopInvoke) {
  const cursors = new Map<string, ChildCursor | ListCursor>();
  function remember(cursor: ChildCursor | ListCursor) {
    const token = randomUUID();
    cursors.set(token, cursor);
    if (cursors.size > 4096) cursors.delete(cursors.keys().next().value!);
    return token;
  }
  const expired = () => new RacpError("CURSOR_EXPIRED", "the native recording boundary is unavailable");
  const list = (sessionId: string) => invoke(IPC.invoke.ompSubagentList, [sessionId]) as Promise<SubagentListEntry[]>;
  return {
    async history(sessionId: string, p: { itemId?: string; beforeItemId?: string; limit?: number }, budget: number) {
      const limit = Math.min(p.limit ?? 100, 200);
      const anchor = p.itemId ?? p.beforeItemId;
      const result = await invoke(IPC.invoke.sessionGet, [{ id: sessionId, messageLimit: p.itemId ? 1 : anchor ? limit * 2 + 1 : limit,
        ...(anchor ? { messageAround: anchor } : {}) }]) as { session?: NativePage };
      const page = result?.session;
      if (!page || !Array.isArray(page.messages) || !Number.isInteger(page.messageStart)) {
        throw new RacpError("AGENT_UNAVAILABLE", "native history is unavailable");
      }
      const index = anchor ? page.messages.findIndex(row => row.id === anchor ||
        (anchor.startsWith(HISTORY_LOCATOR_PREFIX) && historyLocator(sessionId, row) === anchor)) : page.messages.length;
      if (index < 0) throw expired();
      if (p.itemId) return { items: [boundedItem(item(page.messages[index]!), budget)], hasMore: false };
      const items: RacpItemSummary[] = [];
      let remaining = budget;
      for (let i = index - 1; i >= 0 && items.length < limit; --i) {
        const row = boundedItem(item(page.messages[i]!), budget);
        const size = bytes(row) + 1;
        if (size > remaining && items.length) break;
        items.unshift(row);
        remaining -= size;
      }
      return { items, hasMore: page.messageStart + index > items.length,
        ...(anchor ? {} : { replacedLiveMessageIds: page.replacedLiveMessageIds ?? [] }) };
    },
    async children(sessionId: string, cursor: string | undefined, limit: number, budget: number) {
      const rows = (await list(sessionId)).map(({ id, parentToolCallId, agent, status }) => ({ id, parentToolCallId, name: agent, status }))
        .sort((a, b) => a.id.localeCompare(b.id));
      const boundary = cursor ? cursors.get(cursor) : undefined;
      if (cursor && (!boundary || !("last" in boundary) || boundary.session !== sessionId)) throw expired();
      const index = boundary && "last" in boundary ? rows.findIndex(row => row.id === boundary.last) : -1;
      if (cursor && index < 0) throw expired();
      const children = [];
      for (const row of rows.slice(index + 1, index + 1 + limit)) {
        if (bytes([row]) > budget && !children.length) throw new RacpError("PAYLOAD_TOO_LARGE", "child identity exceeds frame limit");
        if (bytes([...children, row]) > budget) break;
        children.push(row);
      }
      return { children, ...(index + 1 + children.length < rows.length ?
        { nextCursor: remember({ session: sessionId, last: children.at(-1)!.id }) } : {}) };
    },
    async read(sessionId: string, child: string, cursor: string | undefined, limit: number, budget: number) {
      if (!(await list(sessionId)).some(row => row.id === child)) throw new RacpError("NOT_FOUND", "unknown child");
      const bookmark = cursor ? cursors.get(cursor) : undefined;
      if (cursor && (!bookmark || !("child" in bookmark) || bookmark.child !== child || bookmark.session !== sessionId)) throw expired();
      const pos = bookmark && "child" in bookmark ? bookmark : undefined;
      const read = (fromByte: number) => invoke(IPC.invoke.ompSubagentRead, [{ sessionId, subagentId: child, fromByte, identifyRecording: true }]) as Promise<ChildPage>;
      let page = await read(pos?.from ?? 0);
      let skip = pos?.consumed ?? 0;
      const reset = page.cursor.reset || Boolean(pos && (pos.recording !== page.recordingId || pos.size > page.recordingSize ||
        (skip > 0 && fingerprint(page.messages.slice(0, skip)) !== pos.prefix)));
      if (reset) { page = await read(0); skip = 0; }
      const items: RacpItemSummary[] = [];
      let used = 0;
      for (const msg of page.messages.slice(skip, skip + limit)) {
        const row = boundedItem(item(msg), budget);
        const size = bytes(row) + 1;
        if (items.length && used + size > budget) break;
        items.push(row);
        used += size;
      }
      const consumed = skip + items.length;
      const partial = consumed < page.messages.length;
      const next = partial ? page.cursor.fromByte : page.cursor.nextByte;
      // An EOF cursor can be polled when the child appends another complete entry.
      return { items, reset, nextCursor: remember({ session: sessionId, child, from: next, consumed: partial ? consumed : 0,
        prefix: partial ? fingerprint(page.messages.slice(0, consumed)) : "", recording: page.recordingId, size: page.recordingSize }) };
    },
  };
}

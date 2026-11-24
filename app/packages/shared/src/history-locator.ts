import { createHash } from "node:crypto";
import type { UiMessage } from "./types/messages.js";

// A completed live message has no native entry ID yet. Both writers project
// the same OMP timestamp, role and text. Use a short prefix unaffected by
// either row's display budget and require a unique match on the active branch.
export const HISTORY_LOCATOR_PREFIX = "omp-message-sha256:";
export function historyLocator(sessionId: string, message: UiMessage): string {
  const identity = [sessionId, message.role, message.createdAt, message.providerId, message.modelId,
    message.content.slice(0, 1024), message.thinking?.slice(0, 256)];
  return HISTORY_LOCATOR_PREFIX + createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

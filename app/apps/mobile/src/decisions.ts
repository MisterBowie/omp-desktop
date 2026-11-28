import type { MobileCall } from "@pi-desktop/racp/mobile-client";
import type { RacpInputRequest, RacpPendingPlan } from "@pi-desktop/shared/racp";

export function context(expectedRevision?: number) {
  return {requestId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(), expectedRevision};
}
export function validAnswers(card: RacpInputRequest, answers: (string[] | null)[]) {
  return card.questions.length === answers.length && card.questions.every((q, i) => {
    const picks = answers[i];
    return picks === null || (Array.isArray(picks) && picks.length > 0 && (q.multiSelect || picks.length === 1) &&
      new Set(picks).size === picks.length && picks.every(p => q.options.includes(p) || (q.allowCustom && p.trim().length > 0)));
  });
}

export interface ReviewedPlan extends RacpPendingPlan {markdown: string}
type Segment = ReviewedPlan & {bodyOffset: number; sha256: string; nextBodyCursor?: string};

export async function readPlan(call: MobileCall, plan: RacpPendingPlan, current: () => boolean): Promise<ReviewedPlan> {
  let bodyCursor: string | undefined, digest: string | undefined, offset = 0;
  const parts: string[] = [], seen = new Set<string>();
  const invalid = () => Object.assign(new Error("Plan review changed"), {code: "APPROVAL_STALE"});
  const encoder = new TextEncoder();
  do {
    const page: {plans: Segment[]} = await call("plan/pending", {sessionId: plan.sessionId, bodyCursor});
    const segment = page.plans.find(p => p.approvalId === plan.approvalId);
    if (!current() || !segment || segment.sessionId !== plan.sessionId || segment.version !== plan.version ||
      segment.bodyOffset !== offset || typeof segment.markdown !== "string" ||
      !/^[0-9a-f]{64}$/.test(segment.sha256) || (digest !== undefined && digest !== segment.sha256)) throw invalid();
    digest = segment.sha256;
    offset += encoder.encode(segment.markdown).length;
    parts.push(segment.markdown);
    bodyCursor = segment.nextBodyCursor;
    if (!bodyCursor) {
      const markdown = parts.join("");
      const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(markdown)));
      if (!current() || Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("") !== digest) throw invalid();
      return {...segment, markdown};
    }
    if (!segment.markdown.length || seen.has(bodyCursor)) throw invalid();
    seen.add(bodyCursor);
  } while (bodyCursor);
  throw invalid();
}

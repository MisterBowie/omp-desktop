import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { IPC } from "@pi-desktop/shared";
import { stopped, tool, until } from "./fixture.mjs";

export const sessionLimits = {maxFrameBytes: 8192, replayWindowEvents: 256};
export const askTurn = () => tool(randomUUID(), "ask", {questions: [{id: "q", question: "Choose an entry",
  options: [{label: "A"}, {label: "B"}]}]});
export const writeTurn = () => tool(randomUUID(), "write", {path: "sample-output", content: "accepted"});
export const planText = "# Proposed change\n" + "A review paragraph. 审阅。\n".repeat(1050);
export const planTurn = () => tool(randomUUID(), "SubmitPlan", {title: "Review change", question: "Proceed?", markdown: planText});

export function settled(f, previous) {
  return until(() => f.terminal.length > previous && !f.bridge.isBusy(f.id), "desktop turn settled", 45000);
}
export async function seedSession(f) {
  writeFileSync(join(f.project, "sample.txt"), "read-only fixture");
  writeFileSync(join(f.project, "history.txt"), "History sample. ".repeat(550));
  const history = Array.from({length: 4}, (_, i) => tool("history-read-" + i, "read", {path: "history.txt"}));
  f.provider.routeBySession({parent: [tool("parent-task", "task", {context: "Read the sample",
    tasks: [{task: "MR4B-CHILD read the sample", agent: "task", name: "Scout1"}]}), ...history, stopped],
    subagents: [{marker: "MR4B-CHILD", turns: [tool("child-read", "read", {path: "sample.txt"}), stopped]}]});
  await f.invoke(IPC.invoke.agentPrompt, [{sessionId: f.id, content: "Delegate a read"}]);
  await settled(f, 0);
}

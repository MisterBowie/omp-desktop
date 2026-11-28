import assert from "node:assert/strict";
import test from "node:test";
import { IPC } from "@pi-desktop/shared";
import { fixture, stopped } from "./fixture.mjs";
import { settled } from "./session-seed.mjs";

test("E2E-MOBILE-session-on-device / desktop chat with relay disabled", {timeout: 60000}, async t => {
  const f = await fixture({desktopOnly: true});
  t.after(f.close);
  assert.equal(f.relay().state().enabled, false);
  f.provider.script([stopped]);
  await f.invoke(IPC.invoke.agentPrompt, [{sessionId: f.id, content: "Local-only turn"}]);
  await settled(f, 0);
  assert.equal(f.terminal[0].reason, "completed");
  assert.equal(f.provider.requests.length, 1);
  assert.equal(f.connectionsOpened(), 0);
});

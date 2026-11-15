import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createServer } from "vite";
import { installMinimalDom, restoreGlobals } from "./helpers/react-dom-test-env.mjs";
import { readComposerSource } from "./helpers/source-contracts.mjs";

/*
 * A follow-up queued during a running turn leaves the composer empty, so the
 * steering shortcut had no draft and did nothing. With an empty composer it
 * now sends the first waiting row now, through the same store action as that
 * row's Send now. Ported from upstream PI-Desktop 5dfa023d (#1921).
 */

async function viteServer(t) {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => server.close());
  return server;
}

function queuedFixture(overrides) {
  return {
    id: "prompt-1",
    sessionId: "session-a",
    content: "follow up",
    draft: { text: "", fileReferences: [] },
    createdAt: 1,
    ...overrides,
  };
}

test("next sendable queued prompt skips saving and already promoted rows", async (t) => {
  const server = await viteServer(t);
  const { nextSendableQueuedPrompt } = await server.ssrLoadModule("/src/lib/queued-prompts.ts");

  assert.equal(nextSendableQueuedPrompt([]), undefined);
  const waiting = queuedFixture({ id: "prompt-waiting" });
  assert.equal(
    nextSendableQueuedPrompt([
      queuedFixture({ id: "pending:1" }),
      queuedFixture({ id: "prompt-promoted", priority: 0 }),
      waiting,
    ]),
    waiting,
  );
  assert.equal(
    nextSendableQueuedPrompt([
      queuedFixture({ id: "pending:1" }),
      queuedFixture({ id: "prompt-promoted", priority: 0 }),
    ]),
    undefined,
  );
});

test("mounted: the submit path promotes a waiting row only for an empty, unblocked steer", async (t) => {
  const server = await viteServer(t);
  const previous = installMinimalDom();
  window.piDesktop = { platform: "darwin", on: () => () => {}, invoke: async () => ({ ok: true, data: null }) };
  const { useComposerSubmit } = await server.ssrLoadModule("/src/features/chat/composer/hooks/useComposerSubmit.ts");

  const calls = [];
  const waiting = queuedFixture({ id: "prompt-waiting" });
  const queuedPrompts = [
    queuedFixture({ id: "pending:1" }),
    queuedFixture({ id: "prompt-promoted", priority: 0 }),
    waiting,
  ];
  const controller = { current: null };
  function Fixture(props) {
    controller.current = useComposerSubmit({
      value: "",
      draftKey: "session-a",
      activeSessionId: "session-a",
      thinkingLevel: undefined,
      modelReady: true,
      sendBlocked: false,
      pasting: false,
      activeFileReferences: [],
      t: (key) => key,
      showToast() {},
      queuedPrompts,
      sendPrompt: async (...args) => { calls.push(["prompt", ...args]); return true; },
      steerPrompt: async (...args) => { calls.push(["steer", ...args]); return true; },
      sendQueuedNow: async (id) => { calls.push(["queued", id]); },
      draft: {
        ref: { current: null },
        draftSnapshot: (text) => ({ text, fileReferences: [] }),
        clearDraftForKey: (...args) => calls.push(["clear", ...args]),
        restoreDraftForKey: (...args) => calls.push(["restore", ...args]),
        setValue() {},
        setCursor() {},
      },
      ...props,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const submitWith = async (props, steering) => {
    calls.length = 0;
    await act(async () => root.render(createElement(Fixture, props)));
    await act(async () => controller.current.submit(steering));
    return [...calls];
  };

  try {
    // An empty steer skips the saving and promoted rows and sends the waiting one.
    assert.deepEqual(await submitWith({}, true), [["queued", waiting.id]]);
    // An empty ordinary send still does nothing.
    assert.deepEqual(await submitWith({}, false), []);
    // A blocked composer promotes nothing.
    assert.deepEqual(await submitWith({ sendBlocked: true }, true), []);
    // A queue with nothing left to move promotes nothing.
    assert.deepEqual(await submitWith({ queuedPrompts: queuedPrompts.slice(0, 2) }, true), []);
    // A visible draft takes precedence: it is steered and the queue is untouched.
    const steered = await submitWith({ value: "draft text" }, true);
    assert.equal(steered[0]?.[0], "clear");
    assert.equal(steered[1]?.[0], "steer");
    assert.equal(steered.some((call) => call[0] === "queued"), false);
  } finally {
    await act(async () => root.unmount());
    restoreGlobals(previous);
  }
});

test("the composer hands the session queue and Send now to the submit hook", async () => {
  const composer = await readComposerSource();
  const submitOptions = composer.match(/useComposerSubmit\(\{[\s\S]*?\n {2}\}\);/)?.[0] ?? "";
  assert.ok(submitOptions.length > 0, "useComposerSubmit options not found");
  assert.match(submitOptions, /\n {4}sendQueuedNow,\n/);
  assert.match(submitOptions, /\n {4}queuedPrompts,\n/);
});

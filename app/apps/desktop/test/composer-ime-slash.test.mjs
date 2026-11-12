import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createServer } from "vite";
import { installMinimalDom, restoreGlobals } from "./helpers/react-dom-test-env.mjs";

/*
 * A Chinese IME types "、" for "/" (D405). The leading mark of an empty draft is
 * rewritten to "/" so the command menu opens, but only once the composition
 * commits: rewriting pre-edit text repaints nodes the IME still owns, and its
 * commit then appends a second mark ("/、"). Ported from upstream PI-Desktop
 * #1967.
 */

async function harness() {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const previous = installMinimalDom();
  window.piDesktop = { platform: "darwin", on: () => () => {}, invoke: async () => ({ ok: true, data: null }) };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  const { useComposerDraft } = await server.ssrLoadModule("/src/features/chat/composer/hooks/useComposerDraft.ts");
  const controller = { current: null };
  function Fixture() {
    controller.current = useComposerDraft({
      variant: "chat",
      activeSessionId: "ime-session",
      workspacePath: "/repo",
      sessions: [],
      composerPrefill: null,
      clearComposerPrefill: () => {},
      prefill: null,
      t: (key) => key,
      invalidatePromptEnhancement: () => {},
      inputBlocked: false,
    });
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(createElement(Fixture)));
  const step = (fn) => act(async () => fn(controller.current));
  const cleanup = async () => {
    await act(async () => root.unmount());
    restoreGlobals(previous);
    await server.close();
  };
  return { controller, step, cleanup };
}

test("mounted: a leading 、 typed through an IME becomes / only when the composition commits", async () => {
  const h = await harness();
  try {
    await h.step((draft) => draft.setComposing(true));
    // Pre-edit input from the IME: left exactly as typed.
    await h.step((draft) => draft.handleInput("、", 1, true));
    assert.equal(h.controller.current.value, "、");
    // The commit settles the same text once: the draft began empty, so it is rewritten.
    await h.step((draft) => {
      draft.setComposing(false);
      draft.handleInput("、", 1, false);
    });
    assert.equal(h.controller.current.value, "/");
    // A second settled pass with the rewritten draft changes nothing.
    await h.step((draft) => draft.handleInput("/", 1, false));
    assert.equal(h.controller.current.value, "/");
  } finally {
    await h.cleanup();
  }
});

test("mounted: a 、 inside a non-empty draft stays text, composed or not", async () => {
  const h = await harness();
  try {
    await h.step((draft) => draft.handleInput("你好", 2, false));
    await h.step((draft) => draft.setComposing(true));
    await h.step((draft) => draft.handleInput("你好、", 3, true));
    await h.step((draft) => {
      draft.setComposing(false);
      draft.handleInput("你好、", 3, false);
    });
    assert.equal(h.controller.current.value, "你好、");
  } finally {
    await h.cleanup();
  }
});

test("mounted: a plain (non-IME) leading 、 is still rewritten at once", async () => {
  const h = await harness();
  try {
    await h.step((draft) => draft.handleInput("、rev", 4, false));
    assert.equal(h.controller.current.value, "/rev");
  } finally {
    await h.cleanup();
  }
});

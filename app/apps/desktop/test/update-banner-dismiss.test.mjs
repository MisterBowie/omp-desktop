import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { createServer } from "vite";
import { IPC } from "@pi-desktop/shared";
import { catalogs } from "@pi-desktop/i18n";
import { installMinimalDom, restoreGlobals } from "./helpers/react-dom-test-env.mjs";

/*
 * The update notice's close button records the decision in Main, so the same
 * version stays quiet after a restart; Main's `dismissed` flag hides it, and a
 * newer version brings it back (ADR 0022).
 */

const downloading = {
  mode: "in-app",
  status: "downloading",
  currentVersion: "0.1.0",
  availableVersion: "0.1.1",
  progressPercent: 30,
};

async function harness(t, initialState) {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const previous = installMinimalDom();
  document.createElementNS = (_namespace, tag) => document.createElement(tag);
  const invoked = [];
  let push = () => {};
  window.piDesktop = {
    platform: "darwin",
    on: (channel, listener) => {
      if (channel === IPC.event.updatesState) push = listener;
      return () => {};
    },
    invoke: async (channel) => {
      invoked.push(channel);
      if (channel === IPC.invoke.updatesGetState) return { ok: true, data: initialState };
      return { ok: true, data: { ok: true } };
    },
  };
  const { UpdateBanner } = await server.ssrLoadModule("/src/components/UpdateBanner.tsx");
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } }, interpolation: { escapeValue: false } });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(UpdateBanner))));
  await act(async () => {});
  const nodes = (node) => [node, ...(node.childNodes ?? []).flatMap(nodes)];
  const find = (className) =>
    nodes(container).find((node) => String(node.attributes?.class ?? "").split(/\s+/).includes(className));
  const click = async (target) => {
    const event = { type: "click", target, bubbles: true, button: 0, defaultPrevented: false, preventDefault() {}, stopPropagation() {} };
    await act(async () => {
      for (const listener of container._listeners.click ?? []) listener(event);
    });
  };
  t.after(async () => {
    await act(async () => root.unmount());
    restoreGlobals(previous);
    await server.close();
  });
  return {
    invoked,
    visible: () => find("update-notice") !== undefined,
    dismissButton: () => find("update-notice-dismiss"),
    click,
    push: (state) => act(async () => push(state)),
  };
}

test("closing the notice hides it and records the decision in Main", async (t) => {
  const h = await harness(t, downloading);
  assert.equal(h.visible(), true);
  await h.click(h.dismissButton());
  assert.equal(h.visible(), false);
  assert.ok(h.invoked.includes(IPC.invoke.updatesDismiss), "Main is told, not just the component");
  // Main answers with the cancelled transfer; the notice stays closed.
  await h.push({ ...downloading, status: "available", progressPercent: undefined, dismissed: true });
  assert.equal(h.visible(), false);
});

test("a version Main reports as dismissed never shows, even after a restart", async (t) => {
  const h = await harness(t, { ...downloading, status: "downloaded", dismissed: true });
  assert.equal(h.visible(), false);
});

test("a newer version brings the notice back", async (t) => {
  const h = await harness(t, { ...downloading, status: "available", dismissed: true });
  assert.equal(h.visible(), false);
  await h.push({ ...downloading, availableVersion: "0.1.2", dismissed: false });
  assert.equal(h.visible(), true);
});

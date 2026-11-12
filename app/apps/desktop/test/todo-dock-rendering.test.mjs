import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { createServer } from "vite";
import { catalogs } from "@pi-desktop/i18n";
import { installMinimalDom, restoreGlobals } from "./helpers/react-dom-test-env.mjs";

/*
 * The native Todo dock marks the running step with one light band painted
 * into its own text, in exactly one place at a time: the header's current
 * line while collapsed, the step's row once expanded. Completed steps are
 * struck through. Ported from upstream PI-Desktop d6ed51a4 (#1729).
 */

async function harness(phases) {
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
  // Icons render SVG; the minimal DOM only knows createElement.
  document.createElementNS = (namespace, tag) => {
    const node = document.createElement(tag);
    node.namespaceURI = namespace;
    return node;
  };
  const { TodoDock } = await server.ssrLoadModule("/src/components/TodoDock.tsx");
  const { useAppStore } = await server.ssrLoadModule("/src/stores/app-store.ts");
  useAppStore.setState({ sessionTodos: { s: phases } });
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } }, interpolation: { escapeValue: false } });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(TodoDock, { sessionId: "s" }))));
  const nodes = (node) => [node, ...(node.childNodes ?? []).flatMap(nodes)];
  const text = (node) => `${node._text ?? ""}${(node.childNodes ?? []).map(text).join("")}`;
  const classOf = (node) => String(node.attributes?.class ?? node.className ?? "");
  const click = async (target) => {
    const event = { type: "click", target, bubbles: true, button: 0, defaultPrevented: false, preventDefault() {}, stopPropagation() {} };
    await act(async () => {
      for (const listener of container._listeners.click ?? []) listener(event);
    });
  };
  const cleanup = async () => {
    await act(async () => root.unmount());
    restoreGlobals(previous);
    await server.close();
  };
  return { container, nodes, text, classOf, click, cleanup };
}

const PHASES = [{
  name: "Coupon validation",
  tasks: [
    { content: "Inspect the module", status: "completed" },
    { content: "Validate codes", status: "in_progress" },
    { content: "Add tests", status: "pending" },
  ],
}];

test("mounted: the running step shimmers in one place, and completed steps are struck through", async () => {
  const h = await harness(PHASES);
  try {
    const shimmering = () => h.nodes(h.container).filter((node) => h.classOf(node).includes("todo-dock-shimmer"));
    // Collapsed: the header's current line carries the band.
    assert.deepEqual(shimmering().map(h.text), ["Validate codes"]);
    assert.ok(h.classOf(shimmering()[0]).includes("todo-dock-current"));

    const toggle = h.nodes(h.container).find((node) => node.nodeName?.toLowerCase() === "button");
    await h.click(toggle);
    // Expanded: the band moves to the row, and the header goes quiet.
    assert.deepEqual(shimmering().map(h.text), ["Validate codes"]);
    assert.ok(h.classOf(shimmering()[0]).includes("todo-dock-row-content"));
    const completedRow = h.nodes(h.container).find((node) => h.classOf(node).includes("todo-completed"));
    assert.ok(completedRow && h.text(completedRow).includes("Inspect the module"));
  } finally {
    await h.cleanup();
  }
});

test("mounted: a blocked step is shown but never shimmers", async () => {
  const h = await harness([{ name: "", tasks: [{ content: "Waiting on review", status: "blocked", blocker: "needs approval" }] }]);
  try {
    assert.equal(h.nodes(h.container).some((node) => h.classOf(node).includes("todo-dock-shimmer")), false);
    assert.match(h.text(h.container), /Waiting on review/);
  } finally {
    await h.cleanup();
  }
});

test("the band loops without a visible restart, completed text is struck, and reduced motion drops the band", async () => {
  const css = await readFile(new URL("../src/styles/todo-dock.css", import.meta.url), "utf8");
  assert.match(css, /\.todo-dock-shimmer \{[^}]*background-size: 200% 100%[^}]*background-clip: text[^}]*animation: todo-dock-shimmer-sweep/);
  assert.match(css, /@keyframes todo-dock-shimmer-sweep \{\s*from \{\s*background-position: 100% 0;\s*\}\s*to \{\s*background-position: 0% 0;/);
  assert.match(css, /\.todo-completed \.todo-dock-row-content \{[^}]*text-decoration: line-through/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.todo-dock-shimmer \{[^}]*animation: none;[^}]*background-image: none;[^}]*color: var\(--ds-text-primary\)/);
});

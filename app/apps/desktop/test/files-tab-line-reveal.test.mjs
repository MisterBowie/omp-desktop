import assert from "node:assert/strict";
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
 * The host file tab is where a chat `path:line` reference lands: it scrolls the
 * requested line to the middle once the file has been drawn. A Markdown file
 * opened at a line stays in its source view, because the rendered view has no
 * line numbers to scroll to.
 */

const TEXT = Array.from({ length: 20 }, (_, index) => `row ${index + 1}`).join("\n");
let seq = 10_000; // FilesTab remembers the last request it handled, per module.

async function harness(t, files) {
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
  globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0);
  const scrolled = [];
  const make = document.createElement.bind(document);
  document.createElement = (tag) => {
    const node = make(tag);
    node.namespaceURI = "http://www.w3.org/1999/xhtml";
    // The minimal DOM has no selector engine; the viewer only looks lines up.
    node.querySelector = (selector) => {
      const match = /^\[data-line="(\d+)"\]$/.exec(selector);
      assert.ok(match, `unexpected selector ${selector}`);
      const find = (parent) => {
        for (const child of parent.childNodes) {
          if (child.attributes?.["data-line"] === match[1]) return child;
          const inner = find(child);
          if (inner) return inner;
        }
        return null;
      };
      return find(node);
    };
    node.scrollIntoView = function scrollIntoView(options) {
      scrolled.push({ line: this.attributes["data-line"], options });
    };
    return node;
  };
  document.createElementNS = (_namespace, tag) => document.createElement(tag);
  // The viewer reads the theme off the root element's dataset.
  document.documentElement ??= document.createElement("html");
  document.documentElement.dataset ??= { theme: "dark" };
  const { FilesTab } = await server.ssrLoadModule("/src/components/workpanel/FilesTab.tsx");
  const { useAppStore } = await server.ssrLoadModule("/src/stores/app-store.ts");
  const { api } = await server.ssrLoadModule("/src/lib/api.ts");
  api.fsList = async () => ({ entries: [] });
  api.fsRead = async (path) => files[path] ?? { kind: "text", content: TEXT, size: TEXT.length };
  useAppStore.setState({ workspace: { path: "/repo", name: "repo" }, sessions: [], activeSessionId: null });
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } }, interpolation: { escapeValue: false } });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(FilesTab))));
  const nodes = (node) => [node, ...(node.childNodes ?? []).flatMap(nodes)];
  const hasClass = (name) =>
    nodes(container).some((node) => String(node.attributes?.class ?? "").split(/\s+/).includes(name));
  const request = async (path, position = {}) => {
    await act(async () => {
      useAppStore.setState({ workPanelFileRequest: { path, seq: ++seq, ...position } });
    });
    // Let the read settle and the viewer draw, then the reveal effect run.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  };
  t.after(async () => {
    await act(async () => root.unmount());
    restoreGlobals(previous);
    await server.close();
  });
  return { scrolled, hasClass, request };
}

test("a file opened at a line scrolls that line to the middle, once the file is drawn", async (t) => {
  const h = await harness(t, {});
  await h.request("notes.log", { line: 12, column: 3 });
  assert.deepEqual(h.scrolled, [{ line: "12", options: { block: "center" } }]);
  assert.ok(h.hasClass("file-viewer-code"));
});

test("a file opened without a line is not scrolled", async (t) => {
  const h = await harness(t, {});
  await h.request("notes.log");
  assert.deepEqual(h.scrolled, []);
});

test("a line the file does not have moves nothing and breaks nothing", async (t) => {
  const h = await harness(t, {});
  await h.request("notes.log", { line: 999 });
  assert.deepEqual(h.scrolled, []);
  assert.ok(h.hasClass("file-viewer-code"));
});

test("a line on an image or binary file is ignored", async (t) => {
  const h = await harness(t, {
    "pic.png": { kind: "image", dataUrl: "data:image/png;base64,AA==", size: 1 },
    "blob.bin": { kind: "binary", size: 1 },
  });
  await h.request("pic.png", { line: 3 });
  await h.request("blob.bin", { line: 3 });
  assert.deepEqual(h.scrolled, []);
});

test("a Markdown file opened at a line stays in its source view", async (t) => {
  const h = await harness(t, {});
  await h.request("docs/readme.md", { line: 5 });
  assert.ok(h.hasClass("file-viewer-code"), "source lines are shown");
  assert.equal(h.hasClass("file-viewer-markdown"), false, "not the rendered page");
  assert.deepEqual(h.scrolled, [{ line: "5", options: { block: "center" } }]);
});

test("the line markers cover both the highlighted and the plain rendering", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/components/workpanel/FilesTab.tsx", import.meta.url), "utf8");
  assert.equal(source.match(/className="file-viewer-line" data-line=\{i \+ 1\}/g)?.length, 2);
});

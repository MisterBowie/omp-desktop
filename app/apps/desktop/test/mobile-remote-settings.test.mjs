import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { createServer } from "vite";
import { IPC } from "@pi-desktop/shared";
import { catalogs } from "@pi-desktop/i18n";
import { installMinimalDom, restoreGlobals } from "./helpers/react-dom-test-env.mjs";

const nodes = el => [el, ...el.childNodes.flatMap(nodes)];
const text = el => nodes(el).map(n => n._text ?? "").join("");

test("mobile settings require consent, render and retire the QR, confirm a raise and revoke one device", async t => {
  const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false }, esbuild: { jsx: "automatic" }, appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] } });
  const previous = installMinimalDom();
  const make = document.createElement.bind(document);
  document.createElement = tag => {
    const node = make(tag);
    node.namespaceURI = "http://www.w3.org/1999/xhtml";
    if (tag === "select") Object.defineProperty(node, "options", { get: () => nodes(node).filter(n => n.tagName === "OPTION") });
    return node;
  };
  document.createElementNS = (_, tag) => document.createElement(tag);
  let poll;
  window.setInterval = fn => { poll = fn; return 1; };
  window.clearInterval = () => {};
  const container = document.createElement("div"), root = createRoot(container);
  t.after(async () => { await act(async () => root.unmount()); restoreGlobals(previous); await server.close(); });
  const relayUrl = "wss://relay.example/ws";
  const state = { enabled: false, online: false, relayUrl, remoteMaxPermissionMode: "ask", devices: [] };
  const ops = IPC.invoke, calls = [];
  let generations = 0;
  const issue = () => {
    state.offerId = String(++generations);
    return { id: state.offerId, origin: "wss://relay.example", fingerprint: "ab".repeat(32), expiresAt: "2030-01-01T12:00:00Z",
      link: "omp-desktop://pair#offer=component-fixture-" + generations };
  };
  window.piDesktop = { invoke: async (channel, ...args) => {
    let data;
    if (channel === ops.mobileRemoteState) data = structuredClone(state);
    else {
      calls.push([channel, ...args]);
      if (channel === ops.mobileRemoteEnable) { state.enabled = state.online = true; data = issue(); }
      if (channel === ops.mobileRemoteOffer) data = issue();
      if (channel === ops.mobileRemoteDisable) { state.enabled = state.online = false; delete state.offerId; }
      if (channel === ops.mobileRemoteCeiling) state.remoteMaxPermissionMode = args[0];
      if (channel === ops.mobileRemoteRevoke) state.devices[0].revokedAt = "2026-01-01T12:00:00Z";
    }
    return { ok: true, data };
  } };
  const { MobileRemoteSettings } = await server.ssrLoadModule("/src/features/settings/MobileRemoteSettings.tsx");
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } }, interpolation: { escapeValue: false } });
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(MobileRemoteSettings))));
  const find = tag => nodes(container).find(n => n.tagName === tag);
  const event = async (type, target) => act(async () => {
    for (const listener of container._listeners[type] ?? []) listener({ type, target, bubbles: true, button: 0, preventDefault() {}, stopPropagation() {} });
  });
  const click = async label => {
    const button = nodes(container).find(n => n.tagName === "BUTTON" && text(n) === label);
    assert.ok(button, label);
    await event("click", button);
  };
  await click("Pair phone");
  assert.match(text(container), /IP addresses/);
  assert.match(text(container), /all current and future OMP sessions/);
  await click("Cancel");
  assert.deepEqual(calls, []);
  await click("Pair phone"); await click("Agree and pair");
  assert.deepEqual(calls, [[ops.mobileRemoteEnable, relayUrl, true]]);
  assert.ok(find("SVG") && text(container).includes("ab".repeat(32)));
  await click("Generate a new code");
  assert.equal(generations, 2);
  delete state.offerId;
  state.devices.push({ label: "My phone", deviceId: "d1", enrollment: "e1", origin: relayUrl, roles: ["owner"],
    createdAt: "2026-01-01T00:00:00Z", lastSeenAt: "2026-01-01T01:00:00Z" });
  await act(async () => poll());
  assert.ok(!find("SVG") && text(container).includes("My phone"));
  const select = find("SELECT");
  select.value = "auto"; await event("change", select);
  assert.match(text(container), /commands without asking/);
  assert.equal(state.remoteMaxPermissionMode, "ask");
  await click("Cancel");
  select.value = "accept-edits"; await event("change", select);
  await click("Raise permission ceiling");
  assert.equal(state.remoteMaxPermissionMode, "accept-edits");
  select.value = "ask"; await event("change", select);
  assert.equal(state.remoteMaxPermissionMode, "ask");
  await click("Revoke access");
  await click("Revoke device");
  assert.deepEqual(calls.at(-1), [ops.mobileRemoteRevoke, "e1", "d1"]);
  await click("Turn off remote access");
  assert.equal(state.enabled, false);
});

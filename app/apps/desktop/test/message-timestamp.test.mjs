import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { createServer } from "vite";

/*
 * Each message's hover toolbar leads with the time it was created: the time
 * of day for today's messages, the full date and time for older ones, in the
 * user's locale. Ported from upstream PI-Desktop bebfb188.
 */

async function renderTimestamp(t, createdAt, lng = "en") {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => server.close());
  globalThis.window ??= globalThis;
  window.piDesktop ??= { platform: "darwin", on: () => () => {}, invoke: async () => ({ ok: true, data: null }) };
  const { MessageTimestamp } = await server.ssrLoadModule("/src/features/chat/transcript/shared.tsx");
  const i18n = createInstance();
  await i18n.init({ lng, resources: { [lng]: { translation: {} } } });
  return renderToStaticMarkup(
    createElement(I18nextProvider, { i18n }, createElement(MessageTimestamp, { createdAt })),
  );
}

function localIso(year, monthIndex, day, hours, minutes, seconds) {
  return new Date(year, monthIndex, day, hours, minutes, seconds).toISOString();
}

test("a message from today shows the time of day, with the exact instant as its title", async (t) => {
  const now = new Date();
  const createdAt = localIso(now.getFullYear(), now.getMonth(), now.getDate(), 9, 5, 7);
  const html = await renderTimestamp(t, createdAt);
  assert.equal(html, `<span class="message-timestamp" title="${createdAt}">09:05:07</span>`);
});

test("an older message shows its full date and time in the user's locale", async (t) => {
  const createdAt = localIso(2026, 0, 2, 13, 4, 5);
  assert.match(await renderTimestamp(t, createdAt, "en"), />01\/02\/2026, 13:04:05</);
  assert.match(await renderTimestamp(t, createdAt, "zh-CN"), />2026\/01\/02 13:04:05</);
});

test("a missing or unreadable creation time renders nothing", async (t) => {
  assert.equal(await renderTimestamp(t, undefined), "");
  assert.equal(await renderTimestamp(t, "not-a-date"), "");
});

test("user and assistant toolbars both lead with the timestamp", async () => {
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
  const [row, turn, css] = await Promise.all([
    read("../src/features/chat/transcript/MessageRow.tsx"),
    read("../src/features/chat/transcript/AssistantTurn.tsx"),
    read("../src/styles/messages.css"),
  ]);
  assert.match(row, /<div className="message-actions">\s*<MessageTimestamp createdAt=\{message\.createdAt\} \/>/);
  assert.match(turn, /<div className="message-actions">\s*<MessageTimestamp createdAt=\{actionMessage\.createdAt\} \/>/);
  // Quiet, unselectable metadata: copying a reply never picks up its time.
  assert.match(css, /\.message-timestamp \{[^}]*color: var\(--ds-text-muted\)[^}]*user-select: none/);
});

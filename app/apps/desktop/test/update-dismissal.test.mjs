import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import * as shared from "../../../packages/shared/dist/index.js";

/*
 * A dismissed update notice is stored in the Host app settings, and Electron
 * Main is its only writer (ADR 0022). The renderer saves settings by sending
 * back the whole object it last read, so a renderer copy of the key would
 * bring an old dismissal back over a newer one.
 */

const require = createRequire(import.meta.url);
const mainRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../electron/main");

function load(entry, external) {
  const cache = new Map();
  function loadFile(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const code = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    new Function("require", "exports", "module", code)((id) => {
      if (Object.hasOwn(external, id)) return external[id];
      if (!id.startsWith(".")) return require(id);
      const path = resolve(dirname(file), id);
      return loadFile(existsSync(path) ? path : `${path.replace(/\.js$/, "")}.ts`);
    }, module.exports, module);
    return module.exports;
  }
  return loadFile(resolve(mainRoot, entry));
}

const dismissal = load("update-dismissal.ts", {});

/** A host whose `settings.set` merges top-level keys, as host-core does. */
function settingsHost(initial) {
  let stored = { ...initial };
  const calls = [];
  return {
    calls,
    stored: () => stored,
    host: {
      binaryPath: "/unused",
      isAvailable: () => true,
      call: async (method, params) => {
        calls.push([method, params]);
        if (method === "settings.get") return { ...stored };
        if (method === "settings.set") {
          stored = { ...stored, ...params };
          return { ok: true };
        }
        throw new Error(`unexpected host call ${method}`);
      },
    },
  };
}

test("a stored dismissal is a trimmed, bounded version string or nothing", () => {
  assert.equal(dismissal.parseDismissedVersion("0.1.9"), "0.1.9");
  assert.equal(dismissal.parseDismissedVersion(" 0.1.9 "), "0.1.9");
  for (const value of [null, undefined, "", "  ", 12, true, {}, "x".repeat(129)]) {
    assert.equal(dismissal.parseDismissedVersion(value), null, String(value));
  }
});

test("the Main-owned key is dropped without touching the rest of the settings", () => {
  const settings = { theme: "light", updateDismissedVersion: "0.1.9" };
  const visible = dismissal.withoutMainOwnedUpdateSettings(settings);
  assert.deepEqual(visible, { theme: "light" });
  assert.equal(settings.updateDismissedVersion, "0.1.9", "the input is not mutated");
  const plain = { theme: "dark" };
  assert.equal(dismissal.withoutMainOwnedUpdateSettings(plain), plain);
  for (const value of [null, undefined, "x", [1]]) {
    assert.deepEqual(dismissal.withoutMainOwnedUpdateSettings(value), value);
  }
});

test("the store reads the dismissal and writes only its own key", async () => {
  const h = settingsHost({ theme: "light", updateDismissedVersion: "0.1.9" });
  const store = dismissal.createUpdateDismissalStore(() => h.host);
  assert.equal(await store.readDismissedVersion(), "0.1.9");
  await store.persistDismissedVersion(null);
  assert.deepEqual(h.calls.at(-1), ["settings.set", { updateDismissedVersion: null }]);
  assert.deepEqual(h.stored(), { theme: "light", updateDismissedVersion: null });
});

test("the store refuses to act without a running host", async () => {
  for (const host of [null, { isAvailable: () => false, call: async () => ({}) }]) {
    const store = dismissal.createUpdateDismissalStore(() => host);
    await assert.rejects(store.readDismissedVersion(), /host unavailable/);
    await assert.rejects(store.persistDismissedVersion("0.1.9"), /host unavailable/);
  }
});

function settingsIpc(h) {
  const { registerSettingsIpc } = load("ipc/settings-ipc.ts", {
    "@pi-desktop/shared": shared,
    "../network-proxy": { testNetworkProxy: async () => ({ ok: true }) },
  });
  const handlers = new Map();
  registerSettingsIpc({
    registrar: { handle: (channel, fn) => handlers.set(channel, fn) },
    getHost: () => h.host,
    getSidecar: () => null,
    dataDir: "/unused",
    normalizeSettings: (settings) => settings,
    validateSettingsWrite: (settings) => settings,
    testNetworkProxy: async () => ({ ok: true }),
    applyNetworkProxyFromAppSettings: async () => undefined,
    currentNetworkProxy: () => null,
    applyApplicationMenuSettings: () => undefined,
    applyDeveloperMode: () => undefined,
    resolveEffectiveCommandShell: async () => ({}),
  });
  return {
    get: () => handlers.get(shared.IPC.invoke.settingsGet)(),
    set: (settings) => handlers.get(shared.IPC.invoke.settingsSet)(settings),
  };
}

test("the renderer never reads the dismissal", async () => {
  const h = settingsHost({ theme: "light", updateDismissedVersion: "0.1.9" });
  const settings = await settingsIpc(h).get();
  assert.equal(settings.theme, "light");
  assert.equal("updateDismissedVersion" in settings, false);
});

test("a stale renderer save cannot bring back an older dismissal", async () => {
  const h = settingsHost({ theme: "light", updateDismissedVersion: "0.1.8" });
  const ipc = settingsIpc(h);
  // An older build of the renderer still holds the value it once read.
  const stale = { theme: "light", updateDismissedVersion: "0.1.8" };
  // Main records the newer dismissal...
  await dismissal.createUpdateDismissalStore(() => h.host).persistDismissedVersion("0.1.9");
  // ...and an unrelated settings save follows.
  await ipc.set({ ...stale, theme: "dark" });
  assert.deepEqual(h.stored(), { theme: "dark", updateDismissedVersion: "0.1.9" });
  const write = h.calls.findLast(([method, params]) => method === "settings.set" && "theme" in params);
  assert.equal("updateDismissedVersion" in write[1], false);
});

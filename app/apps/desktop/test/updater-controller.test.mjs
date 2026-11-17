import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import * as shared from "../../../packages/shared/dist/index.js";

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../electron/main");

function fixture() {
  const engine = new EventEmitter();
  const installs = [], opened = [], states = [];
  let signature = { status: 1, stderr: "code object is not signed at all" };
  engine.checkForUpdates = async () => {
    engine.emit("checking-for-update");
    engine.emit("update-available", { version: "0.1.1" });
  };
  engine.downloadUpdate = async () => engine.emit("update-downloaded", { version: "0.1.1" });
  engine.quitAndInstall = (...args) => installs.push(args);
  const external = {
    electron: { app: { isPackaged: true }, shell: { openExternal: async url => opened.push(url) } },
    "electron-updater": { default: { autoUpdater: engine } },
    "node:child_process": { spawnSync: () => signature },
    "@pi-desktop/shared": shared,
  };
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const code = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    new Function("require", "exports", "module", code)(id => {
      if (Object.hasOwn(external, id)) return external[id];
      if (!id.startsWith(".")) return require(id);
      const path = resolve(dirname(file), id);
      return load(existsSync(path) ? path : path.replace(/\.js$/, "") + ".ts");
    }, module.exports, module);
    return module.exports;
  }
  const api = load(resolve(root, "updater.ts"));
  const controller = options => new api.AppUpdaterController({
    currentVersion: "0.1.0", logger: { app() {} }, send: (_, value) => states.push(value),
    platform: "win32", isPackaged: true, ...options,
  });
  return { api, controller, engine, installs, opened, states, signature: value => { signature = value; } };
}

test("unsigned macOS checks GitHub without downloading or installing", async () => {
  const f = fixture();
  const updater = f.controller({ platform: "darwin", macosSigned: false });
  assert.equal(updater.getState().mode, "manual");
  assert.equal(f.engine.autoDownload, false);
  assert.equal(f.engine.autoInstallOnAppQuit, false);
  await updater.check({ manual: true });
  assert.equal(updater.getState().status, "available");
  await updater.openReleases();
  assert.deepEqual(f.opened, ["https://github.com/MisterBowie/omp-desktop/releases/latest"]);
  await assert.rejects(updater.download(), /not supported/);
  assert.throws(() => updater.install(), /no downloaded update/);
  assert.equal(f.installs.length, 0);
  updater.dispose();
});

test("signed macOS completes check, progress, download and restart handoff", async () => {
  const f = fixture();
  const updater = f.controller({ platform: "darwin", macosSigned: true });
  assert.equal(updater.getState().mode, "in-app");
  assert.equal(f.engine.autoDownload, true);
  assert.equal(f.engine.autoInstallOnAppQuit, true);
  assert.equal(f.engine.allowPrerelease, false);
  assert.equal(f.engine.allowDowngrade, false);
  await updater.check({ manual: true });
  f.engine.emit("download-progress", { percent: 42.4 });
  assert.equal(updater.getState().progressPercent, 42);
  await updater.download();
  f.engine.emit("update-downloaded", { version: "0.1.1" });
  assert.equal(updater.getState().status, "downloaded");
  f.engine.quitAndInstall = (...args) => {
    assert.equal(updater.isInstallingUpdate(), true);
    f.installs.push(args);
  };
  updater.install();
  assert.deepEqual(f.installs, [[false, true]]);
  updater.dispose();
});

test("delivery policy keeps dev, portable and package-manager installs distinct", () => {
  const { resolveUpdateMode } = fixture().api;
  assert.equal(resolveUpdateMode("win32", false, {}), "disabled");
  assert.equal(resolveUpdateMode("win32", true, { PORTABLE_EXECUTABLE_FILE: "/portable.exe" }), "manual");
  assert.equal(resolveUpdateMode("win32", true, {}), "in-app");
  assert.equal(resolveUpdateMode("linux", true, { APPIMAGE: "/app.AppImage" }), "in-app");
  assert.equal(resolveUpdateMode("linux", true, {}), "manual");
  assert.equal(resolveUpdateMode("darwin", true, {}, false), "manual");
  assert.equal(resolveUpdateMode("darwin", true, {}, true), "in-app");
});

test("Developer ID probe refuses missing, adhoc and failed signatures", () => {
  const f = fixture();
  assert.equal(typeof f.api.hasDeveloperIdSignature, "function");
  assert.equal(f.api.hasDeveloperIdSignature("/owned/OMP Desktop"), false);
  f.signature({ status: 0, stderr: "Signature=adhoc\nTeamIdentifier=not set\n" });
  assert.equal(f.api.hasDeveloperIdSignature("/owned/OMP Desktop"), false);
  f.signature({ status: 0, stderr: "Authority=Developer ID Application: Fixture (ABCDE12345)\nTeamIdentifier=ABCDE12345\n" });
  assert.equal(f.api.hasDeveloperIdSignature("/owned/OMP Desktop"), true);
  f.signature({ status: null, error: new Error("timeout"), stderr: "" });
  assert.equal(f.api.hasDeveloperIdSignature("/owned/OMP Desktop"), false);
});

test("check failures remain visible and a retry can recover", async () => {
  const f = fixture();
  const updater = f.controller();
  f.engine.checkForUpdates = async () => {
    const error = new Error("fixture offline");
    f.engine.emit("error", error);
    throw error;
  };
  await assert.rejects(updater.check({ manual: true }), /offline/);
  assert.equal(updater.getState().status, "error");
  f.engine.checkForUpdates = async () => f.engine.emit("update-not-available");
  await updater.check({ manual: true });
  assert.equal(updater.getState().status, "up-to-date");
  updater.dispose();
});

// Dismissal (ADR 0022). The fake feed mirrors electron-updater 6.8:
// `update-available` is emitted before `autoDownload` is read, and a started
// download hands back a cancellation token whose cancel emits `update-cancelled`.
function feed(f, version) {
  const downloads = [];
  f.engine.checkForUpdates = async () => {
    f.engine.emit("checking-for-update");
    const updateInfo = { version };
    f.engine.emit("update-available", updateInfo);
    if (!f.engine.autoDownload) return { isUpdateAvailable: true, updateInfo, downloadPromise: null };
    const download = { version, cancelled: false };
    download.promise = new Promise((resolve, reject) => {
      download.finish = () => {
        f.engine.emit("update-downloaded", updateInfo);
        resolve([]);
      };
      download.token = {
        cancel() {
          download.cancelled = true;
          f.engine.emit("update-cancelled", updateInfo);
          reject(Object.assign(new Error("cancelled"), { name: "CancellationError" }));
        },
      };
    });
    downloads.push(download);
    return {
      isUpdateAvailable: true,
      updateInfo,
      cancellationToken: download.token,
      downloadPromise: download.promise,
    };
  };
  return downloads;
}

function dismissalStore({ stored = null, readFails = 0, writeFails = 0 } = {}) {
  const writes = [];
  const warnings = [];
  let reads = 0;
  let failedWrites = 0;
  return {
    writes,
    warnings,
    reads: () => reads,
    options: {
      logger: { app: (_scope, level, message) => level === "warn" && warnings.push(message) },
      readDismissedVersion: async () => {
        reads += 1;
        if (reads <= readFails) throw new Error("host unavailable");
        return stored;
      },
      persistDismissedVersion: async (version) => {
        if (failedWrites < writeFails) {
          failedWrites += 1;
          throw new Error("host unavailable");
        }
        writes.push(version);
        stored = version;
      },
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("dismissing an in-app download cancels it and keeps it from installing on quit", async () => {
  const f = fixture();
  const downloads = feed(f, "0.1.1");
  const store = dismissalStore();
  const updater = f.controller(store.options);
  await updater.check();
  assert.equal(updater.getState().status, "downloading");
  assert.equal(downloads.length, 1);

  await updater.dismiss();
  await settle();
  const state = updater.getState();
  assert.equal(state.status, "available");
  assert.equal(state.dismissed, true);
  assert.equal(state.progressPercent, undefined);
  assert.equal(downloads[0].cancelled, true, "the transfer is cancelled");
  assert.equal(f.engine.autoDownload, false);
  assert.equal(f.engine.autoInstallOnAppQuit, false, "nothing installs on quit");
  assert.deepEqual(store.writes, ["0.1.1"]);
  // A transfer winding down after the dismissal reports nothing.
  f.engine.emit("download-progress", { percent: 80 });
  assert.equal(updater.getState().status, "available");
  updater.dispose();
});

test("a dismissed version stays quiet after a restart and is not downloaded again", async () => {
  const f = fixture();
  const downloads = feed(f, "0.1.1");
  const store = dismissalStore({ stored: "0.1.1" });
  const updater = f.controller(store.options);
  await updater.check();
  const state = updater.getState();
  assert.equal(state.status, "available");
  assert.equal(state.dismissed, true);
  assert.equal(downloads.length, 0, "the scheduled check does not fetch it");
  assert.equal(f.engine.autoDownload, false);
  assert.equal(f.engine.autoInstallOnAppQuit, false);
  assert.deepEqual(store.writes, [], "the stored dismissal is left as it is");
  updater.dispose();
});

test("a newer version clears the dismissal and resumes automatic delivery", async () => {
  const f = fixture();
  const downloads = feed(f, "0.1.2");
  const store = dismissalStore({ stored: "0.1.1" });
  const updater = f.controller(store.options);
  await updater.check();
  await settle();
  const state = updater.getState();
  assert.equal(state.status, "downloading");
  assert.equal(state.availableVersion, "0.1.2");
  assert.equal(state.dismissed, false);
  assert.equal(downloads.length, 1);
  assert.equal(f.engine.autoInstallOnAppQuit, true);
  assert.deepEqual(store.writes, [null]);
  updater.dispose();
});

test("an explicit check asks for the dismissed version again", async () => {
  const f = fixture();
  const downloads = feed(f, "0.1.1");
  const store = dismissalStore({ stored: "0.1.1" });
  const updater = f.controller(store.options);
  await updater.check({ manual: true });
  await settle();
  assert.equal(updater.getState().status, "downloading");
  assert.equal(updater.getState().dismissed, false);
  assert.equal(downloads.length, 1);
  assert.deepEqual(store.writes, [null]);
  updater.dispose();
});

test("a download that completes after the dismissal is not handed to the installer", async () => {
  const f = fixture();
  const downloads = feed(f, "0.1.1");
  const updater = f.controller(dismissalStore().options);
  await updater.check();
  // The transfer was already past the point where it could stop.
  downloads[0].token.cancel = () => {};
  await updater.dismiss();
  downloads[0].finish();
  await settle();
  assert.equal(updater.getState().status, "available");
  assert.equal(updater.getState().dismissed, true);
  assert.equal(f.engine.autoInstallOnAppQuit, false);
  assert.throws(() => updater.install(), /no downloaded update/);
  assert.equal(f.installs.length, 0);
  updater.dispose();
});

test("a notify-and-link notice is dismissed per version too", async () => {
  const f = fixture();
  const downloads = feed(f, "0.1.1");
  const store = dismissalStore();
  const updater = f.controller({ ...store.options, platform: "darwin", macosSigned: false });
  assert.equal(updater.getState().mode, "manual");
  await updater.check();
  assert.equal(updater.getState().status, "available");
  await updater.dismiss();
  assert.equal(updater.getState().status, "available");
  assert.equal(updater.getState().dismissed, true);
  assert.equal(downloads.length, 0);
  assert.deepEqual(store.writes, ["0.1.1"]);
  updater.dispose();
});

test("an unreadable dismissal does not block the check and is read again next time", async () => {
  const f = fixture();
  feed(f, "0.1.1");
  const store = dismissalStore({ stored: "0.1.1", readFails: 1 });
  const updater = f.controller({ ...store.options, platform: "darwin", macosSigned: false });
  await updater.check();
  assert.equal(updater.getState().status, "available");
  assert.equal(updater.getState().dismissed, false, "nothing was known yet");
  assert.deepEqual(store.warnings, ["update dismissal read failed"]);
  await updater.check();
  assert.equal(store.reads(), 2);
  assert.equal(updater.getState().dismissed, true);
  updater.dispose();
});

test("a failed dismissal write is reported, not thrown, and does not block the next", async () => {
  const f = fixture();
  feed(f, "0.1.1");
  const store = dismissalStore({ writeFails: 1 });
  const updater = f.controller({ ...store.options, platform: "darwin", macosSigned: false });
  await updater.check();
  await updater.dismiss();
  assert.deepEqual(store.warnings, ["update dismissal write failed"]);
  assert.equal(updater.getState().dismissed, true, "this session still honours it");
  // A later write is not blocked by the failed one, and lands after it.
  feed(f, "0.1.2");
  await updater.check();
  await settle();
  assert.deepEqual(store.writes, [null]);
  updater.dispose();
});

test("a clear never lands before the dismissal it clears", async () => {
  const f = fixture();
  feed(f, "0.1.1");
  const writes = [];
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const updater = f.controller({
    platform: "darwin",
    macosSigned: false,
    readDismissedVersion: async () => null,
    persistDismissedVersion: async (version) => {
      if (version !== null) await slow;
      writes.push(version);
    },
  });
  await updater.check();
  const dismissing = updater.dismiss();
  // A newer release is found while the dismissal is still being written.
  feed(f, "0.1.2");
  await updater.check();
  release();
  await dismissing;
  await settle();
  assert.deepEqual(writes, ["0.1.1", null]);
  updater.dispose();
});

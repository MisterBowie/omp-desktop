// Bundle this isolated Electron main with esbuild, leaving "electron" external.
// The only privileged service here is the candidate settings IPC registration.
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { app, BrowserWindow, ipcMain } = require("electron");
const { registerMobileRemoteSettings } = require("../../electron/main/mobile-relay/settings-ipc.ts");

app.setName("OMP mobile settings IPC fixture");
const profile = process.env.OMP_MOBILE_IPC_PROFILE;
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.commandLine.appendSwitch("use-mock-keychain");
app.commandLine.appendSwitch("disable-background-networking");
app.whenReady().then(async () => {
  const create = () => new BrowserWindow({ show: false, webPreferences: {
    preload: process.env.OMP_MOBILE_IPC_PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false,
    // Exercise the frame check even when a secondary frame can use the same preload.
    nodeIntegrationInSubFrames: true,
  } });
  const desktop = create(), secondary = create();
  let issued = 0;
  const serviceError = new Error("unknown device");
  const reports = [];
  const unregister = registerMobileRemoteSettings(ipcMain, () => desktop, {
    state: () => ({ enabled: false }), offer: () => { issued++; return { id: "fixture" }; },
    revoke: async () => { throw serviceError; },
  }, (...args) => reports.push(args));
  try {
    await desktop.loadFile(join(profile, "settings.html"));
    await secondary.loadFile(join(profile, "child.html"));
    const top = desktop.webContents.mainFrame;
    const offer = "window.piDesktop.invoke(window.piDesktop.channels.invoke.mobileRemoteOffer)";
    assert.deepEqual(await top.executeJavaScript(offer), { ok: true, data: { id: "fixture" } });
    for (const frame of [top.frames[0], secondary.webContents.mainFrame]) {
      const result = await frame.executeJavaScript(offer);
      assert.equal(result.error.code, "FORBIDDEN");
    }
    assert.equal(issued, 1);
    const result = await top.executeJavaScript(
      "window.piDesktop.invoke(window.piDesktop.channels.invoke.mobileRemoteRevoke, 'fixture-enrollment', 'fixture-device')",
    );
    assert.deepEqual(result, { ok: false, error: { code: "INTERNAL", message: "mobile remote operation failed" } });
    assert.deepEqual(reports, [["omp-desktop/mobileRemote/revoke", serviceError]]);
    assert.equal(reports[0][1], serviceError);
  } finally { unregister(); desktop.destroy(); secondary.destroy(); }
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });

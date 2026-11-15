import { fileURLToPath } from "node:url";
import { createServer } from "vite";

/*
 * Loads the real `PluginViewHost` against a minimal in-memory Electron, so a
 * test can drive window zoom and observe the rects and page zoom the host
 * applies. Only the members the host and its egress policy touch exist.
 */

const FAKE_ELECTRON_ID = "\0fake-electron";
let nextContentsId = 1;

function fakeElectronModule() {
  return `
const fake = globalThis.__pluginViewHostFake;
export const session = { fromPartition: () => fake.session() };
export const shell = { openExternal: async () => {} };
export class WebContentsView {
  constructor(options) {
    return fake.createView(options);
  }
}
export class BrowserWindow {}
export const ipcMain = { handle() {}, on() {}, removeHandler() {}, removeListener() {} };
export const Menu = { buildFromTemplate: () => ({ popup() {} }) };
export const systemPreferences = {};
export default { session, shell, WebContentsView, BrowserWindow, ipcMain, Menu, systemPreferences };
`;
}

function emitter() {
  const listeners = new Map();
  return {
    on(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    once(event, listener) {
      const wrapped = (...args) => {
        this.removeListener(event, wrapped);
        listener(...args);
      };
      this.on(event, wrapped);
    },
    removeListener(event, listener) {
      listeners.set(event, (listeners.get(event) ?? []).filter((entry) => entry !== listener));
    },
    emit(event, ...args) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
    count(event) {
      return (listeners.get(event) ?? []).length;
    },
  };
}

function fakeWebContents(initialZoom = 1) {
  let zoom = initialZoom;
  let destroyed = false;
  const events = emitter();
  return Object.assign(events, {
    id: nextContentsId++,
    zoomCalls: [],
    getZoomFactor: () => zoom,
    setZoomFactor(value) {
      zoom = value;
      this.zoomCalls.push(value);
    },
    isDestroyed: () => destroyed,
    close() {
      destroyed = true;
    },
    setWindowOpenHandler() {},
    loadURL: async () => {},
    send() {},
  });
}

export async function loadPluginViewHost(t) {
  const views = [];
  globalThis.__pluginViewHostFake = {
    session: () => ({
      webRequest: { onBeforeRequest() {} },
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
    }),
    createView: () => {
      const view = {
        webContents: fakeWebContents(),
        boundsCalls: [],
        setBounds(bounds) {
          this.boundsCalls.push(bounds);
        },
      };
      views.push(view);
      return view;
    },
  };
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
    // Route `electron` through the plugin below instead of the real package.
    ssr: { noExternal: ["electron"] },
    // The main bundle is CommonJS; the preload path only has to be a string.
    define: { __dirname: JSON.stringify("/fake/electron/main") },
    plugins: [{
      name: "fake-electron",
      enforce: "pre",
      resolveId: (id) => (id === "electron" ? FAKE_ELECTRON_ID : null),
      load: (id) => (id === FAKE_ELECTRON_ID ? fakeElectronModule() : null),
    }],
  });
  t.after(async () => {
    await server.close();
    delete globalThis.__pluginViewHostFake;
  });
  const module = await server.ssrLoadModule(
    fileURLToPath(new URL("../../electron/main/plugin-view-host.ts", import.meta.url)),
  );

  const createWindow = (zoom = 1) => {
    const children = [];
    return {
      webContents: fakeWebContents(zoom),
      isDestroyed: () => false,
      contentView: {
        children,
        addChildView: (view) => children.push(view),
        removeChildView: (view) => children.splice(children.indexOf(view), 1),
      },
    };
  };

  return { ...module, views, createWindow };
}

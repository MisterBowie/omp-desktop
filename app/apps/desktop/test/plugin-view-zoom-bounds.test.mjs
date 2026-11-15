import test from "node:test";
import assert from "node:assert/strict";
import { scaleBoundsToDip } from "../electron/main/plugin-view-bounds.ts";
import { loadPluginViewHost } from "./helpers/plugin-view-host-harness.mjs";

test("scaleBoundsToDip leaves a 100% zoom rect unchanged", () => {
  assert.deepEqual(
    scaleBoundsToDip({ x: 10, y: 20, width: 300, height: 200 }, 1),
    { x: 10, y: 20, width: 300, height: 200 },
  );
});

test("scaleBoundsToDip multiplies CSS pixels by zoomFactor", () => {
  // At 90% zoom a CSS x of 1333 maps to DIP 1200 — matching the ~148px
  // right-shift reported in #980 when CSS pixels were passed through.
  assert.deepEqual(
    scaleBoundsToDip({ x: 1333, y: 40, width: 400, height: 800 }, 0.9),
    { x: 1200, y: 36, width: 360, height: 720 },
  );
});

test("scaleBoundsToDip multiplies out for zoom-in and clamps negatives", () => {
  assert.deepEqual(
    scaleBoundsToDip({ x: -5, y: 10, width: 100, height: 50 }, 1.25),
    { x: 0, y: 13, width: 125, height: 63 },
  );
});

test("scaleBoundsToDip treats invalid zoom as 1", () => {
  assert.deepEqual(
    scaleBoundsToDip({ x: 8, y: 8, width: 8, height: 8 }, 0),
    { x: 8, y: 8, width: 8, height: 8 },
  );
  assert.deepEqual(
    scaleBoundsToDip({ x: 8, y: 8, width: 8, height: 8 }, Number.NaN),
    { x: 8, y: 8, width: 8, height: 8 },
  );
});

test("a docked view is placed in DIPs at the window zoom and follows zoom changes", async (t) => {
  const { PluginViewHost, views, createWindow } = await loadPluginViewHost(t);
  const window = createWindow(0.9);
  const host = new PluginViewHost();
  const surfaces = [];
  host.onSurface = (surface) => surfaces.push(surface);
  host.setWindow(window);
  host.open({ pluginId: "pi.files", viewId: "tree", locale: "en", theme: "dark", htmlPath: "/plugin/index.html" });
  host.setVisible("pi.files", "tree", true);
  const [view] = views;

  // The renderer reports CSS pixels; the view is placed in DIPs.
  host.setBounds({ x: 1333, y: 40, width: 400, height: 800 });
  assert.deepEqual(view.boundsCalls.at(-1), { x: 1200, y: 36, width: 360, height: 720 });
  assert.deepEqual(surfaces.at(-1)?.bounds, { x: 1200, y: 36, width: 360, height: 720 });

  // A window zoom change re-places the same CSS rect without a new report.
  window.webContents.setZoomFactor(1.25);
  window.webContents.emit("zoom-changed");
  assert.deepEqual(view.boundsCalls.at(-1), { x: 1666, y: 50, width: 500, height: 1000 });

  // Leaving the window drops its zoom listener.
  host.setWindow(null);
  assert.equal(window.webContents.count("zoom-changed"), 0);
});

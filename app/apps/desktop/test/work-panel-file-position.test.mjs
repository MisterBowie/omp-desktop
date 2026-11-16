import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { installMinimalDom, restoreGlobals } from "./helpers/react-dom-test-env.mjs";

/*
 * A chat `path:line[:col]` reference opens a host file tab at that line. The
 * line lives on the tab and rides every file request the work panel emits, so
 * it reaches the viewer whichever transition surfaced the tab: opening it,
 * replacing a launcher page, activating it again, or closing the tab above it.
 */

async function harness(t) {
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
  t.after(async () => {
    restoreGlobals(previous);
    await server.close();
  });
  const { useAppStore } = await server.ssrLoadModule("/src/stores/app-store.ts");
  const tabs = await server.ssrLoadModule("/src/lib/work-panel-tabs.ts");
  useAppStore.setState({ activeSessionId: "s", workspace: { path: "/repo", name: "repo" } });
  useAppStore.getState().resetWorkPanelContext();
  const store = () => useAppStore.getState();
  return { store, tabs };
}

test("opening a file at a line puts the position on the tab and the request", async (t) => {
  const { store } = await harness(t);
  store().openFileInWorkPanel("src/a.ts", undefined, { line: 42, column: 7 });
  const tab = store().workPanelTabs.find((item) => item.id === "file:src/a.ts");
  assert.equal(tab.line, 42);
  assert.equal(tab.column, 7);
  assert.deepEqual(
    { ...store().workPanelFileRequest, seq: undefined },
    { path: "src/a.ts", seq: undefined, line: 42, column: 7 },
  );
});

test("reopening the same file at another line replaces the position, with a new request", async (t) => {
  const { store } = await harness(t);
  store().openFileInWorkPanel("src/a.ts", undefined, { line: 42 });
  const first = store().workPanelFileRequest;
  store().openFileInWorkPanel("src/a.ts", undefined, { line: 90 });
  const second = store().workPanelFileRequest;
  assert.equal(store().workPanelTabs.filter((item) => item.id === "file:src/a.ts").length, 1);
  assert.equal(second.line, 90);
  assert.ok(second.seq > first.seq, "the viewer sees a new request and scrolls again");
});

test("opening the file without a position drops the earlier line", async (t) => {
  const { store } = await harness(t);
  store().openFileInWorkPanel("src/a.ts", undefined, { line: 42, column: 7 });
  store().openFileInWorkPanel("src/a.ts");
  assert.equal("line" in store().workPanelFileRequest, false);
  assert.equal("column" in store().workPanelFileRequest, false);
  assert.equal("line" in store().workPanelTabs.find((item) => item.id === "file:src/a.ts"), false);
});

test("activating a positioned file tab again repeats its line", async (t) => {
  const { store } = await harness(t);
  store().openFileInWorkPanel("src/a.ts", undefined, { line: 42 });
  store().openFileInWorkPanel("src/b.ts");
  const before = store().workPanelFileRequest;
  assert.equal(before.path, "src/b.ts");
  store().activateWorkPanelTab("file:src/a.ts");
  const after = store().workPanelFileRequest;
  assert.equal(after.path, "src/a.ts");
  assert.equal(after.line, 42);
  assert.ok(after.seq > before.seq);
});

test("a launcher page replaced by a positioned file carries the line", async (t) => {
  const { store, tabs } = await harness(t);
  store().openNewWorkPanelTab();
  const launcher = store().workPanelTabs.find((item) => item.kind === "new");
  store().replaceWorkPanelTab(launcher.id, tabs.fileWorkPanelTab("src/a.ts", undefined, { line: 5, column: 2 }));
  assert.equal(store().activeWorkPanelTabId, "file:src/a.ts");
  assert.equal(store().workPanelFileRequest.line, 5);
  assert.equal(store().workPanelFileRequest.column, 2);
});

test("closing the tab above a positioned file surfaces it at its line", async (t) => {
  const { store, tabs } = await harness(t);
  store().openFileInWorkPanel("src/a.ts", undefined, { line: 42 });
  store().openWorkPanelTab(tabs.toolWorkPanelTab("review"));
  assert.equal(store().activeWorkPanelTabId, "review");
  const before = store().workPanelFileRequest;
  store().closeWorkPanelTab("review");
  assert.equal(store().activeWorkPanelTabId, "file:src/a.ts");
  assert.equal(store().workPanelFileRequest.line, 42);
  assert.ok(store().workPanelFileRequest.seq > before.seq);
});

test("a background session keeps the position in its own context", async (t) => {
  const { store, tabs } = await harness(t);
  store().openWorkPanelTabForSession("other", tabs.fileWorkPanelTab("src/a.ts", undefined, { line: 8 }));
  assert.equal(store().workPanelContexts.other.fileRequest.line, 8);
  assert.equal(store().workPanelFileRequest?.line, undefined, "the visible session is untouched");
});

/**
 * Real React/Chromium regression for a chat `path:line` reference.
 *
 * A message names `src/scroll-target.txt:65:4`. Clicking its chip has to reach
 * the host file tab at that line, not the bundled file view (which has no
 * line-navigation contract), and the viewer has to bring the line into view
 * once the file is drawn. A fake `fsRead` returns 90 lines, so the target sits
 * well below the first screen.
 *
 * Scenario: E2E-CHAT-file-ref-line-opens-the-host-viewer-at-that-line.
 */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import i18n from "i18next";
import { I18nextProvider } from "react-i18next";
import { en } from "@pi-desktop/i18n";
import { FilesTab } from "../../apps/desktop/src/components/workpanel/FilesTab";
import { LinkifiedText } from "../../apps/desktop/src/features/chat/transcript/shared";
import { api } from "../../apps/desktop/src/lib/api";
import { useAppStore } from "../../apps/desktop/src/stores/app-store";

const TARGET_PATH = "src/scroll-target.txt";
const TARGET_LINE = 65;
const TARGET_COLUMN = 4;
const CONTENT = Array.from({ length: 90 }, (_, index) => `line ${index + 1}`).join("\n");

declare global {
  var fileRefLineScrollProbe: () => Promise<unknown>;
}

function assert(value: unknown, label: string): asserts value {
  if (!value) throw new Error(`File reference line: ${label}`);
}

const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function until(
  predicate: () => boolean,
  label: string,
  diagnostic?: () => unknown,
) {
  for (let index = 0; index < 240; index++) {
    if (predicate()) return;
    await frame();
  }
  throw new Error(
    `File reference line never settled: ${label} ${JSON.stringify(diagnostic?.() ?? {})}`,
  );
}

export async function fileRefLineScrollProbe() {
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const initial = useAppStore.getState();
  const originals = {
    fsResolveRef: api.fsResolveRef,
    fsList: api.fsList,
    fsRead: api.fsRead,
  };
  const resolveRefs: string[] = [];
  const readPaths: string[] = [];
  const scrollCalls: Array<{ line: string | undefined; block?: string }> = [];
  const nativeScrollIntoView = HTMLElement.prototype.scrollIntoView;
  const errors: unknown[] = [];
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;display:flex;flex-direction:column";
  document.body.append(host);
  const root = createRoot(host, { onUncaughtError: (error) => errors.push(error) });
  try {
    assert(nativeScrollIntoView, "Chromium scrollIntoView is available");
    api.fsResolveRef = async (ref: string) => {
      resolveRefs.push(ref);
      return {
        match: {
          root: "workspace",
          relativePath: TARGET_PATH,
          absolutePath: `/workspace/${TARGET_PATH}`,
          matchedBy: "exact-relative",
          projectRoot: { path: "/workspace", name: "Fixture", primary: true },
        },
      } as Awaited<ReturnType<typeof api.fsResolveRef>>;
    };
    api.fsList = async () => ({ entries: [] }) as Awaited<ReturnType<typeof api.fsList>>;
    api.fsRead = async (path: string) => {
      readPaths.push(path);
      return { kind: "text", content: CONTENT, size: CONTENT.length } as Awaited<
        ReturnType<typeof api.fsRead>
      >;
    };
    // Record every scroll, then let Chromium really perform it.
    HTMLElement.prototype.scrollIntoView = function (options?: ScrollIntoViewOptions | boolean) {
      scrollCalls.push({
        line: this.getAttribute("data-line") ?? undefined,
        block: typeof options === "object" ? options.block : undefined,
      });
      nativeScrollIntoView.call(this, options as ScrollIntoViewOptions);
    };
    useAppStore.setState({
      workspace: { path: "/workspace", name: "Fixture" },
      activeSessionId: "fixture-session",
      sessions: [],
      // The ordinary project setup: the bundled file view is installed, so a
      // line-less click would open it. A positioned one must not.
      pluginViews: [{ pluginId: "pi.file-manager", viewId: "manager" }] as never,
      workPanelOpen: false,
      workPanelTabs: [],
      activeWorkPanelTabId: null,
      workPanelFileRequest: null,
    });

    flushSync(() =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <div style={{ flex: "0 0 auto", padding: 8 }}>
            <LinkifiedText text={`Review ${TARGET_PATH}:${TARGET_LINE}:${TARGET_COLUMN}.`} />
          </div>
          <FilesTab />
        </I18nextProvider>,
      ),
    );

    await until(
      () => document.querySelector(".chat-file-chip") !== null,
      "the verified file chip renders",
      () => ({ resolveRefs }),
    );
    const chip = document.querySelector<HTMLButtonElement>(".chat-file-chip")!;
    const chipLabel = chip.getAttribute("aria-label");
    chip.click();
    await until(
      () => document.querySelector(".file-viewer-path") !== null && readPaths.length > 0,
      "the host viewer loads the file",
      () => ({ resolveRefs, readPaths, request: useAppStore.getState().workPanelFileRequest }),
    );
    await until(() => scrollCalls.length > 0, "the viewer scrolls to the line");
    // Let the smooth/instant scroll land before measuring.
    for (let index = 0; index < 5; index++) await frame();

    const viewer = document.querySelector<HTMLElement>(".file-viewer-body");
    const line = viewer?.querySelector<HTMLElement>(`[data-line="${TARGET_LINE}"]`);
    assert(viewer && line, "the requested source line was rendered");
    const viewerRect = viewer.getBoundingClientRect();
    const lineRect = line.getBoundingClientRect();
    const state = useAppStore.getState();
    assert(errors.length === 0, `render errors: ${errors.map(String)}`);
    return {
      ok: true,
      chipLabel,
      fileViewAvailable: state.pluginViews.some(
        (view) => view.pluginId === "pi.file-manager" && view.viewId === "manager",
      ),
      openedTabs: state.workPanelTabs.map((tab) => ({
        id: tab.id,
        kind: tab.kind,
        line: tab.line,
        column: tab.column,
      })),
      request: state.workPanelFileRequest
        ? { ...state.workPanelFileRequest, seq: undefined }
        : null,
      resolveRefs,
      readPaths,
      selectedPath: document.querySelector(".file-viewer-path")?.textContent,
      scrollCall: scrollCalls.at(-1) ?? null,
      scrollTop: viewer.scrollTop,
      targetLineVisible:
        lineRect.top >= viewerRect.top && lineRect.bottom <= viewerRect.bottom,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    };
  } finally {
    flushSync(() => root.unmount());
    host.remove();
    HTMLElement.prototype.scrollIntoView = nativeScrollIntoView;
    Object.assign(api, originals);
    useAppStore.setState({
      workspace: initial.workspace,
      activeSessionId: initial.activeSessionId,
      sessions: initial.sessions,
      pluginViews: initial.pluginViews,
      workPanelOpen: initial.workPanelOpen,
      workPanelTabs: initial.workPanelTabs,
      activeWorkPanelTabId: initial.activeWorkPanelTabId,
      workPanelFileRequest: initial.workPanelFileRequest,
    });
  }
}

globalThis.fileRefLineScrollProbe = fileRefLineScrollProbe;

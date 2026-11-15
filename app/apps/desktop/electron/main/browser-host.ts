import type { BrowserState } from "@pi-desktop/shared";
import type { WebContents } from "electron";
import type { BrowserPane } from "./browser-view";
import { BrowserCdp } from "./browser-cdp";
import { writeFileSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export const BROWSER_PLUGIN_ID = "pi.browser";
export const BROWSER_VIEW_ID = "browser";
export const BROWSER_CDP_TIMEOUT_MS = 30_000;

export type BrowserRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type BrowserNavigateInput = {
  url?: string;
  path?: string;
};

/**
 * Translate a plugin-page hole into window coordinates and clamp it so the
 * guest cannot cover chat/composer outside the calling plugin view.
 */
export function clampGuestBounds(
  view: BrowserRect,
  hole: BrowserRect,
): BrowserRect | null {
  const x = Math.max(view.x, view.x + hole.x);
  const y = Math.max(view.y, view.y + hole.y);
  const right = Math.min(view.x + view.width, view.x + hole.x + hole.width);
  const bottom = Math.min(view.y + view.height, view.y + hole.y + hole.height);
  const width = Math.floor(right - x);
  const height = Math.floor(bottom - y);
  if (width < 1 || height < 1) return null;
  return {
    x: Math.floor(x),
    y: Math.floor(y),
    width,
    height,
  };
}

/**
 * Convert a chrome page's hole from its own CSS pixels to DIP.
 *
 * A docked view follows the app's Appearance type scale as page zoom
 * (`PluginViewHost`), so a rect the page measured at 125% covers 1.25 DIP per
 * pixel in the window. Without this the guest page would sit in a hole smaller
 * than the one the chrome actually draws from 100% type upward.
 */
export function scaleGuestHole(hole: BrowserRect, scale: unknown): BrowserRect {
  const factor = Number(scale);
  if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return hole;
  return {
    x: hole.x * factor,
    y: hole.y * factor,
    width: hole.width * factor,
    height: hole.height * factor,
  };
}

function asRect(value: unknown): BrowserRect | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const x = Number(record.x);
  const y = Number(record.y);
  const width = Number(record.width);
  const height = Number(record.height);
  if (![x, y, width, height].every((n) => Number.isFinite(n))) return null;
  return { x, y, width, height };
}

export type BrowserHostDeps = {
  pane: BrowserPane;
  isPluginLoaded: (pluginId: string) => boolean;
  getFileRoot: (sessionId?: string, target?: string) => Promise<string | null>;
  getScratchDir?: (sessionId?: string) => string | null;
  onState: (state: BrowserState) => void;
};

type ChromeSurface = {
  pluginId: string;
  viewId: string;
  visible: boolean;
  bounds: BrowserRect;
  /**
   * Page zoom the chrome page is painting at. The page measures its guest hole
   * in its own CSS pixels, so once the host scales that page with the app's
   * type scale one chrome CSS pixel covers `scale` DIP (see `scaleGuestHole`).
   */
  scale?: number;
};

/**
 * Public `pi.browser.*` implementation: one host-owned guest WebContentsView,
 * driven by plugin chrome through a clamped hole, plus CDP for the agent.
 */
export class BrowserHost {
  private readonly pane: BrowserPane;
  private readonly cdp = new BrowserCdp();
  private readonly deps: BrowserHostDeps;
  private chrome: ChromeSurface | null = null;
  private hole: BrowserRect | null = null;
  private holePluginId: string | null = null;
  private readonly locations = new Map<string, string>();
  private chromeSessionId: string | null = null;
  private started = false;
  private navigationEpoch = 0;

  constructor(deps: BrowserHostDeps) {
    this.deps = deps;
    this.pane = deps.pane;
  }

  setChromeSurface(surface: ChromeSurface | null): void {
    this.chrome = surface;
    this.applyGuest();
  }

  setChromeSession(sessionId: string | undefined): void {
    const next = sessionId?.trim() || null;
    if (this.chromeSessionId === next) return;
    this.chromeSessionId = next;
    this.navigationEpoch += 1;
    this.pane.invalidateNavigation();
    this.started = false;
    this.pane.setVisible(false);
    if (next) {
      void this.rebindSession(next).catch((error) => {
        console.warn("Browser preview session restore failed", error);
      });
    }
  }

  /**
   * Content-relative hole inside the calling plugin view. Last writer wins
   * (v1 is a singleton guest).
   */
  setGuestHole(pluginId: string, hole: unknown): BrowserRect | null {
    const rect = asRect(hole);
    if (!rect) {
      this.hole = null;
      this.holePluginId = pluginId;
      this.applyGuest();
      return null;
    }
    this.hole = rect;
    this.holePluginId = pluginId;
    this.applyGuest();
    return this.guestBounds();
  }

  setGuestVisible(pluginId: string, visible: boolean): void {
    if (!visible && this.holePluginId === pluginId) {
      this.pane.setVisible(false);
      return;
    }
    if (visible) this.applyGuest();
  }

  rememberLocation(sessionId: string | undefined, location: string): void {
    const id = sessionId?.trim();
    const value = location.trim();
    if (!id || !value) return;
    this.locations.set(id, value);
  }

  async navigate(
    input: BrowserNavigateInput,
    sessionId?: string,
  ): Promise<BrowserState | null> {
    const target = String(input.path ?? input.url ?? "").trim();
    if (!target) return this.pane.getState();
    this.rememberLocation(sessionId ?? this.chromeSessionId ?? undefined, target);
    const background =
      Boolean(sessionId) &&
      Boolean(this.chromeSessionId) &&
      sessionId !== this.chromeSessionId;
    if (background) return this.pane.getState();
    const state = await this.navigateGuest(
      target,
      this.deps.getFileRoot(sessionId ?? this.chromeSessionId ?? undefined, target),
    );
    if (state) this.deps.onState(state);
    return state;
  }

  action(action: "back" | "forward" | "reload" | "stop"): void {
    this.pane.action(action);
  }

  getState(): BrowserState | null {
    return this.pane.getState();
  }

  openExternal(): void {
    this.pane.openExternal();
  }

  async snapshot(): Promise<{ tree: string; url: string; title: string }> {
    return this.cdpCall("snapshot", (wc) => this.cdp.snapshot(wc));
  }

  async screenshot(
    input: { fullPage?: boolean } = {},
    sessionId?: string,
  ): Promise<{ mimeType: string; data: string; path?: string }> {
    const shot = await this.cdpCall("screenshot", (wc) => this.cdp.screenshot(wc, input));
    const scratch = this.deps.getScratchDir?.(sessionId ?? this.chromeSessionId ?? undefined);
    if (!scratch) return shot;
    try {
      mkdirSync(scratch, { recursive: true });
      const path = join(scratch, `browser-screenshot-${Date.now()}.jpg`);
      writeFileSync(path, Buffer.from(shot.data, "base64"));
      return { ...shot, path };
    } catch {
      return shot;
    }
  }

  async click(uid: string): Promise<void> {
    await this.cdpCall("click", (wc) => this.cdp.click(wc, uid));
  }

  async fill(uid: string, text: string): Promise<void> {
    await this.cdpCall("fill", (wc) => this.cdp.fill(wc, uid, text));
  }

  async evaluate(expression: string): Promise<unknown> {
    return this.cdpCall("evaluate", (wc) => this.cdp.evaluate(wc, expression));
  }

  console(limit?: number): { messages: ReturnType<BrowserCdp["console"]> } {
    this.ensureCdp();
    return { messages: this.cdp.console(limit) };
  }

  async cdpCommand(method: string, params?: unknown): Promise<unknown> {
    return this.cdpCall(`cdp ${method}`, (wc) => this.cdp.send(wc, method, params));
  }

  /**
   * Host `BrowserPreview` facade: plugin must be enabled; the guest loads the
   * workspace file only when that session's chrome is visible (D142).
   */
  async previewWorkspaceFile(
    sessionId: string,
    path: string,
    root: string,
  ): Promise<{ ok: true } | { ok: false; content: string }> {
    if (!this.deps.isPluginLoaded(BROWSER_PLUGIN_ID)) {
      return {
        ok: false,
        content:
          "BrowserPreview: the Browser plugin is disabled. Enable pi.browser in Plugins to preview HTML.",
      };
    }
    this.rememberLocation(sessionId, path);
    const background =
      Boolean(this.chromeSessionId) && this.chromeSessionId !== sessionId;
    if (!background) {
      await this.navigateGuest(path, root);
    }
    return { ok: true };
  }

  disposeGuest(): void {
    this.navigationEpoch += 1;
    this.cdp.detach(this.pane.getWebContents() ?? undefined);
    this.pane.dispose();
    this.started = false;
    this.hole = null;
    this.holePluginId = null;
  }

  private guestBounds(): BrowserRect | null {
    if (!this.chrome?.visible || !this.hole) return null;
    if (this.holePluginId !== this.chrome.pluginId) return null;
    return clampGuestBounds(
      this.chrome.bounds,
      scaleGuestHole(this.hole, this.chrome.scale),
    );
  }

  private applyGuest(): void {
    const bounds = this.guestBounds();
    if (!bounds || !this.started) {
      this.pane.setVisible(false);
      return;
    }
    this.pane.setBounds(bounds);
    this.pane.setVisible(true);
  }

  private async rebindSession(sessionId: string): Promise<void> {
    const location = this.locations.get(sessionId);
    if (!location) return;
    await this.navigateGuest(location, this.deps.getFileRoot(sessionId, location));
  }

  private async navigateGuest(
    target: string,
    root: string | null | Promise<string | null>,
  ): Promise<BrowserState | null> {
    const epoch = ++this.navigationEpoch;
    const fileRoot = await root;
    if (epoch !== this.navigationEpoch) return null;
    if ((isAbsolute(target) || /^file:/i.test(target)) && !fileRoot) return null;
    const state = await this.pane.navigateAndWait(target, fileRoot);
    if (epoch !== this.navigationEpoch) return null;
    // A failed or timed-out load is not evidence that the previous session's
    // document has been replaced. Only a completed navigation makes it ready.
    if (state) this.started = true;
    this.applyGuest();
    return state;
  }

  /** Bound the whole round trip, including attach, and recover a stalled guest. */
  private cdpCall<T>(label: string, run: (wc: WebContents) => Promise<T>): Promise<T> {
    const wc = this.requireWebContents();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(Object.assign(
          new Error(`browser ${label} timed out after ${BROWSER_CDP_TIMEOUT_MS}ms`),
          { code: "TIMEOUT" },
        ));
        try {
          this.cdp.detach(wc);
        } catch {
          // Preserve the timeout if the guest is already shutting down.
        }
      }, BROWSER_CDP_TIMEOUT_MS);
    });
    return Promise.race([Promise.resolve().then(() => run(wc)), timedOut]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  private requireWebContents() {
    const wc = this.pane.getWebContents();
    if (!wc || wc.isDestroyed()) {
      throw Object.assign(new Error("browser guest is not available"), {
        code: "UNAVAILABLE",
      });
    }
    return wc;
  }

  private ensureCdp(): void {
    const wc = this.pane.getWebContents();
    if (wc && !wc.isDestroyed()) void this.cdp.attach(wc);
  }
}

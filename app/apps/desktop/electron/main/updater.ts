/**
 * App auto-update via electron-updater against GitHub Releases.
 *
 * The feed (latest*.yml + installers) is attached to each GitHub Release by
 * .github/workflows/release.yml. Discovery always tracks the latest stable
 * release (`allowPrerelease = false`) so RC installs still graduate to newer
 * stables. Delivery mode per install:
 *  - Windows NSIS / Linux AppImage / Developer ID-signed macOS → full in-app flow: silent
 *    background download, "restart to update" prompt, install-on-quit fallback.
 *  - Windows portable (`PORTABLE_EXECUTABLE_FILE`) → notify + link. The
 *    NSIS installer must not replace a no-install run.
 *  - Linux deb (no $APPIMAGE in env) → notify + link.
 *  - Unsigned/ad-hoc macOS → notify + GitHub link; Squirrel requires signing.
 *  - Unpackaged dev runs → disabled (no app-update.yml in resources).
 */
import { app, shell } from "electron";
import { spawnSync } from "node:child_process";
import electronUpdaterPkg from "electron-updater";
import type { UpdateCheckResult, UpdateInfo, ProgressInfo } from "electron-updater";
import {
  formatChangelogNotes,
  IPC,
  PRODUCT_IDENTITY,
  type UpdateMode,
  type UpdateState,
} from "@pi-desktop/shared";
import type { Logger } from "./logger";
import { parseAllowedExternalUrl } from "./safe-open-external";
import {
  raceWithTimeout,
  UPDATE_CHECK_TIMEOUT_CODE,
} from "./update-timeout";

const { autoUpdater } = electronUpdaterPkg;

/**
 * The release page this product's update surface links to.
 *
 * It follows the product identity, never the fork's feed: a build that linked
 * to the upstream product's releases would offer users an installer for a
 * different application. `null` means this product has no release channel yet,
 * and the updater reports "disabled" instead of checking one.
 */
export const RELEASES_URL = PRODUCT_IDENTITY.updateSource?.releasesUrl ?? null;

const AUTO_CHECK_INITIAL_DELAY_MS = 15_000;
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Auto-check wait. Chromium's GitHub hang is ~60s; do not pin UI on that. */
export const AUTO_CHECK_TIMEOUT_MS = 8_000;
/** Manual check can wait a bit longer; still far below the socket timeout. */
export const MANUAL_CHECK_TIMEOUT_MS = 15_000;

export type UpdaterOptions = {
  logger: Logger;
  send: (channel: string, payload: unknown) => void;
  currentVersion: string;
  /**
   * Active product UI locale for shipped-locale release notes.
   * Called when attaching notes to update state; defaults to English.
   */
  getLocale?: () => string | null | undefined;
  /** Reads the version whose update notice the user dismissed (ADR 0022). */
  readDismissedVersion?: () => Promise<string | null>;
  /** Records a dismissal; null clears it. */
  persistDismissedVersion?: (version: string | null) => Promise<void>;
  /** Overrides for tests. */
  platform?: NodeJS.Platform;
  isPackaged?: boolean;
  macosSigned?: boolean;
};

/** Delivery capability only; Squirrel still validates the downloaded signature. */
export function hasDeveloperIdSignature(executable: string): boolean {
  const result = spawnSync(
    "/usr/bin/codesign",
    ["--display", "--verbose=4", executable],
    { encoding: "utf8", timeout: 2_000, windowsHide: true },
  );
  return result.status === 0 &&
    /^Authority=Developer ID Application: .+$/m.test(result.stderr ?? "") &&
    /^TeamIdentifier=[A-Z0-9]{10}$/m.test(result.stderr ?? "");
}

export function resolveUpdateMode(
  platform: NodeJS.Platform,
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
  macosSigned = false,
): UpdateMode {
  if (!isPackaged) return "disabled";
  // No release channel for this product yet: a packaged build must not check
  // anyone else's feed, and electron-updater has no app-update.yml to read.
  if (PRODUCT_IDENTITY.updateSource === null) return "disabled";
  if (platform === "win32") {
    return env.PORTABLE_EXECUTABLE_FILE ? "manual" : "in-app";
  }
  if (platform === "darwin") return macosSigned ? "in-app" : "manual";
  if (platform === "linux" && env.APPIMAGE) return "in-app";
  // non-AppImage linux installs
  return "manual";
}

export class AppUpdaterController {
  private readonly logger: Logger;
  private readonly send: (channel: string, payload: unknown) => void;
  private readonly getLocale: () => string | null | undefined;
  private readonly readDismissedVersion?: () => Promise<string | null>;
  private readonly persistDismissedVersion?: (version: string | null) => Promise<void>;
  private state: UpdateState;
  /** Version whose notice the user dismissed; null when none applies. */
  private dismissedVersion: string | null = null;
  /** The stored dismissal is read once; a failed read is retried next check. */
  private dismissalLoad: Promise<void> | null = null;
  private dismissalLoaded = false;
  /** Set once this session decided, so a late read cannot undo the decision. */
  private dismissalDecided = false;
  /** Writes run in order, so a clear can never land before what it clears. */
  private dismissalWrites: Promise<void> = Promise.resolve();
  /** The automatic download in flight, so a dismissal can stop it. */
  private activeDownload: { version: string; cancel: () => void } | null = null;
  private manualRequested = false;
  private initialTimer: NodeJS.Timeout | null = null;
  private intervalTimer: NodeJS.Timeout | null = null;
  private listenersAttached = false;
  /**
   * Set before a downloaded update is handed to the platform installer.
   *
   * electron-updater spawns that installer synchronously and only asks the app
   * to quit afterwards, so the shutdown path must already know that the quit it
   * is about to see is the update restart.
   */
  private installRequested = false;

  constructor(options: UpdaterOptions) {
    this.logger = options.logger;
    this.send = options.send;
    this.getLocale = options.getLocale ?? (() => "en");
    this.readDismissedVersion = options.readDismissedVersion;
    this.persistDismissedVersion = options.persistDismissedVersion;
    const platform = options.platform ?? process.platform;
    const packaged = options.isPackaged ?? app.isPackaged;
    const mode = resolveUpdateMode(
      platform,
      packaged,
      process.env,
      options.macosSigned ?? (platform === "darwin" && packaged &&
        hasDeveloperIdSignature(process.execPath)),
    );
    this.state = {
      mode,
      status: "idle",
      currentVersion: options.currentVersion,
      releasesUrl: RELEASES_URL ?? undefined,
    };
    if (mode !== "disabled") this.attachListeners();
  }

  /** Localized product notes for a discovered version, if catalogued. */
  private notesFor(version: string | undefined): string | undefined {
    if (!version) return undefined;
    return formatChangelogNotes(version, this.getLocale());
  }

  private attachListeners() {
    if (this.listenersAttached) return;
    this.listenersAttached = true;

    autoUpdater.autoDownload = this.state.mode === "in-app";
    // electron-updater defaults allowPrerelease=true when the installed
    // version has a prerelease component (e.g. 0.2.0-rc.6). That pins the
    // GitHub provider to the same custom channel ("rc") and never offers a
    // newer stable release such as 0.2.2. Always track GitHub's latest
    // stable release so RC installs can graduate to stable.
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    // Even if the user ignores the restart prompt, a downloaded update
    // lands on the next normal quit.
    autoUpdater.autoInstallOnAppQuit = this.state.mode === "in-app";
    autoUpdater.logger = {
      info: (m: unknown) =>
        this.logger.app("updater", "info", "updater diagnostic", {
          data: { detail: String(m) },
        }),
      warn: (m: unknown) =>
        this.logger.app("updater", "warn", "updater diagnostic", {
          data: { detail: String(m) },
        }),
      error: (m: unknown) =>
        this.logger.app("updater", "error", "updater diagnostic", {
          data: { detail: String(m) },
        }),
      debug: (m: unknown) =>
        this.logger.app("updater", "debug", "updater diagnostic", {
          data: { detail: String(m) },
        }),
    };

    autoUpdater.on("checking-for-update", () => {
      this.setState({ status: "checking", error: undefined });
    });
    autoUpdater.on("update-available", (info: UpdateInfo) => {
      // A newly discovered version supersedes any earlier dismissal.
      if (this.dismissedVersion !== null && this.dismissedVersion !== info.version) {
        this.dismissedVersion = null;
        void this.persistDismissal(null);
      }
      const dismissed = this.isDismissed(info.version);
      const automatic = this.state.mode === "in-app" && !dismissed;
      // electron-updater reads autoDownload right after emitting this event,
      // so a dismissed version is never fetched again.
      autoUpdater.autoDownload = automatic;
      autoUpdater.autoInstallOnAppQuit = automatic;
      this.setState({
        status: automatic ? "downloading" : "available",
        availableVersion: info.version,
        releaseNotes: this.notesFor(info.version),
        progressPercent: automatic ? 0 : undefined,
        dismissed,
      });
    });
    autoUpdater.on("update-not-available", () => {
      this.setState({
        status: "up-to-date",
        availableVersion: undefined,
        releaseNotes: undefined,
        progressPercent: undefined,
        dismissed: undefined,
      });
    });
    autoUpdater.on("download-progress", (progress: ProgressInfo) => {
      // A transfer still winding down after a dismissal reports nothing.
      if (this.isDismissed(this.state.availableVersion)) return;
      this.setState({
        status: "downloading",
        // Preserve notes already attached when discovery advanced to download.
        releaseNotes:
          this.state.releaseNotes ?? this.notesFor(this.state.availableVersion),
        progressPercent: Math.round(progress.percent),
      });
    });
    autoUpdater.on("update-downloaded", (info: UpdateInfo) => {
      this.activeDownload = null;
      if (this.isDismissed(info.version)) {
        // Emitted before electron-updater hands the file to the platform
        // installer (Squirrel.Mac included), so this keeps it from installing.
        autoUpdater.autoInstallOnAppQuit = false;
        this.setState({
          status: "available",
          availableVersion: info.version,
          releaseNotes: this.notesFor(info.version),
          progressPercent: undefined,
          dismissed: true,
        });
        return;
      }
      this.setState({
        status: "downloaded",
        availableVersion: info.version,
        releaseNotes: this.notesFor(info.version),
        progressPercent: 100,
      });
    });
    autoUpdater.on("update-cancelled", (info: UpdateInfo) => {
      if (this.activeDownload?.version === info.version) this.activeDownload = null;
      if (!this.isDismissed(info.version)) return;
      this.setState({ status: "available", progressPercent: undefined, dismissed: true });
    });
    autoUpdater.on("error", (error: Error) => {
      // Auto checks fail quietly (offline, private repo, rate limits);
      // the renderer only surfaces errors when `manual` is set.
      this.logger.app("updater", "warn", "updater error", { data: String(error) });
      this.setState({ status: "error", error: error.message });
    });
  }

  private setState(patch: Partial<UpdateState>) {
    this.state = { ...this.state, ...patch, manual: this.manualRequested };
    this.send(IPC.event.updatesState, this.state);
  }

  getState(): UpdateState {
    return this.state;
  }

  private isDismissed(version: string | undefined): boolean {
    return version !== undefined && version === this.dismissedVersion;
  }

  /** Read the stored dismissal before a check can act on a discovered version. */
  private loadDismissal(): Promise<void> {
    if (!this.readDismissedVersion || this.dismissalLoaded) return Promise.resolve();
    if (this.dismissalLoad) return this.dismissalLoad;
    const read = this.readDismissedVersion;
    this.dismissalLoad = read().then(
      (version) => {
        this.dismissalLoaded = true;
        if (!this.dismissalDecided) this.dismissedVersion = version;
      },
      (error: unknown) => {
        // The host may still be starting; the next check reads again.
        this.dismissalLoad = null;
        this.logger.app("updater", "warn", "update dismissal read failed", {
          data: { detail: String(error) },
        });
      },
    );
    return this.dismissalLoad;
  }

  private persistDismissal(version: string | null): Promise<void> {
    const persist = this.persistDismissedVersion;
    if (!persist) return Promise.resolve();
    this.dismissalWrites = this.dismissalWrites
      .then(() => persist(version))
      .catch((error: unknown) => {
        this.logger.app("updater", "warn", "update dismissal write failed", {
          data: { detail: String(error), version },
        });
      });
    return this.dismissalWrites;
  }

  /**
   * Lift a dismissal. When the stored value was never read, it is cleared too,
   * so an explicit request cannot be overruled by a dismissal read later.
   */
  private clearDismissal(): void {
    this.dismissalDecided = true;
    const stored = this.dismissedVersion !== null || !this.dismissalLoaded;
    this.dismissedVersion = null;
    if (stored) void this.persistDismissal(null);
  }

  private cancelActiveDownload(version: string): void {
    if (this.activeDownload?.version !== version) return;
    const { cancel } = this.activeDownload;
    this.activeDownload = null;
    cancel();
  }

  /** Keep a handle on the automatic download electron-updater just started. */
  private trackDownload(result: UpdateCheckResult | null | undefined): void {
    const token = result?.cancellationToken;
    const download = result?.downloadPromise;
    const version = result?.updateInfo?.version;
    if (!token || !download || !version) return;
    this.activeDownload = { version, cancel: () => token.cancel() };
    // Failures reach the state through the `error` event and a cancellation
    // through `update-cancelled`; the promise is only a handle.
    void download.catch(() => undefined);
    if (this.isDismissed(version)) this.cancelActiveDownload(version);
  }

  /**
   * Stop the notice for the available version until a newer one is found or
   * the user checks explicitly. An in-app download of it is cancelled and it
   * is not installed on quit (ADR 0022).
   */
  async dismiss(): Promise<UpdateState> {
    const version = this.state.availableVersion;
    if (!version) return this.state;
    this.dismissedVersion = version;
    this.dismissalDecided = true;
    if (this.state.mode === "in-app") {
      autoUpdater.autoDownload = false;
      autoUpdater.autoInstallOnAppQuit = false;
    }
    const delivering =
      this.state.status === "downloading" || this.state.status === "downloaded";
    this.setState({
      status: delivering ? "available" : this.state.status,
      progressPercent: undefined,
      dismissed: true,
    });
    this.cancelActiveDownload(version);
    await this.persistDismissal(version);
    return this.state;
  }

  /**
   * Re-resolve release notes after the product UI locale changes so the
   * banner and Settings → Info stay aligned without a new feed check.
   */
  refreshReleaseNotes(): UpdateState {
    if (!this.state.availableVersion) return this.state;
    const next = this.notesFor(this.state.availableVersion);
    if (next === this.state.releaseNotes) return this.state;
    this.setState({ releaseNotes: next });
    return this.state;
  }

  /** User- or schedule-triggered check. Resolves with the settled state. */
  async check(options: { manual?: boolean } = {}): Promise<UpdateState> {
    if (this.state.mode === "disabled") {
      throw new Error("updates are disabled in development builds");
    }
    const busy = () =>
      this.state.status === "checking" ||
      this.state.status === "downloading" ||
      this.state.status === "downloaded";
    if (busy()) return this.state;
    // A dismissed version must not download again after a restart, so the
    // stored dismissal is known before the feed names a version.
    await this.loadDismissal();
    if (busy()) return this.state;
    // An explicit check asks for the update, so it lifts a dismissal; the
    // scheduled checks keep honouring it.
    if (options.manual) this.clearDismissal();
    this.manualRequested = Boolean(options.manual);
    const timeoutMs = this.manualRequested
      ? MANUAL_CHECK_TIMEOUT_MS
      : AUTO_CHECK_TIMEOUT_MS;
    try {
      // Fire-and-forget relative to boot: callers must not await this from the
      // first-window path. The race only bounds *our* wait; electron-updater
      // may still finish later and emit available/up-to-date.
      const pending = autoUpdater.checkForUpdates();
      void pending.then(
        (result) => this.trackDownload(result),
        () => undefined,
      );
      await raceWithTimeout(pending, timeoutMs, "update check");
    } catch (error) {
      const timedOut =
        (error as { code?: unknown } | null)?.code === UPDATE_CHECK_TIMEOUT_CODE;
      if (timedOut) {
        if (this.manualRequested) {
          this.setState({ status: "error", error: "update check timed out" });
          throw error;
        }
        // Auto checks fail quietly. Drop "checking" so a 60s GitHub hang
        // cannot skip the next interval or freeze Settings on a spinner.
        // Read through getState(): check() already narrowed this.state.status
        // away from "checking", but the checking-for-update listener can set
        // it during the awaited race.
        if (this.getState().status === "checking") {
          this.setState({ status: "idle", error: undefined });
        }
        return this.state;
      }
      // The 'error' listener already recorded state; rethrow for manual
      // callers so the invoke rejects and the UI can toast it.
      if (options.manual) throw error;
    }
    return this.state;
  }

  /** Explicit download for in-app installs when a check was manual-only. */
  async download(): Promise<UpdateState> {
    if (this.state.mode !== "in-app") {
      throw new Error("in-app download is not supported on this install");
    }
    if (this.state.status === "downloading" || this.state.status === "downloaded") {
      return this.state;
    }
    // Asking for the download is changing one's mind about a dismissal.
    if (this.isDismissed(this.state.availableVersion)) {
      this.clearDismissal();
      autoUpdater.autoInstallOnAppQuit = true;
      this.setState({ dismissed: false });
    }
    await autoUpdater.downloadUpdate();
    return this.state;
  }

  /**
   * True once a downloaded update was handed to the platform installer.
   *
   * The NSIS/AppImage installer is spawned before `app.quit()` and gives up
   * after a few seconds when the app is still running, so the quit that follows
   * must not be deferred — including by the explicit-quit confirmation.
   */
  isInstallingUpdate(): boolean {
    return this.installRequested;
  }

  /** Quit and install a downloaded update (in-app mode). */
  install(): void {
    if (this.state.mode !== "in-app" || this.state.status !== "downloaded") {
      throw new Error("no downloaded update to install");
    }
    // Marked before the call: quitAndInstall spawns the installer itself, so
    // the shutdown handler must already know this quit is the update restart.
    this.installRequested = true;
    // Fires 'before-quit' first, so host/sidecar shutdown still runs.
    autoUpdater.quitAndInstall(false, true);
  }

  async openReleases(): Promise<void> {
    // No release channel yet is a different condition from a rejected URL:
    // the first has nothing to open, the second must never be opened.
    if (!RELEASES_URL) throw new Error("NO_RELEASE_CHANNEL");
    const url = parseAllowedExternalUrl(RELEASES_URL);
    if (!url) throw new Error("DISALLOWED_EXTERNAL_URL");
    await shell.openExternal(url);
  }

  /**
   * Schedule background GitHub feed checks. Never await this from boot: the
   * first check is delayed and time-bounded so a hung feed cannot block the
   * first window or pin the updater on `checking`.
   */
  startAutoCheck() {
    if (this.state.mode === "disabled" || this.initialTimer || this.intervalTimer) {
      return;
    }
    this.initialTimer = setTimeout(() => {
      void this.check().catch(() => undefined);
    }, AUTO_CHECK_INITIAL_DELAY_MS);
    this.intervalTimer = setInterval(() => {
      void this.check().catch(() => undefined);
    }, AUTO_CHECK_INTERVAL_MS);
  }

  dispose() {
    if (this.initialTimer) clearTimeout(this.initialTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    this.initialTimer = null;
    this.intervalTimer = null;
  }
}

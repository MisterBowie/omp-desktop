/**
 * Durable record of a dismissed update notice (ADR 0022).
 *
 * The version whose notice the user dismissed lives in the Host-owned app
 * settings JSON, but Electron Main is its only writer. The renderer edits
 * settings by sending back the whole object it last read, so a renderer copy
 * of this key would be stale the moment Main records a dismissal, and the next
 * unrelated settings save would bring the old value back. Main therefore strips
 * the key from every settings read and write that crosses the renderer bridge.
 */

export const UPDATE_DISMISSED_VERSION_KEY = "updateDismissedVersion";

/** Matches host-core's validation of the same key. */
const MAX_VERSION_LENGTH = 128;

type SettingsHost = {
  isAvailable(): boolean;
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
};

/** A stored dismissal, or null for an absent, cleared, or unusable value. */
export function parseDismissedVersion(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const version = value.trim();
  return version && version.length <= MAX_VERSION_LENGTH ? version : null;
}

/** The settings object without the Main-owned dismissal key. */
export function withoutMainOwnedUpdateSettings<T>(settings: T): T {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return settings;
  }
  if (!Object.prototype.hasOwnProperty.call(settings, UPDATE_DISMISSED_VERSION_KEY)) {
    return settings;
  }
  const { [UPDATE_DISMISSED_VERSION_KEY]: _dropped, ...rest } = settings as Record<
    string,
    unknown
  >;
  return rest as T;
}

/**
 * Read and write the dismissal through host-core's merging `settings.set`, so
 * a write touches this key only.
 */
export function createUpdateDismissalStore(getHost: () => SettingsHost | null) {
  const available = () => {
    const host = getHost();
    if (!host?.isAvailable()) throw new Error("host unavailable");
    return host;
  };
  return {
    readDismissedVersion: async (): Promise<string | null> => {
      const settings = await available().call<Record<string, unknown> | null>("settings.get");
      return parseDismissedVersion(settings?.[UPDATE_DISMISSED_VERSION_KEY]);
    },
    persistDismissedVersion: async (version: string | null): Promise<void> => {
      await available().call("settings.set", { [UPDATE_DISMISSED_VERSION_KEY]: version });
    },
  };
}

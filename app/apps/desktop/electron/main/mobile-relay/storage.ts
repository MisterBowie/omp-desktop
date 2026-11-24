import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateNoiseKeyPair, type NoiseKeyPair } from "@pi-desktop/mobile-relay";
import type { DeviceCredentialStore, DeviceRecord } from "@pi-desktop/racp";
import { isGlobalPermissionMode, type RacpPermissionMode } from "@pi-desktop/shared";

export type RelaySettings = { relayUrl: string; remoteMaxPermissionMode: RacpPermissionMode };
export function readJson<T>(path: string): T | undefined {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}
export function writeJson(path: string, value: unknown): void {
  const temporary = path + "." + randomUUID() + ".tmp";
  writeFileSync(temporary, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
  renameSync(temporary, path);
}
export function readRelaySettings(dataDir: string): RelaySettings | null {
  const config = readJson<{ enabled?: boolean; relayUrl?: string; remoteMaxPermissionMode?: unknown }>(join(dataDir, "mobile-relay.json"));
  if (config?.enabled !== true) return null;
  if (typeof config.relayUrl !== "string") throw Error("missing relay URL");
  const url = new URL(config.relayUrl);
  if (url.protocol !== "wss:" || url.href !== "wss://" + url.host + "/ws" || url.href !== config.relayUrl) throw Error("invalid relay URL");
  const mode = config.remoteMaxPermissionMode ?? "ask";
  if (!isGlobalPermissionMode(mode)) throw Error("invalid relay permission mode");
  return { relayUrl: url.href, remoteMaxPermissionMode: mode };
}

export interface SecretStorage {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(text: string): Buffer;
  decryptString(data: Buffer): string;
}
export type Installation = { installationId: string; serverId: string; installationToken: string };
export function digest(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}
export function wireId(value: unknown, bytes = 16): value is string {
  if (typeof value !== "string" || value.length !== Math.ceil(bytes * 4 / 3)) return false;
  const raw = Buffer.from(value, "base64url");
  return raw.length === bytes && raw.toString("base64url") === value;
}

export class RelayVault {
  private readonly directory: string;
  private readonly storage: SecretStorage;
  constructor(dataDir: string, storage: SecretStorage) {
    this.storage = storage;
    if (!storage.isEncryptionAvailable() || (process.platform === "linux" && storage.getSelectedStorageBackend?.() === "basic_text")) {
      throw Error("OS-protected storage unavailable");
    }
    this.directory = join(dataDir, "mobile-relay");
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
  }
  private load(name: string): string | undefined {
    const sealed = readJson<string>(join(this.directory, name));
    return sealed === undefined ? undefined : this.storage.decryptString(Buffer.from(sealed, "base64"));
  }
  private save(name: string, text: string): void {
    writeJson(join(this.directory, name), this.storage.encryptString(text).toString("base64"));
  }
  desktopKey(): NoiseKeyPair {
    const text = this.load("static-key.json");
    if (text === undefined) {
      const key = generateNoiseKeyPair();
      this.save("static-key.json", JSON.stringify([key.publicKey, key.secretKey].map(b => Buffer.from(b).toString("base64"))));
      return key;
    }
    const [pub, secret] = JSON.parse(text);
    const publicKey = Buffer.from(pub, "base64"), secretKey = Buffer.from(secret, "base64");
    if (publicKey.length !== 32 || secretKey.length !== 32) throw Error("invalid desktop identity");
    return { publicKey, secretKey };
  }
  installation(url: string): Installation | undefined {
    const text = this.load("installation-" + digest(url) + ".json");
    if (text === undefined) return undefined;
    const saved = JSON.parse(text);
    if (saved.url !== url || !wireId(saved.installationId) || !wireId(saved.serverId) || !wireId(saved.installationToken, 32)) throw Error("invalid enrollment");
    return saved;
  }
  saveInstallation(url: string, i: Installation): void {
    this.save("installation-" + digest(url) + ".json", JSON.stringify({ ...i, url }));
  }
}

export type MobileDevice = DeviceRecord & { sessionIds: string[]; scopeVersion?: string };
/** One file per pinned (URL, route, desktop key). Synchronous atomic changes
 * serialize grant changes and scope reads in the single owning main process. */
export class MobileDeviceStore implements DeviceCredentialStore {
  readonly enrollment: string;
  private readonly file: string;
  constructor(dataDir: string, url: string, serverId: string, publicKey: Uint8Array) {
    this.enrollment = digest(JSON.stringify([url, serverId, digest(publicKey)]));
    const directory = join(dataDir, "mobile-relay");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.file = join(directory, "grants-" + this.enrollment + ".json");
  }
  private rows(): MobileDevice[] { return readJson<MobileDevice[]>(this.file) ?? []; }
  device(id: string): MobileDevice | undefined { return this.rows().find(row => row.deviceId === id && !row.revokedAt); }
  async findDeviceByTokenHash(hash: string) { return this.rows().find(row => row.tokenHash === hash) ?? null; }
  async saveDevice(row: MobileDevice): Promise<void> {
    if (!/^[0-9a-f]{64}$/.test(row.tokenHash) || !Array.isArray(row.sessionIds) || !row.sessionIds.every(id => typeof id === "string")) throw Error("invalid mobile grant");
    const stored = this.rows();
    const previous = stored.find(r => r.deviceId === row.deviceId);
    const rows = stored.filter(r => r.deviceId !== row.deviceId);
    if (rows.some(r => r.tokenHash === row.tokenHash)) throw Error("duplicate device credential");
    // Persist the schema explicitly. A caller cannot accidentally serialize a bearer.
    const { deviceId, label, roles, tokenHash, createdAt, lastSeenAt, revokedAt, sessionIds } = row;
    const scope = (r: MobileDevice) => JSON.stringify([[...r.roles].sort(), [...r.sessionIds].sort(), r.revokedAt, r.tokenHash]);
    const scopeVersion = previous && scope(row) === scope(previous) ? previous.scopeVersion ?? "legacy" : randomUUID();
    writeJson(this.file, [...rows, { deviceId, label, roles, tokenHash, createdAt, lastSeenAt, revokedAt, sessionIds, scopeVersion }]);
  }
  async touchDevice(id: string, lastSeenAt: string) {
    const row = this.device(id);
    if (row) await this.saveDevice({ ...row, lastSeenAt });
  }
  async revokeDevice(id: string, revokedAt: string) {
    const row = this.device(id);
    if (!row) return false;
    await this.saveDevice({ ...row, revokedAt });
    return true;
  }
  async listDevices() { return this.rows(); }
  async findPairing() { return null; }
  async savePairing(): Promise<void> { throw Error("pairing unavailable"); }
  async consumePairing() { return false; }
}

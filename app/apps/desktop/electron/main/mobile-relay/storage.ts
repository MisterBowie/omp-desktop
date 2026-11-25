import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateNoiseKeyPair, type NoiseKeyPair } from "@pi-desktop/mobile-relay";
import { isGlobalPermissionMode, isMobileRelayUrl, type MobileRemoteState, type RacpPermissionMode } from "@pi-desktop/shared";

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
export function relayPreferences(dataDir: string): Pick<MobileRemoteState, "enabled" | "relayUrl" | "remoteMaxPermissionMode"> {
  const config = readJson<Partial<MobileRemoteState>>(join(dataDir, "mobile-relay.json"));
  const enabled = config?.enabled === true;
  const relayUrl = config?.relayUrl ?? "";
  if ((enabled || relayUrl !== "") && !isMobileRelayUrl(relayUrl)) throw Error("invalid relay URL");
  const mode = config?.remoteMaxPermissionMode ?? "ask";
  if (!isGlobalPermissionMode(mode)) throw Error("invalid relay permission mode");
  return { enabled, relayUrl, remoteMaxPermissionMode: mode };
}
export function readRelaySettings(dataDir: string): RelaySettings | null {
  const { enabled, relayUrl, remoteMaxPermissionMode } = relayPreferences(dataDir);
  return enabled ? { relayUrl, remoteMaxPermissionMode } : null;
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

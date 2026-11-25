import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { hashToken, newDeviceToken, newPairingToken, type DeviceCredentialStore, type DeviceRecord } from "@pi-desktop/racp";
import type { MobilePairingCode, MobileRemoteDevice } from "@pi-desktop/shared";
import { digest, readJson, writeJson } from "./storage";

type MobileDevice = DeviceRecord & { sessionIds: string[]; allOmpSessions?: true; scopeVersion?: string };
type GrantFile = { origin: string; devices: MobileDevice[] };
type Stored = GrantFile | MobileDevice[];

function grantPath(dataDir: string, enrollment: string) {
  if (!/^[0-9a-f]{64}$/.test(enrollment)) throw Error("invalid enrollment");
  return join(dataDir, "mobile-relay", "grants-" + enrollment + ".json");
}
function readGrants(file: string, origin: string): GrantFile {
  const data = readJson<Stored>(file);
  return !data || Array.isArray(data) ? { origin, devices: data ?? [] } : data;
}
export function listMobileDevices(dataDir: string): MobileRemoteDevice[] {
  let files: string[];
  try { files = readdirSync(join(dataDir, "mobile-relay")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  return files.flatMap(file => {
    const match = /^grants-([a-f0-9]{64})\.json$/.exec(file);
    if (!match) return [];
    const enrollment = match[1]!;
    const { origin, devices } = readGrants(grantPath(dataDir, enrollment), enrollment);
    return devices.map(({ deviceId, label, roles, createdAt, lastSeenAt, revokedAt }) =>
      ({ deviceId, label, roles, createdAt, lastSeenAt, revokedAt, enrollment, origin }));
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The durable write precedes channel teardown and queue cleanup. Safe to retry after a crash. */
export function revokeMobileDevice(dataDir: string, enrollment: string, id: string, revokedAt: string): boolean {
  const file = grantPath(dataDir, enrollment);
  const grants = readGrants(file, enrollment);
  const device = grants.devices.find(r => r.deviceId === id);
  if (!device) return false;
  if (!device.revokedAt) {
    device.revokedAt = revokedAt;
    device.scopeVersion = randomUUID();
    writeJson(file, grants);
  }
  return true;
}

/** A single main process owns this pinned route. Only the current offer digest lives in memory. */
export class MobileDeviceStore implements DeviceCredentialStore {
  readonly enrollment: string;
  private readonly file: string;
  private readonly fingerprint: string;
  private pending?: { id: string; tokenHash: string; expiresAt: string };
  private readonly dataDir: string;
  private readonly url: string;
  private readonly serverId: string;
  private readonly publicKey: Uint8Array;
  private readonly now: () => number;
  constructor(dataDir: string, url: string, serverId: string, publicKey: Uint8Array, now = Date.now) {
    this.dataDir = dataDir;
    this.url = url;
    this.serverId = serverId;
    this.publicKey = publicKey;
    this.now = now;
    this.fingerprint = digest(publicKey);
    this.enrollment = digest(JSON.stringify([url, serverId, this.fingerprint]));
    this.file = grantPath(dataDir, this.enrollment);
    const old = readJson<Stored>(this.file);
    if (old && (Array.isArray(old) || old.origin === this.enrollment)) {
      writeJson(this.file, { origin: url, devices: Array.isArray(old) ? old : old.devices });
    }
  }
  private rows(): MobileDevice[] { return readGrants(this.file, this.url).devices; }
  device(id: string) { return this.rows().find(row => row.deviceId === id && !row.revokedAt); }
  async findDeviceByTokenHash(hash: string) { return this.rows().find(row => row.tokenHash === hash) ?? null; }
  private put(row: MobileDevice) {
    if (!/^[0-9a-f]{64}$/.test(row.tokenHash) || !Array.isArray(row.sessionIds) || !row.sessionIds.every(id => typeof id === "string")) throw Error("invalid mobile grant");
    const stored = this.rows();
    const previous = stored.find(r => r.deviceId === row.deviceId);
    const rows = stored.filter(r => r.deviceId !== row.deviceId);
    if (rows.some(r => r.tokenHash === row.tokenHash)) throw Error("duplicate device credential");
    const { deviceId, label, roles, tokenHash, createdAt, lastSeenAt, revokedAt, sessionIds, allOmpSessions } = row;
    const scope = (r: MobileDevice) => JSON.stringify([r.allOmpSessions, [...r.roles].sort(), [...r.sessionIds].sort(), r.revokedAt, r.tokenHash]);
    const scopeVersion = previous && scope(row) === scope(previous) ? previous.scopeVersion ?? "legacy" : randomUUID();
    writeJson(this.file, { origin: this.url, devices: [...rows, { deviceId, label, roles, tokenHash, createdAt, lastSeenAt, revokedAt, sessionIds, allOmpSessions, scopeVersion }] });
  }
  async saveDevice(row: MobileDevice) { this.put(row); }
  async touchDevice(id: string, lastSeenAt: string) {
    const row = this.device(id);
    if (row) this.put({ ...row, lastSeenAt });
  }
  async revokeDevice(id: string, revokedAt: string) { return revokeMobileDevice(this.dataDir, this.enrollment, id, revokedAt); }
  async listDevices() { return this.rows(); }

  offer(): MobilePairingCode {
    const token = newPairingToken();
    const expiresAt = new Date(this.now() + 300_000).toISOString();
    const id = randomUUID();
    this.pending = { id, tokenHash: hashToken(token), expiresAt };
    const payload = { v: 1, relayUrl: this.url, serverId: this.serverId, desktopPublicKey: Buffer.from(this.publicKey).toString("base64"),
      pairingToken: token, expiresAt, minimumSecurityMode: "protected" };
    return { id, origin: new URL(this.url).origin, fingerprint: this.fingerprint, expiresAt,
      link: "omp-desktop://pair#offer=" + Buffer.from(JSON.stringify(payload)).toString("base64url") };
  }
  invalidateOffer() { this.pending = undefined; }
  get offerId() {
    if (this.pending && Date.parse(this.pending.expiresAt) <= this.now()) this.invalidateOffer();
    return this.pending?.id;
  }
  async findPairing(hash: string) { return this.pending?.tokenHash === hash && this.offerId ? this.pending! : null; }
  async savePairing(): Promise<void> { throw Error("mobile pairing requires a pinned offer"); }
  async consumePairing() { return false; } // Mobile exchange commits the device and consumes the offer together.
  exchange(hash: string, label: string) {
    if (!this.pending || this.pending.tokenHash !== hash || !this.offerId) return null;
    const deviceToken = newDeviceToken();
    const deviceId = "dev_" + randomUUID();
    const roles = ["owner"] as const;
    this.put({ deviceId, label, roles: [...roles], tokenHash: hashToken(deviceToken), createdAt: new Date(this.now()).toISOString(),
      allOmpSessions: true, sessionIds: [] });
    this.invalidateOffer();
    return { deviceId, deviceToken, roles: [...roles] };
  }
}

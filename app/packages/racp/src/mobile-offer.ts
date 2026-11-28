import { desktopFingerprint, fromBase64, toBase64 } from "@pi-desktop/mobile-relay";
import { isMobileRelayUrl } from "@pi-desktop/shared/mobile-remote";

export interface MobilePin { relayUrl: string; serverId: string; desktopPublicKey: string }
export interface MobileOffer extends MobilePin { pairingToken: string; expiresAt: number; fingerprint: string }

export function url64(data: Uint8Array): string {
  return toBase64(data).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
function unurl64(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw Error("invalid encoding");
  const padded = text.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  const bytes = fromBase64(padded);
  if (url64(bytes) !== text) throw Error("invalid encoding");
  return bytes;
}
function wireId(text: unknown, length: number): boolean {
  if (typeof text !== "string" || text.length !== Math.ceil(length * 4 / 3)) return false;
  try { return unurl64(text).length === length; } catch { return false; }
}
export function isDeviceBearer(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("pdt1.") && wireId(value.slice(5), 32);
}
export function checkPin(pin: MobilePin): void {
  if (!isMobileRelayUrl(pin.relayUrl) || !wireId(pin.serverId, 16)) throw Error("invalid desktop route");
  desktopFingerprint(pin.desktopPublicKey);
}
export function parseMobileOffer(link: string, now = Date.now()): MobileOffer {
  const prefix = "omp-desktop://pair#offer=";
  if (link.length > 4096 || !link.startsWith(prefix)) throw Error("invalid pairing offer");
  const json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(unurl64(link.slice(prefix.length)));
  const entry = JSON.parse(json);
  const keys = ["v", "relayUrl", "serverId", "desktopPublicKey", "pairingToken", "expiresAt", "minimumSecurityMode"];
  // JSON.parse collapses duplicate keys. All seven accepted fields are scalar, so
  // count the member separators outside JSON strings before trusting the result.
  const separators = json.match(/"(?:\\.|[^"\\])*"|:/g)?.filter(token => token === ":").length;
  if (!entry || separators !== keys.length || !keys.every(k => Object.hasOwn(entry, k)) ||
      entry.v !== 1 || entry.minimumSecurityMode !== "protected" ||
      typeof entry.pairingToken !== "string" || !entry.pairingToken.startsWith("ppt1.") || !wireId(entry.pairingToken.slice(5), 24) ||
      typeof entry.expiresAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(entry.expiresAt)) throw Error("invalid pairing offer");
  const expiresAt = Date.parse(entry.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now || expiresAt > now + 300_000 ||
      new Date(expiresAt).toISOString().slice(0, 19) !== entry.expiresAt.slice(0, 19)) throw Error("invalid expiry");
  checkPin(entry);
  const { relayUrl, serverId, desktopPublicKey, pairingToken } = entry;
  return { relayUrl, serverId, desktopPublicKey, pairingToken, expiresAt, fingerprint: desktopFingerprint(desktopPublicKey) };
}

import type { RacpPermissionMode, RacpRole } from "./racp.js";

export function isMobileRelayUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 280) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "wss:" || value !== "wss://" + url.host + "/ws") return false;
    if (url.hostname.startsWith("[")) return true; // URL validated the IPv6 literal.
    const domain = url.hostname.replace(/\.$/, "");
    return domain.length <= 253 && domain.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  } catch { return false; }
}

export function isMobileDeviceLabel(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && [...value].length <= 80 && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}

export interface MobileRemoteDevice {
  enrollment: string;
  deviceId: string;
  label: string;
  roles: RacpRole[];
  origin: string;
  createdAt: string;
  lastSeenAt?: string;
  revokedAt?: string;
}

export interface MobileRemoteState {
  enabled: boolean;
  online: boolean;
  relayUrl: string;
  remoteMaxPermissionMode: RacpPermissionMode;
  devices: MobileRemoteDevice[];
  offerId?: string;
}

export interface MobilePairingCode {
  id: string;
  link: string;
  origin: string;
  fingerprint: string;
  expiresAt: string;
}

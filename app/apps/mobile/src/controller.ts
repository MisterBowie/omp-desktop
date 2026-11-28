import { connectMobile, checkPin, isDeviceBearer, parseMobileOffer, type MobileOffer } from "@pi-desktop/racp/mobile-client";
import { isMobileDeviceLabel } from "@pi-desktop/shared/mobile-remote";
import type { MobileCopy } from "@pi-desktop/i18n/mobile";
import type { Enrollment, Vault } from "./vault";

type Page = "pair" | "scan" | "confirm" | "locked" | "working" | "connected";
export interface View {
  page: Page;
  notice?: string;
  origin?: string;
  fingerprint?: string;
  count?: number;
}

export class MobileController {
  private operation = new AbortController();
  private offer?: MobileOffer;
  private unsealedGrant?: { deviceLabel: string };
  private expires?: ReturnType<typeof setTimeout>;
  private paired = false;
  private presence?: AbortSignal;
  private refreshOnVisible = false;
  private available = false;
  private current: View = { page: "working" };
  constructor(private vault: Vault, private copy: MobileCopy, private render: (state: View) => void,
    private dial = connectMobile) {}

  private show(view: View) {
    const grant = this.unsealedGrant;
    if (view.page === "pair" && grant) {
      view = { ...view, notice: this.copy.incompletePairing.replace("{{label}}", () => grant.deviceLabel) };
    }
    this.current = view;
    this.render(view);
  }
  private stop() {
    this.presence = undefined;
    this.operation.abort();
    this.operation = new AbortController();
    clearTimeout(this.expires);
    this.offer = undefined;
    return this.operation.signal;
  }
  async start(notice?: string) {
    const signal = this.stop();
    try {
      const status = await this.vault.status();
      if (signal.aborted) return;
      this.paired = status.paired;
      this.available = status.available;
      this.show({ page: this.paired ? "locked" : "pair", notice: notice ?? (!status.available ? this.copy.unavailable : undefined) });
    } catch (error) {
      if (!signal.aborted && (error as {code?: string})?.code === "INVALIDATED") {
        this.paired = false;
        this.show({page: "pair", notice: this.copy.invalidated});
      } else if (!signal.aborted) this.show({ page: "locked", notice: this.copy.unavailable });
    }
  }
  lock = () => {
    this.stop();
    this.show({ page: this.paired ? "locked" : "pair" });
  };
  visibility(hidden: boolean) {
    // Only an OS authentication request made with no live channel may cover the page.
    if (hidden) {
      this.refreshOnVisible = this.presence !== this.operation.signal;
      if (this.refreshOnVisible) this.lock();
    } else if (this.refreshOnVisible) {
      this.refreshOnVisible = false;
      void this.start();
    }
  }
  private async withPresence<T>(signal: AbortSignal, invoke: () => Promise<T>): Promise<T> {
    this.presence = signal;
    try { return await invoke(); }
    finally { if (this.presence === signal) this.presence = undefined; }
  }
  scan = () => { this.stop(); this.unsealedGrant = undefined; this.show({ page: "scan" }); };
  cameraFailed = () => { this.stop(); this.show({ page: "pair", notice: this.copy.camera }); };
  decoded = (link: string) => {
    if (this.current.page !== "scan") return;
    try {
      const offer = parseMobileOffer(link);
      this.offer = offer;
      this.expires = setTimeout(() => { this.stop(); this.show({ page: "pair", notice: this.copy.invalid }); }, offer.expiresAt - Date.now());
      this.show({ page: "confirm", origin: new URL(offer.relayUrl).origin, fingerprint: offer.fingerprint });
    } catch { this.stop(); this.show({ page: "pair", notice: this.copy.invalid }); }
  };
  async pair(label: string) {
    const offer = this.offer;
    if (!offer || this.current.page !== "confirm" || !isMobileDeviceLabel(label)) return;
    const signal = this.stop();
    if (offer.expiresAt <= Date.now()) { this.show({ page: "pair", notice: this.copy.invalid }); return; }
    if (!this.available) { await this.start(this.copy.unavailable); return; }
    this.show({ page: "working" });
    const pin = { relayUrl: offer.relayUrl, serverId: offer.serverId, desktopPublicKey: offer.desktopPublicKey };
    const device = { deviceLabel: label.trim() };
    try {
      await this.withPresence(signal, () => this.vault.prepareSeal({title: this.copy.seal, cancel: this.copy.cancel}));
      signal.throwIfAborted();
      if (Date.now() >= offer.expiresAt) { await this.start(this.copy.invalid); return; }
      const bootstrap = await this.dial(pin, offer.pairingToken, { signal, onDisconnect() {} });
      offer.pairingToken = "";
      let grant;
      try {
        signal.throwIfAborted();
        grant = await bootstrap.request<{ deviceToken: string; roles: string[] }>("connection/pair", device);
        this.unsealedGrant = device;
      } finally { await bootstrap.close(); }
      signal.throwIfAborted();
      if (!isDeviceBearer(grant.deviceToken) || !grant.roles?.includes("owner")) throw Error("invalid grant");
      const enrollment = { ...pin, deviceToken: grant.deviceToken };
      await this.withPresence(signal, () => this.vault.seal({ title: this.copy.seal, cancel: this.copy.cancel, record: JSON.stringify(enrollment) }));
      if (this.unsealedGrant === device) this.unsealedGrant = undefined;
      signal.throwIfAborted();
      this.paired = true;
      await this.connect(enrollment, signal);
    } catch (error) {
      if (this.unsealedGrant === device) {
        if (!signal.aborted) this.lock();
        else this.show(this.current);
      } else if (!signal.aborted) await this.failure(error);
    }
  }
  async unlock() {
    if (this.current.page !== "locked") return;
    const signal = this.stop();
    this.show({ page: "working" });
    try {
      const value = await this.withPresence(signal, () => this.vault.unlock({ title: this.copy.unlock, cancel: this.copy.cancel }));
      signal.throwIfAborted();
      const enrollment: Enrollment = JSON.parse(value.record);
      value.record = "";
      checkPin(enrollment);
      if (!isDeviceBearer(enrollment.deviceToken)) throw Error("invalid stored grant");
      await this.connect(enrollment, signal);
    } catch (error) { if (!signal.aborted) await this.failure(error); }
  }
  private async connect(enrollment: Enrollment, signal: AbortSignal) {
    const { relayUrl, serverId, desktopPublicKey } = enrollment;
    const connecting = this.dial({ relayUrl, serverId, desktopPublicKey }, enrollment.deviceToken, {
      signal, onDisconnect: revoked => {
        if (!signal.aborted) void this.failure({ code: revoked ? "UNAUTHORIZED" : "HOST_DISCONNECTED" });
      },
    });
    enrollment.deviceToken = "";
    const client = await connecting;
    const { sessions } = await client.request<{ sessions: unknown[] }>("session/list", {});
    if (!Array.isArray(sessions)) throw Error("Invalid session list");
    if (!signal.aborted) this.show({ page: "connected", count: sessions.length });
  }
  private async failure(error: unknown) {
    this.stop();
    const code = (error as {code?: string})?.code;
    if (code === "UNAUTHORIZED" && this.paired) {
      try { await this.vault.erase(); } catch { await this.start(this.copy.failed); return; }
      await this.start(this.copy.revoked);
    } else if (code === "LOCKED") await this.start(this.copy.verify);
    else await this.start(code === "INVALIDATED" ? this.copy.invalidated : this.copy.failed);
  }
}

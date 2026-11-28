import { describe, expect, it, vi } from "vitest";
import { generateNoiseKeyPair, ProtectedChannel, toBase64, type RelayFrame } from "@pi-desktop/mobile-relay";
import { runDeviceVectors } from "@pi-desktop/mobile-relay/conformance";
import { connectMobile, isDeviceBearer, parseMobileOffer, url64 } from "@pi-desktop/racp/mobile-client";
import { isMobileDeviceLabel } from "@pi-desktop/shared/mobile-remote";
import { supportedLocales } from "@pi-desktop/i18n";
import { mobileCopy } from "@pi-desktop/i18n/mobile";
import { MobileController, type View } from "../src/controller";

const keys = generateNoiseKeyPair();
const pin = { relayUrl: "wss://relay.invalid/ws", serverId: url64(new Uint8Array(16)), desktopPublicKey: toBase64(keys.publicKey) };
const bearer = (device: boolean) => (device ? "pdt1." : "ppt1.") + url64(crypto.getRandomValues(new Uint8Array(device ? 32 : 24)));
const offer = () => ({ ...pin, v: 1, pairingToken: bearer(false), expiresAt: new Date(Date.now() + 295_000).toISOString(), minimumSecurityMode: "protected" });
const encode = (json: string) => "omp-desktop://pair#offer=" + url64(new TextEncoder().encode(json));
describe("local QR decoding", () => {
  it("pins the origin, route, raw key fingerprint and checks the name in Unicode code points", () => {
    const input = offer();
    const result = parseMobileOffer(encode(JSON.stringify(input)));
    expect(result.relayUrl).toBe(pin.relayUrl);
    expect(result.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(isMobileDeviceLabel("🖐".repeat(80))).toBe(true);
    for (const label of ["", " ", "A\u009f", "🖐".repeat(81)]) expect(isMobileDeviceLabel(label)).toBe(false);
  });
  it.each([
    ["missing", (x: Record<string,unknown>) => { delete x.serverId; }],
    ["unknown", (x: Record<string,unknown>) => { x.extra = 1; }],
    ["version", (x: Record<string,unknown>) => { x.v = 2; }],
    ["downgrade", (x: Record<string,unknown>) => { x.minimumSecurityMode = "plain"; }],
    ["expired", (x: Record<string,unknown>) => { x.expiresAt = new Date(0).toISOString(); }],
    ["too long", (x: Record<string,unknown>) => { x.expiresAt = new Date(Date.now() + 400_000).toISOString(); }],
    ["key padding", (x: Record<string,unknown>) => { x.desktopPublicKey = pin.desktopPublicKey.slice(0,-1); }],
    ["low order zero", (x: Record<string,unknown>) => { x.desktopPublicKey = toBase64(new Uint8Array(32)); }],
    ["low order one", (x: Record<string,unknown>) => { const k = new Uint8Array(32); k[0] = 1; x.desktopPublicKey = toBase64(k); }],
    ["query", (x: Record<string,unknown>) => { x.relayUrl = pin.relayUrl + "?x"; }],
    ["route padding bits", (x: Record<string,unknown>) => { x.serverId = pin.serverId.slice(0, -1) + "B"; }],
    ["wrong bearer", (x: Record<string,unknown>) => { x.pairingToken = bearer(true); }],
  ] as const)("rejects %s", (_, change) => {
    const x = offer(); change(x); expect(() => parseMobileOffer(encode(JSON.stringify(x)))).toThrow();
  });
  it("rejects duplicated escaped keys, noncanonical fragments, query parameters and invalid UTF-8", () => {
    const json = JSON.stringify(offer());
    const good = encode(json);
    for (const bad of [encode(json.replace("{", '{"\\u0076":1,')), good+"=", good.replace("#", "?#"), good.replace("#offer=", "#offer=%"), "omp-desktop://pair#offer=_w"])
      expect(() => parseMobileOffer(bad)).toThrow();
  });
});
it("compares both published vectors, the OMP known answers and all record rejection cases", () => {
  const suite = runDeviceVectors();
  expect([suite.published.length, suite.digests.length, suite.rejected.length]).toEqual([2,3,8]);
});

function endpoint(mode = "accept") {
  const calls: string[] = [];
  let closed = false;
  let deliver!: (frame: RelayFrame) => void;
  let channel!: ProtectedChannel;
  let sock!: WebSocket;
  const socket = (url: URL, protocol: string) => {
    expect([...url.searchParams.keys()]).toEqual(["v","role","serverId","connectionId"]);
    const s = { protocol, bufferedAmount: 0, close() { closed = true; channel.dispose(); },
      send(frame: RelayFrame) { queueMicrotask(() => { if (!closed) channel.receive(frame); }); },
      onopen: null, onmessage: null, onclose: null, onerror: null };
    sock = s as unknown as WebSocket;
    deliver = frame => queueMicrotask(() => { if (!closed) sock.onmessage?.({ data: typeof frame === "string" ? frame : Uint8Array.from(frame).buffer } as MessageEvent); });
    channel = new ProtectedChannel({ role: "desktop", keyPair: keys }, {
      ready() {}, send: deliver, close() { sock.onclose?.({} as CloseEvent); }, record(text) {
        const m = JSON.parse(text);
        if (m.type === "auth") {
          expect(m.connectionId).toBe(url.searchParams.get("connectionId"));
          expect(isDeviceBearer(m.token)).toBe(true);
          channel.send(JSON.stringify(mode === "revoke" ? { type: "auth_error", v: 1, code: "UNAUTHORIZED" } : {type:"auth_ok",v:1}));
        } else {
          calls.push(m.method);
          if (m.id) channel.send(JSON.stringify({jsonrpc:"2.0",id:m.id,result: m.method === "connection/initialize" ?
            {protocolVersion:"1.0", capabilities:{mobileRelayProfile: mode === "wrong-profile" ? 0 : 1},limits:{maxFrameBytes:65536}} : m.method === "events/subscribe" ? {subscriptionId:"host",replayComplete:true} : {sessions:[],cursor:{epoch:"test",sequence:0}} }));
        }
      },
    });
    queueMicrotask(() => sock.onopen?.({} as Event));
    return sock;
  };
  return {socket, calls, isClosed: () => closed, close: () => sock.onclose?.({code:4001} as CloseEvent),
    revoke: () => channel.send(JSON.stringify({type:"auth_error",v:1,code:"UNAUTHORIZED"})) };
}

it.each(["accept","wrong-profile","revoke","network-close"])("protected admission and connection lifecycle (%s)", async mode => {
  const server = endpoint(mode), abort = new AbortController(), disconnected = vi.fn();
  const connecting = connectMobile(pin, bearer(true), {socket:server.socket, signal:abort.signal, onDisconnect:disconnected});
  if (mode === "revoke" || mode === "wrong-profile") {
    await expect(connecting).rejects.toMatchObject({code:mode === "revoke" ? "UNAUTHORIZED" : "PROTOCOL_MISMATCH"});
  } else {
    const c = await connecting;
    await expect(c.request("session/list",{})).resolves.toEqual({sessions:[], cursor:{epoch:"test", sequence:0}});
    expect(server.calls).toEqual(["connection/initialize","notifications/initialized","session/list"]);
    if (mode === "network-close") server.close(); else server.revoke();
    await Promise.resolve();
    expect(disconnected).toHaveBeenCalledWith(mode !== "network-close");
  }
  if (mode === "wrong-profile") expect(server.calls).toEqual(["connection/initialize"]);
  expect(server.isClosed()).toBe(true);
});
it("ignores a late biometric result after lock", async () => {
  let unlock!: (result: {record:string}) => void;
  const vault = {status: async () => ({paired:true,available:true}), unlock: () => new Promise<{record:string}>(r => { unlock=r; }), erase:vi.fn(),seal:vi.fn(),prepareSeal:vi.fn()};
  const views: View[] = [], dial = vi.fn();
  const app = new MobileController(vault,mobileCopy("en"),v => views.push(v),dial);
  await app.start();
  const unlocking = app.unlock();
  app.lock();
  unlock({record:JSON.stringify({...pin,deviceToken:bearer(true)})});
  await unlocking;
  expect(dial).not.toHaveBeenCalled();
  expect(views.at(-1)?.page).toBe("locked");
});

it("keeps a completed system credential confirmation when the WebView reports visible late", async () => {
  const vault = {
    status: async () => ({paired: true, available: true}),
    unlock: async () => ({record: JSON.stringify({...pin, deviceToken: bearer(true)})}),
    prepareSeal: vi.fn(), seal: vi.fn(), erase: vi.fn(),
  };
  const server = endpoint();
  let app!: MobileController;
  const views: View[] = [];
  const dial: typeof connectMobile = (pin, token, options) => {
    app.visibility(false);
    return connectMobile(pin, token, {...options, socket: server.socket});
  };
  app = new MobileController(vault, mobileCopy("en"), v => views.push(v), dial);
  await app.start();
  const unlocking = app.unlock();
  app.visibility(true);
  await unlocking;
  expect(views.at(-1)?.remote?.fresh).toBe(true);
  expect(views.at(-1)?.remote?.rows).toHaveLength(0);
  app.lock();
  expect(server.isClosed()).toBe(true);
});

describe("pairing notices", () => {
  const locked = { code: "LOCKED" };

  function setup(language: string, paired = false) {
    const copy = mobileCopy(language);
    const exchange = vi.fn().mockResolvedValue({ deviceToken: bearer(true), roles: ["owner"] });
    const dial = vi.fn()
      .mockResolvedValueOnce({ request: exchange, close: vi.fn() })
      .mockRejectedValue(new Error("Desktop unavailable"));
    const vault = {
      status: async () => ({ paired, available: true }),
      prepareSeal: vi.fn(async () => {}),
      seal: vi.fn(async () => { paired = true; }),
      unlock: vi.fn().mockRejectedValue(locked),
      erase: vi.fn(),
    };
    const views: View[] = [];
    const app = new MobileController(vault, copy, view => views.push(view), dial);
    async function pair(label: string) {
      await app.start();
      app.scan();
      app.decoded(encode(JSON.stringify(offer())));
      await app.pair(label);
    }
    return { app, copy, dial, exchange, pair, vault, views };
  }

  it("asks to verify again when authorization is cancelled before exchange or during unlock", async () => {
    const first = setup("en");
    first.vault.prepareSeal.mockRejectedValueOnce(locked);
    await first.pair("Pixel");
    expect(first.views.at(-1)).toEqual({ page: "pair", notice: "Verification required. Try again." });
    expect(first.dial.mock.calls.length).toBe(0);

    const saved = setup("en", true);
    await saved.app.start();
    await saved.app.unlock();
    expect(saved.views.at(-1)).toEqual({ page: "locked", notice: "Verification required. Try again." });
    expect(saved.vault.erase).not.toHaveBeenCalled();
  });

  it.each(supportedLocales.map(locale => locale.id))("names the issued device when sealing fails (%s)", async language => {
    const { copy, dial, exchange, pair, vault, views } = setup(language);
    const label = "Pixel $& <R&D>";
    vault.seal.mockRejectedValueOnce(locked);
    await pair("  " + label + "  ");
    expect(exchange).toHaveBeenCalledWith("connection/pair", { deviceLabel: label });
    expect(dial.mock.calls.length).toBe(1);
    expect(views.at(-1)).toEqual({ page: "pair", notice: copy.incompletePairing.split("{{label}}").join(label) });
    expect(views.at(-1)?.notice).toContain(label);
  });

  it("preserves the revocation notice after an interrupted save and clears it for the next scan", async () => {
    const { app, pair, vault, views } = setup("en");
    vault.seal.mockImplementationOnce(async () => { app.lock(); throw locked; });
    await pair("Travel phone");
    await app.start();
    expect(views.at(-1)?.notice).toContain("revoke “Travel phone”");
    app.scan();
    app.lock();
    expect(views.at(-1)).toEqual({ page: "pair" });
  });

  it("keeps a sealed grant when the first device connection fails", async () => {
    const { copy, pair, vault, views } = setup("en");
    await pair("Pixel");
    expect(views.at(-1)).toEqual({ page: "locked", notice: copy.failed });
    expect(vault.erase).not.toHaveBeenCalled();
  });
});

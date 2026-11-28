import assert from "node:assert/strict";
import test from "node:test";
import { connectMobile, parseMobileOffer } from "@pi-desktop/racp/mobile-client";
import { fixture, until } from "./fixture.mjs";

test("production browser client pairs, lists, locks and receives authenticated revocation", {timeout:90000}, async () => {
  const desktop = await fixture({firstPair:true});
  const owner = new AbortController();
  try {
    const offer = parseMobileOffer(desktop.code.link);
    const open = (token, signal, onDisconnect = () => {}) => connectMobile(offer, token, {signal, onDisconnect});
    const bootstrap = await open(offer.pairingToken, owner.signal);
    const grant = await bootstrap.request("connection/pair", {deviceLabel:"MR4a fixture"});
    await bootstrap.close();
    const locked = new AbortController();
    const first = await open(grant.deviceToken, locked.signal);
    assert.ok((await first.request("session/list", {})).sessions.some(row => row.id === desktop.id));
    locked.abort();
    await assert.rejects(first.request("session/list", {}));
    let revoked;
    const second = await open(grant.deviceToken, owner.signal, v => { revoked=v; });
    assert.ok((await second.request("session/list", {})).sessions.length);
    const row = desktop.relay().state().devices.find(d => d.deviceId === grant.deviceId);
    await desktop.relay().revoke(row.enrollment, row.deviceId);
    await until(() => revoked === true, "encrypted device revocation");
    await assert.rejects(open(grant.deviceToken, owner.signal), {code:"UNAUTHORIZED"});
  } finally { owner.abort(); await desktop.close(); }
});

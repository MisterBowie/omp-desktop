// Interactive Android device fixture. Stdout contains only public status and counts.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QRCodeSVG } from "qrcode.react";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fixture } from "./fixture.mjs";

const folder = await mkdtemp(join(tmpdir(), "omp-mobile-qr-"));
const page = join(folder, "pair.html");
const desktop = await fixture({firstPair:true});
const input = createInterface({input: process.stdin});
let expiry;
try {
  console.log("TLS port", new URL(desktop.route.relayUrl).port);
  for await (const command of input) {
    if (command === "close") break;
    if (command === "route") console.log("Public route", desktop.route.serverId);
    if (command === "offer") {
      const code = desktop.relay().offer();
      const svg = renderToStaticMarkup(createElement(QRCodeSVG, {value:code.link, size:440, marginSize:4}));
      // Values below originate at the fixture, never from scanner or relay input.
      const html = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><title>OMP Remote pairing</title>' +
        '<h1>OMP Remote</h1>' + svg + '<p>' + code.origin + '</p><p>' + code.fingerprint + '</p><p>' + code.expiresAt + '</p></html>';
      await writeFile(page, html, { mode:0o600 }); await chmod(page, 0o600);
      clearTimeout(expiry);
      expiry = setTimeout(() => { void rm(page, {force:true}); }, Math.max(0,Date.parse(code.expiresAt)-Date.now()));
      console.log("QR page", page, "expires", code.expiresAt);
    }
    const devices = desktop.relay().state().devices.filter(d => !d.revokedAt);
    if (devices.length) await rm(page, {force:true});
    if (command === "status") console.log("Active grants", devices.length, "TLS connections", desktop.liveTlsConnections());
    if (command === "revoke" && devices.length === 1) {
      await desktop.relay().revoke(devices[0].enrollment, devices[0].deviceId);
      console.log("Revoked");
    }
  }
} finally {
  input.close();
  process.stdin.destroy();
  clearTimeout(expiry);
  await rm(folder, {recursive:true, force:true});
  await desktop.close();
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QRCodeSVG } from "qrcode.react";
import { fixture, until } from "./fixture.mjs";
import { seedSession, sessionLimits } from "./session-seed.mjs";
import { connectPage, sessionJourney } from "./session-ui-driver.mjs";

const progress = process.env.OMP_MR4B_PROGRESS;
assert.ok(progress, "Set OMP_MR4B_PROGRESS to this run's private progress file");
const log = status => appendFileSync(progress, new Date().toISOString() + " " + status + "\n", {mode:0o600});
const app = "net.misterbowie.ompremote", apk = fileURLToPath(new URL("../../../mobile/android/app/build/outputs/apk/debug/app-debug.apk", import.meta.url));
const adb = (...args) => execFileSync(join(homedir(), "Library/Android/sdk/platform-tools/adb"), ["-d", ...args],
  {stdio:["ignore","pipe","pipe"], encoding:"utf8", timeout:120000}).trim();
const userWait = 20 * 60_000;
let installed = false, reverse, forward, ui, f, need;
function prompt(status) {
  if (need === status) return;
  if (need) log("CANCEL_" + need.split(" ")[0]);
  need = status;
  if (need) log(need);
}

async function scan() {
  const offer = f.relay().offer();
  // Supply pixels to the scanner for UI automation. Optical scanning is covered by MR4a.
  const svg = renderToStaticMarkup(createElement(QRCodeSVG, {value:offer.link, size:720, marginSize:4}));
  await ui.evaluate(`(() => {
    const svg = new DOMParser().parseFromString(${JSON.stringify(svg)}, "image/svg+xml");
    const size = Number(svg.documentElement.getAttribute("viewBox").split(" ").pop());
    const paths = [...svg.querySelectorAll("path")].map(p=>[p.getAttribute("fill"), new Path2D(p.getAttribute("d"))]);
    const proto = CanvasRenderingContext2D.prototype, original = proto.drawImage;
    proto.drawImage = function(source,...args) {
      if (!(source instanceof HTMLVideoElement)) return original.call(this,source,...args);
      const {width,height}=this.canvas, scale=Math.max(1,Math.floor(Math.min(width,height)/size));
      this.save(); this.fillStyle="white"; this.fillRect(0,0,width,height);
      this.translate(Math.floor((width-size*scale)/2),Math.floor((height-size*scale)/2)); this.scale(scale,scale);
      for (const [color,path] of paths) {this.fillStyle=color; this.fill(path);}
      this.restore();
    };
    window.restoreFixtureFrame = () => {proto.drawImage=original; delete window.restoreFixtureFrame;};
  })()`);
  await ui.click("[data-page=pair] button");
  await ui.wait("!!document.querySelector('[data-page=confirm] code')", "QR decoded");
  await ui.evaluate("window.restoreFixtureFrame()");
  assert.ok(await ui.evaluate("document.querySelector('code').textContent.replaceAll(' ','') === " + JSON.stringify(offer.fingerprint) +
    " && document.querySelector('dd').textContent === " + JSON.stringify(offer.origin)), "offered desktop pin and relay match");
  await ui.click("[data-page=confirm] button");
}
async function run() {
  await until(async () => {
    try { return adb("shell","getprop","ro.product.model") === "Pixel 4 XL"; }
    catch { prompt("NEED_USB_PIXEL Connect the Pixel 4 XL over USB."); await pause(2900); return false; }
  }, "authorized Pixel USB connection", userWait);
  prompt();
  assert.equal(adb("shell","getprop","ro.build.version.sdk"), "29");
  assert.equal(adb("shell","pm","list","packages",app), "", "fresh install required");
  assert.ok(adb("install", apk).includes("Success"));
  installed = true;
  adb("shell","pm","grant",app,"android.permission.CAMERA");
  log("PASS_FRESH_INSTALL");
  f = await fixture({firstPair:true, limits:sessionLimits});
  await seedSession(f);
  log("PASS_DESKTOP_SEED");
  const port = new URL(f.route.relayUrl).port;
  adb("reverse","--no-rebind","tcp:" + port,"tcp:" + port); reverse = "tcp:" + port;
  adb("shell","input","keyevent","KEYCODE_WAKEUP");
  const guarded = () => /(?:mShowingLockscreen|isStatusBarKeyguard|mDreamingLockscreen)=true/.test(adb("shell","dumpsys","window","policy"));
  if (guarded()) {
    adb("shell","wm","dismiss-keyguard");
    prompt("NEED_PIN_DEVICE Unlock the Pixel using its own system PIN screen.");
    await until(async () => { await pause(600); return !guarded(); }, "device unlock", userWait);
    prompt();
  }
  adb("shell","am","start","-n", app + "/.MainActivity");
  const pid = await until(() => { try { return adb("shell","pidof",app); } catch { return false; } }, "app started");
  assert.match(pid, /^\d+$/);
  forward = "tcp:" + adb("forward","tcp:0","localabstract:webview_devtools_remote_" + pid);
  ui = await connectPage(forward.slice(4), "https://localhost");
  log("PASS_WEBVIEW_ATTACHED");
  const deadline = Date.now() + userWait;
  while (Date.now() < deadline) {
    const page = await ui.evaluate("document.querySelector('[data-page]')?.dataset.page");
    if (page === "connected") break;
    if (page === "pair") { prompt(); await scan(); prompt("NEED_PIN_PAIR Enter the PIN on the Pixel's system credential screen."); }
    if (page === "locked") { await ui.click("[data-page=locked] button"); prompt("NEED_PIN_UNLOCK Enter the PIN on the Pixel's system credential screen."); }
    await pause(500);
  }
  await ui.wait("!!document.querySelector('[data-online=true]')", "authenticated device");
  prompt();
  log("PASS_DEVICE_PAIRING");
  await sessionJourney(f, ui, {log, input: async page => {
    await page.evaluate(`(() => {const t=document.querySelector('textarea'); window.fixtureComposing=false;
      t.addEventListener('compositionstart',()=>{window.fixtureComposing=true});
      t.addEventListener('compositionend',()=>{window.fixtureComposing=false}); t.focus();})()`);
    // A trusted tap opens the soft keyboard. Coordinates come from the current layout.
    const point = await page.evaluate("(() => {const r=document.querySelector('textarea').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
    await page.rpc("Input.dispatchTouchEvent", {type:"touchStart",touchPoints:[point]});
    await page.rpc("Input.dispatchTouchEvent", {type:"touchEnd",touchPoints:[]});
    prompt("NEED_IME_CHINESE Type one short Chinese sentence ending in 。 using the phone IME. The script sends it.");
    await page.wait("!window.fixtureComposing && /[\\u3400-\\u9fff].*。$/.test(document.querySelector('textarea').value)", "committed Chinese input", userWait);
    prompt();
    await page.click("[data-action=send]");
  }});
  log("PASS_DEVICE_JOURNEY");
}
try { await run(); }
catch (error) {
  const locations = (error.stack ?? "").match(/session-(?:ui-driver|device)\.mjs:\d+:\d+/g) ?? [];
  log("FAILED_DEVICE_JOURNEY " + locations.slice(0,3).join(" "));
  throw Error(error.message.startsWith("Fixture document rejected") || error.message.startsWith("timed out waiting for ") ?
    error.message : "Device operation failed at " + locations.slice(0,2).join(" "));
}
finally {
  prompt();
  ui?.close();
  try { await f?.close(); } finally {
    if (forward) { try { adb("forward","--remove",forward); } catch { log("CHECK_FORWARD_CLEANUP"); } }
    if (reverse) { try { adb("reverse","--remove",reverse); } catch { log("CHECK_REVERSE_CLEANUP"); } }
    if (installed) { assert.ok(adb("uninstall",app).includes("Success")); log("PASS_UNINSTALL"); }
  }
}

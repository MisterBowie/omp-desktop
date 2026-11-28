// Point ADB's forward at this app's WebView PID. Print only audit results.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { runDeviceVectors } from "@pi-desktop/mobile-relay/conformance";

const port = Number(process.argv[2]);
assert.ok(Number.isSafeInteger(port) && port > 0 && port < 65536);
const origin = "http://127.0.0.1:" + port;
const targets = await (await fetch(origin + "/json/list")).json();
const target = targets.find(t => t.type === "page" && new URL(t.url).origin === "https://localhost");
assert.ok(target, "Bundled foreground WebView required");
const endpoint = new URL(target.webSocketDebuggerUrl);
assert.equal(endpoint.host, new URL(origin).host);
const socket = new WebSocket(endpoint);
await once(socket, "open");
let id = 0;
async function rpc(method, params) {
  const callId = ++id;
  socket.send(JSON.stringify({id:callId,method,params}));
  for (;;) {
    const [event] = await once(socket, "message", {signal:AbortSignal.timeout(8000)});
    const data = JSON.parse(event.data);
    if (data.id !== callId) continue;
    assert.ok(!data.error, "CDP request failed");
    return data.result;
  }
}
async function evaluate(expression) {
  const r = await rpc("Runtime.evaluate", {expression,returnByValue:true,awaitPromise:true});
  assert.ok(!r.exceptionDetails, "WebView evaluation failed");
  return r.result.value;
}
try {
  const vectors = await evaluate("window.ompVectorResult");
  const node = runDeviceVectors();
  assert.ok(vectors && JSON.stringify(vectors) === JSON.stringify(node), "WebView vector bytes differ from Node");
  const digest = createHash("sha256").update(JSON.stringify(vectors)).digest("hex");
  const storage = await evaluate(`(async () => ({
    local:localStorage.length, session:sessionStorage.length,
    databases:(await indexedDB.databases()).length, caches:(await caches.keys()).length
  }))()`);
  storage.cookies = (await rpc("Network.getCookies", {urls:["https://localhost/"]})).cookies.length;
  assert.ok(Object.values(storage).every(n => n === 0), "Unexpected Web storage");
  const {paired,available,secure,strongResult,credentialResult,mode} = await evaluate("window.Capacitor.Plugins.DeviceVault.status()");
  const page = await evaluate("document.querySelector('[data-page]')?.dataset.page");
  const videoLive = page === "scan" ? await evaluate(`(() => {
    const video = document.querySelector("video");
    return !!video?.videoWidth && video.srcObject?.getVideoTracks().some(t => t.readyState === "live");
  })()`) : undefined;
  const sessions = page === "connected" ? await evaluate(`(() => {
    const list = document.querySelector('[data-fresh=true] .session-list');
    return list ? list.querySelectorAll('[data-session]').length : undefined;
  })()`) : undefined;
  const confirmation = page === "confirm" ? await evaluate(`({
    origin: document.querySelector("dd")?.textContent,
    fingerprint: /^[a-f0-9]{64}$/.test(document.querySelector("code")?.textContent.replaceAll(" ", ""))
  })`) : undefined;
  console.log(JSON.stringify({digest, rejected:vectors.rejected.length, storage, paired, available, secure, strongResult, credentialResult, mode, page, sessions, confirmation, videoLive}));
  if (process.argv[3] === "probe") {
    const tlsPort = Number(process.argv[4]), route = process.argv[5];
    assert.ok(tlsPort > 0 && tlsPort < 65536 && /^[A-Za-z0-9_-]{22}$/.test(route));
    const url = new URL("wss://127.0.0.1:" + tlsPort + "/ws");
    url.search = new URLSearchParams({v:"2",role:"client",serverId:route,connectionId:Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url")}).toString();
    const opened = await evaluate(`new Promise(resolve => {
      const ws = new WebSocket(${JSON.stringify(url.href)}, "omp-relay.v1");
      const timer = setTimeout(() => { ws.close(); resolve(false); }, 5000);
      ws.onopen = () => { clearTimeout(timer); ws.close(); resolve(ws.protocol === "omp-relay.v1"); };
      ws.onerror = () => { clearTimeout(timer); resolve(false); };
    })`);
    assert.equal(opened, true, "Device WSS route unavailable");
    console.log("Device WSS route opened");
  }
  if (process.argv[3] === "scan") {
    assert.equal(page, "pair");
    await evaluate("document.querySelector('button').click()");
  }
  if (process.argv[3] === "label") {
    assert.equal(page, "confirm");
    await evaluate(`(() => { const e=document.querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'MR4A-DEVICE-CANARY'); e.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  }
  if (process.argv[3] === "unlock") {
    assert.equal(page, "locked");
    await evaluate("document.querySelector('button').click()");
  }
} finally { socket.close(); }

import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { connectMobile, parseMobileOffer } from "@pi-desktop/racp/mobile-client";
import { fixture, until } from "./fixture.mjs";
import { seedSession, sessionLimits } from "./session-seed.mjs";
import { connectPage, sessionJourney, simulatedIme } from "./session-ui-driver.mjs";

test("E2E-MOBILE-session-on-device / mounted Chromium UI, composition, cards and reconciliation", {timeout:180000}, async t => {
  const f = await fixture({firstPair:true, limits:sessionLimits}); t.after(f.close);
  await seedSession(f);
  const offer = parseMobileOffer(f.relay().offer().link), signal = new AbortController().signal;
  const bootstrap = await connectMobile(offer, offer.pairingToken, {signal,onDisconnect() {}});
  const {deviceToken} = await bootstrap.request("connection/pair", {deviceLabel:"MR4b UI fixture"});
  await bootstrap.close();
  const dir = await mkdtemp(join(tmpdir(),"omp-remote-renderer-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const mobile = fileURLToPath(new URL("../../../mobile/", import.meta.url));
  const bundle = await build({stdin:{resolveDir: mobile, loader:"tsx", contents:`
    import {createRoot} from "react-dom/client";
    import {mobileCopy} from "@pi-desktop/i18n/mobile";
    import {connectMobile} from "@pi-desktop/racp/mobile-client";
    import {RemoteSessions} from "./src/remote-sessions";
    import {SessionScreen} from "./src/session-screen";
    window.mount = enrollment => {
      const lifetime = new AbortController();
      const remote = new RemoteSessions(enrollment, lifetime.signal, connectMobile, () => lifetime.abort());
      createRoot(document.getElementById("root")).render(<SessionScreen remote={remote} copy={mobileCopy("en")} lock={()=>lifetime.abort()}/>);
      void remote.connect(); delete window.mount;
    };`}, jsx:"automatic", bundle:true, write:false, define:{"process.env.NODE_ENV":'"production"'}});
  const css = await readFile(join(mobile,"src/style.css"));
  const server = createServer((req,res) => {
    res.setHeader("Cache-Control","no-store");
    if (req.url === "/ui.js") { res.setHeader("Content-Type","text/javascript"); res.end(bundle.outputFiles[0].contents); }
    else if (req.url === "/ui.css") { res.setHeader("Content-Type","text/css");res.end(css); }
    else { res.setHeader("Content-Type","text/html");res.end('<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/ui.css"><main id="root"></main><script src="/ui.js"></script>'); }
  });
  server.listen(0,"127.0.0.1"); await once(server,"listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const script = join(dir,"main.cjs"), profile = join(dir,"profile");
  await writeFile(script,`const {app,BrowserWindow}=require("electron"); const {X509Certificate}=require("node:crypto");
    app.on("certificate-error",(e,w,url,err,cert,done)=>{e.preventDefault();
      done(new URL(url).hostname==="127.0.0.1" && new X509Certificate(cert.data).fingerprint256 === process.env.TEST_LEAF);});
    app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:390,height:820,
      webPreferences:{partition:"mr4b-memory",backgroundThrottling:false}}); w.loadURL(process.env.TEST_ORIGIN);});`);
  const cert = new X509Certificate(await readFile(process.env.OMP_E2E_TLS_CERT));
  const child = spawn(process.env.OMP_E2E_ELECTRON, [script,"--user-data-dir="+profile,"--remote-debugging-port=0","--use-mock-keychain","--disable-gpu"],
    {stdio:"ignore",env:{...process.env,TEST_ORIGIN:origin,TEST_LEAF:cert.fingerprint256}});
  t.after(async () => { if (child.exitCode == null && child.signalCode == null) { const done=once(child,"exit"); child.kill(); await done; } });
  const port = await until(async () => {try { return (await readFile(join(profile,"DevToolsActivePort"),"utf8")).split("\n")[0]; } catch {return false;}}, "isolated Chromium debugger");
  const ui = await connectPage(port, origin);
  try {
    await ui.wait("typeof mount === 'function'", "renderer loaded");
    const {relayUrl, serverId, desktopPublicKey} = offer;
    await ui.evaluate("window.mount(" + JSON.stringify({relayUrl,serverId,desktopPublicKey,deviceToken}) + ")");
    await sessionJourney(f, ui, {input:simulatedIme,log:value=>t.diagnostic(value)});
  } finally { ui.close(); }
});

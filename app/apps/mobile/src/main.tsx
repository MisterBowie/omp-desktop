import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { mobileCopy } from "@pi-desktop/i18n/mobile";
import { isMobileDeviceLabel } from "@pi-desktop/shared/mobile-remote";
import { MobileController, type View } from "./controller";
import { Scanner } from "./scanner";
import { vault } from "./vault";
import "./style.css";

const copy = mobileCopy(navigator.language);
document.documentElement.lang = navigator.language;
function App() {
  const [view, render] = useState<View>({ page: "working" });
  const [controller] = useState(() => new MobileController(vault, copy, render));
  const [label, setLabel] = useState("OMP Remote");
  useEffect(() => {
    void controller.start();
    const visibility = () => controller.visibility(document.hidden);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", controller.lock);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", controller.lock);
      controller.lock();
    };
  }, [controller]);
  const title = { pair: copy.pair, scan: copy.scan, confirm: copy.fingerprint, locked: copy.locked,
    connected: copy.connected, working: copy.working }[view.page];
  return <article data-page={view.page}>
    <header>OMP Remote</header>
    <section><h1>{title}</h1>
      {view.notice && <p role="status">{view.notice}</p>}
      {view.page === "pair" && <button onClick={controller.scan}>{copy.scan}</button>}
      {view.page === "scan" && <><p>{copy.scanHint}</p><Scanner decoded={controller.decoded} failed={controller.cameraFailed}/></>}
      {view.page === "confirm" && <><p>{copy.compare}</p><code>{view.fingerprint?.match(/.{1,4}/g)?.join(" ")}</code>
        <dl><dt>{copy.relay}</dt><dd>{view.origin}</dd></dl>
        <label>{copy.device}<input value={label} onChange={e => setLabel(e.target.value)} autoComplete="off" /></label>
        <button disabled={!isMobileDeviceLabel(label)} onClick={() => void controller.pair(label)}>{copy.confirm}</button></>}
      {view.page === "locked" && <button onClick={() => void controller.unlock()}>{copy.unlock}</button>}
      {view.page === "connected" && <><dl><dt>{copy.sessions}</dt><dd>{view.count}</dd></dl><button onClick={controller.lock}>{copy.lock}</button></>}
      {(view.page === "confirm" || view.page === "scan") && <button className="secondary" onClick={controller.lock}>{copy.cancel}</button>}
    </section>
  </article>;
}
createRoot(document.getElementById("root")!).render(<App/>);
if (import.meta.env.MODE === "device-test") {
  void import("@pi-desktop/mobile-relay/conformance").then(({ runDeviceVectors }) => {
    Object.defineProperty(window, "ompVectorResult", { value: runDeviceVectors() });
  });
}

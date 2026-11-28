import { useEffect, useRef } from "react";
import jsQR from "jsqr";

export function Scanner({ decoded, failed }: { decoded: (link: string) => void; failed: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let active = true;
    let stream: MediaStream | undefined;
    let frame = 0;
    const video = ref.current!;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const stop = () => {
      active = false;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach(track => track.stop());
      video.srcObject = null;
      canvas.width = canvas.height = 0;
    };
    function scan() {
      if (!active) return;
      if (context && video.readyState >= 2 && video.videoWidth) {
        const scale = Math.min(1, 1024 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: "dontInvert" });
        if (code) {
          stop();
          // The full pairing link consists exclusively of ASCII bytes.
          decoded(code.binaryData.length <= 4096 && code.binaryData.every(b => b < 128)
            ? String.fromCharCode(...code.binaryData) : "");
          return;
        }
      }
      frame = requestAnimationFrame(scan);
    }
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (!active) { stop(); return; }
        video.srcObject = stream;
        await video.play();
        scan();
      } catch { if (active) { stop(); failed(); } }
    })();
    return stop;
  }, [decoded, failed]);
  return <video ref={ref} muted playsInline autoPlay />;
}

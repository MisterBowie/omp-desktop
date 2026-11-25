import type { BrowserWindow, IpcMain } from "electron";
import { err, ErrorCodes, IPC, ok } from "@pi-desktop/shared";
import type { createMobileRelayService } from "./service";

export function registerMobileRemoteSettings(
  ipc: Pick<IpcMain, "handle" | "removeHandler">,
  getWindow: () => BrowserWindow | null,
  service: ReturnType<typeof createMobileRelayService>,
  report: (channel: string, error: unknown) => void,
) {
  const methods = IPC.invoke;
  const handlers = new Map<string, (...args: unknown[]) => unknown>([
    [methods.mobileRemoteState, () => service.state()],
    [methods.mobileRemoteEnable, (url, consent) => {
      if (typeof url !== "string" || consent !== true) throw Error("consent required");
      return service.enable(url, consent);
    }],
    [methods.mobileRemoteOffer, () => service.offer()],
    [methods.mobileRemoteDisable, () => service.disable()],
    [methods.mobileRemoteCeiling, mode => service.setCeiling(mode)],
    [methods.mobileRemoteRevoke, (enrollment, id) => {
      if (typeof enrollment !== "string" || typeof id !== "string") throw Error("unknown device");
      return service.revoke(enrollment, id);
    }],
  ]);
  for (const [name, handle] of handlers) {
    ipc.handle(name, async (event, ...args) => {
      const contents = getWindow()?.webContents;
      if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame) {
        return err(ErrorCodes.FORBIDDEN, "desktop settings required");
      }
      try {
        return ok(await handle(...args));
      } catch (error) {
        report(name, error);
        return err(ErrorCodes.INTERNAL, "mobile remote operation failed");
      }
    });
  }
  return () => { for (const name of handlers.keys()) ipc.removeHandler(name); };
}

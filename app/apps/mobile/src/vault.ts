import { registerPlugin } from "@capacitor/core";
import type { MobilePin } from "@pi-desktop/racp/mobile-client";

export interface Enrollment extends MobilePin { deviceToken: string }
type Prompt = { title: string; cancel: string };
export interface Vault {
  status(): Promise<{ paired: boolean; available: boolean }>;
  prepareSeal(options: Prompt): Promise<void>;
  seal(options: Prompt & { record: string }): Promise<void>;
  unlock(options: Prompt): Promise<{ record: string }>;
  erase(): Promise<void>;
}
export const vault = registerPlugin<Vault>("DeviceVault");

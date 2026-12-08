import type { SystemClockPreferences } from "./system-clock";
import type { DesktopSystemClockBridge } from "@/desktop/host-extensions";

export function getSystemClockPreferences(): SystemClockPreferences {
  if (typeof window !== "undefined") {
    const clock: DesktopSystemClockBridge | undefined = window.paseoDesktop?.systemClock;
    return clock?.getPreferences?.() ?? {};
  }
  return {};
}

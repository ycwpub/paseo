import type { IpcMain } from "electron";

export interface SystemClockPreferences {
  locale: string;
  uses24hourClock: boolean;
}

export interface SystemClockSource {
  platform: string;
  getSystemLocale: () => string;
  getUserDefault: (key: string, type: "boolean") => boolean;
}

export function readSystemClockPreferences(source: SystemClockSource): SystemClockPreferences {
  const locale = source.getSystemLocale();
  const force24 =
    source.platform === "darwin" && source.getUserDefault("AppleICUForce24HourTime", "boolean");
  const force12 =
    source.platform === "darwin" && source.getUserDefault("AppleICUForce12HourTime", "boolean");
  let uses24hourClock = !new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions()
    .hour12;
  if (force24) uses24hourClock = true;
  else if (force12) uses24hourClock = false;
  return { locale, uses24hourClock };
}

export function registerSystemClockHandlers(ipcMain: IpcMain, source: SystemClockSource): void {
  ipcMain.on("paseo:system-clock:get-preferences", (event) => {
    event.returnValue = readSystemClockPreferences(source);
  });
}

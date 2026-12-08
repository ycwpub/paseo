import { getCalendars, getLocales } from "expo-localization";
import type { SystemClockPreferences } from "./system-clock";

export function getSystemClockPreferences(): SystemClockPreferences {
  return {
    locale: getLocales()[0]?.languageTag,
    uses24hourClock: getCalendars()[0]?.uses24hourClock ?? undefined,
  };
}

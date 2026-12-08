import { getSystemClockPreferences } from "./system-clock-preferences";

export interface SystemClockPreferences {
  locale?: string;
  uses24hourClock?: boolean;
}

type DateInput = Date | string | number;

const dateTimeOptions: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
};

/** Read the platform preference separately from the app's translation language. */
export function createSystemClockFormatter(readPreferences: () => SystemClockPreferences) {
  const formatters = new Map<string, Intl.DateTimeFormat>();

  function format(
    value: DateInput,
    options: Intl.DateTimeFormatOptions,
    displayLocale?: string,
  ): string {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);

    const preferences = readPreferences();
    const locale = displayLocale ?? preferences.locale;
    const systemOptions = { ...options };
    if (preferences.uses24hourClock !== undefined) {
      // h23 keeps midnight at 00:00, including in regions whose 24h default is h24.
      delete systemOptions.hour12;
      systemOptions.hourCycle = preferences.uses24hourClock ? "h23" : "h12";
      if (preferences.uses24hourClock && systemOptions.hour) systemOptions.hour = "2-digit";
    }
    const key = JSON.stringify([locale, systemOptions]);
    let formatter = formatters.get(key);
    if (!formatter) {
      // Bound the cache while allowing settings changes to replace old formatters.
      if (formatters.size >= 32) formatters.clear();
      formatter = new Intl.DateTimeFormat(locale, systemOptions);
      formatters.set(key, formatter);
    }
    return formatter.format(date);
  }

  return {
    formatTime(value: DateInput, options: Intl.DateTimeFormatOptions = {}) {
      return format(value, { hour: "numeric", minute: "2-digit", ...options });
    },
    formatDateTime(
      value: DateInput,
      options: Intl.DateTimeFormatOptions = {},
      displayLocale?: string,
    ) {
      return format(
        value,
        Object.keys(options).length === 0 ? dateTimeOptions : options,
        displayLocale,
      );
    },
  };
}

const systemClock = createSystemClockFormatter(getSystemClockPreferences);
export const formatSystemTime = systemClock.formatTime;
export const formatSystemDateTime = systemClock.formatDateTime;

import { i18n } from "@/i18n/i18next";

// Follow the app's active language (i18n) so a Chinese app renders 24h time
// rather than the runtime default locale's 12h "6:25 PM".
let cachedTimeFormatter: Intl.DateTimeFormat | null = null;

function getTimeFormatter(): Intl.DateTimeFormat {
  if (cachedTimeFormatter) return cachedTimeFormatter;
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const resolved = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
  }).resolvedOptions();
  cachedTimeFormatter = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    hourCycle: resolved.hourCycle,
  });
  return cachedTimeFormatter;
}

/**
 * Format a chat-message timestamp for hover-revealed UI.
 * Always include the local month and day; include the year across year boundaries.
 * The time keeps the user's existing locale and 12h/24h preference.
 */
export function formatMessageTimestamp(date: Date, now: Date = new Date()): string {
  const time = getTimeFormatter().format(date);

  const dateLabel = date.toLocaleDateString("zh-CN", {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
  return `${dateLabel} ${time}`;
}

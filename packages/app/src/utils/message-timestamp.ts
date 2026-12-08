import { formatSystemTime } from "./system-clock";

/**
 * Format a chat-message timestamp for hover-revealed UI.
 * Always include the local month and day; include the year across year boundaries.
 * The time keeps the user's existing locale and 12h/24h preference.
 */
export function formatMessageTimestamp(date: Date, now: Date = new Date()): string {
  const time = formatSystemTime(date);

  const dateLabel = date.toLocaleDateString("zh-CN", {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
  return `${dateLabel} ${time}`;
}

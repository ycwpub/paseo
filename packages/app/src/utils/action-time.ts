import { formatSystemTime } from "./system-clock";

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function formatActionTimestamp(date: Date, now: Date = new Date()): string {
  const time = formatSystemTime(date, { second: "2-digit" });
  if (isSameLocalDay(date, now)) {
    return time;
  }
  const dateLabel = date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
  return `${dateLabel} ${time}`;
}

export function formatActionTimeRange(input: {
  startedAt: Date;
  completedAt?: Date;
  now?: Date;
}): string {
  const now = input.now ?? new Date();
  const start = formatActionTimestamp(input.startedAt, now);
  const end = input.completedAt ? formatActionTimestamp(input.completedAt, now) : "…";
  return `${start} → ${end}`;
}

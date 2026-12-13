import { MediaDateSchema } from "@getpaseo/protocol/personal-media";
import { MediaError } from "./store.js";

function formatter(timezone: string) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    throw new MediaError("BAD_TIMEZONE");
  }
}
function parts(format: Intl.DateTimeFormat, ms: number) {
  const p = Object.fromEntries(format.formatToParts(ms).map((v) => [v.type, v.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
  };
}
export function dateInZone(time: string, timezone: string): string {
  return parts(formatter(timezone), Date.parse(time)).date;
}
export function addDays(date: string, count: number): string {
  MediaDateSchema.parse(date);
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date)
    throw new MediaError("BAD_DATE");
  return new Date(ms + count * 86400000).toISOString().slice(0, 10);
}
export function localInstant(date: string, time: string, timezone: string): string {
  addDays(date, 0);
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new MediaError("BAD_LOCAL_TIME");
  const format = formatter(timezone);
  const wall = Date.parse(`${date}T${time}:00Z`);
  const offsets = new Set<number>();
  for (let h = -36; h <= 36; h += 6) {
    const sample = wall + h * 3600000;
    const p = parts(format, sample);
    offsets.add(Date.parse(`${p.date}T${p.time}:00Z`) - sample);
  }
  const candidates = [...offsets]
    .map((offset) => wall - offset)
    .filter((ms) => {
      const p = parts(format, ms);
      return p.date === date && p.time === time;
    });
  if (!candidates.length) throw new MediaError("NONEXISTENT_LOCAL_TIME");
  if (candidates.length > 1) throw new MediaError("AMBIGUOUS_LOCAL_TIME");
  return new Date(candidates[0]!).toISOString();
}
export function dayWindow(date: string, timezone: string) {
  return {
    from: localInstant(date, "00:00", timezone),
    to: localInstant(addDays(date, 1), "00:00", timezone),
  };
}

import {
  ScheduleResultNotificationSchema,
  validateScheduleNotification,
  type ScheduleResultNotification,
} from "@getpaseo/protocol/schedule/result-notifications";

export function parseResultNotificationOption(
  value?: string,
): ScheduleResultNotification | null | undefined {
  if (value === undefined) return undefined;
  if (value === "none") return null;
  let input: unknown;
  try {
    input = JSON.parse(value);
  } catch {
    throw new Error("--result-notification 需要有效 JSON 或 none");
  }
  const config = ScheduleResultNotificationSchema.parse(input);
  validateScheduleNotification(config);
  return config;
}

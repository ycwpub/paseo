import { z } from "zod";
import {
  ScheduleResultNotificationSchema,
  ScheduleNotificationEvaluationSchema,
} from "./result-notifications.js";

export const ScheduleNotificationPreviewRequestSchema = z.object({
  type: z.literal("schedule.notification.preview.request"),
  requestId: z.string(),
  config: ScheduleResultNotificationSchema,
  context: z.object({
    taskName: z.string(),
    result: z.string().max(200000),
    status: z.enum(["succeeded", "failed"]),
    error: z.string(),
  }),
});
export const ScheduleNotificationPreviewResponseSchema = z.object({
  type: z.literal("schedule.notification.preview.response"),
  payload: z.object({
    requestId: z.string(),
    evaluation: ScheduleNotificationEvaluationSchema.nullable(),
    error: z.string().nullable(),
  }),
});
export type ScheduleNotificationPreviewInput = Omit<
  z.infer<typeof ScheduleNotificationPreviewRequestSchema>,
  "type" | "requestId"
>;

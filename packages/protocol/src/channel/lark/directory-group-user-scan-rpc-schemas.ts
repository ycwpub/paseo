import { z } from "zod";
import { LarkDirectoryUserSchema } from "./directory-types.js";
import { LarkChannelStatusSchema } from "./types.js";

export const LarkDirectoryRecentGroupUserSchema = z.object({
  appId: z.string(),
  openId: z.string(),
  displayName: z.string().nullable(),
  latestMessageContent: z.string(),
  latestMessageAt: z.string(),
  messageCount: z.number().int().positive(),
  inDirectory: z.boolean(),
});
export type LarkDirectoryRecentGroupUser = z.infer<typeof LarkDirectoryRecentGroupUserSchema>;

export interface LarkDirectoryGroupUserScanRange {
  lookbackMinutes: number;
  startTime?: number;
  endTime?: number;
}

export const LarkDirectoryScanGroupUsersRequestSchema = z
  .object({
    type: z.literal("channel.lark.directory.scan_group_users.request"),
    requestId: z.string(),
    appId: z.string().trim().min(1),
    chatId: z.string().trim().min(1),
    lookbackMinutes: z.number().int().min(1).max(10_080),
    startTime: z.number().int().nonnegative().optional(),
    endTime: z.number().int().nonnegative().optional(),
  })
  .superRefine((range, context) => {
    const hasStartTime = range.startTime != null;
    const hasEndTime = range.endTime != null;
    if (hasStartTime !== hasEndTime) {
      context.addIssue({
        code: "custom",
        message: "startTime and endTime must be provided together",
      });
      return;
    }
    if (!hasStartTime || !hasEndTime) return;
    if (range.endTime! <= range.startTime!) {
      context.addIssue({
        code: "custom",
        message: "endTime must be later than startTime",
        path: ["endTime"],
      });
    }
    if (range.endTime! - range.startTime! > 10_080 * 60) {
      context.addIssue({
        code: "custom",
        message: "scan range cannot exceed 7 days",
        path: ["endTime"],
      });
    }
  });

export const LarkDirectoryScanGroupUsersResponseSchema = z.object({
  type: z.literal("channel.lark.directory.scan_group_users.response"),
  payload: z.object({
    requestId: z.string(),
    users: z.array(LarkDirectoryUserSchema),
    candidates: z.array(LarkDirectoryRecentGroupUserSchema).optional(),
    scannedMessageCount: z.number().int().nonnegative(),
    status: LarkChannelStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

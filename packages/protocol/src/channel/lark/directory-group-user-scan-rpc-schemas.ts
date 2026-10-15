import { z } from "zod";
import { LarkDirectoryUserSchema } from "./directory-types.js";
import { LarkChannelStatusSchema } from "./types.js";

export const LarkDirectoryScanGroupUsersRequestSchema = z.object({
  type: z.literal("channel.lark.directory.scan_group_users.request"),
  requestId: z.string(),
  appId: z.string().trim().min(1),
  chatId: z.string().trim().min(1),
  lookbackMinutes: z.number().int().min(1).max(10_080),
});

export const LarkDirectoryScanGroupUsersResponseSchema = z.object({
  type: z.literal("channel.lark.directory.scan_group_users.response"),
  payload: z.object({
    requestId: z.string(),
    users: z.array(LarkDirectoryUserSchema),
    scannedMessageCount: z.number().int().nonnegative(),
    status: LarkChannelStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

import { z } from "zod";
import { LarkInvocationContextSchema } from "./lark-invocation-context.js";
export const LarkTaskReviewContextSchema = z.object({
  fingerprint: z.string(),
  appId: z.string(),
  openId: z.string(),
  sourceChatId: z.string(),
  sourceMessageId: z.string(),
  targetChatId: z.string(),
  replyMessageId: z.string(),
  direct: z.boolean(),
  createThread: z.boolean(),
  privateSource: z.boolean(),
  mentionOpenId: z.string().nullable(),
  invocation: LarkInvocationContextSchema.optional(),
  turnId: z.string().optional(),
  rootMessageId: z.string().optional(),
  userId: z.string().optional(),
  title: z.string().nullable().optional(),
});
export type LarkTaskReviewContext = z.infer<typeof LarkTaskReviewContextSchema>;

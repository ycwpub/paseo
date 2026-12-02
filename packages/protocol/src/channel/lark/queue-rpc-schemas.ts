import { z } from "zod";
import { LarkChannelStatusSchema } from "./types.js";

export const LarkRelayQueueMessageTargetSchema = z.object({
  botId: z.string().min(1),
  messageId: z.string().min(1),
});
export type LarkRelayQueueMessageTarget = z.infer<typeof LarkRelayQueueMessageTargetSchema>;

export const LarkRelayQueueActionSchema = z.discriminatedUnion("type", [
  LarkRelayQueueMessageTargetSchema.extend({ type: z.literal("edit") }),
  LarkRelayQueueMessageTargetSchema.extend({
    type: z.literal("save"),
    token: z.string().min(1),
    text: z.string(),
  }),
  LarkRelayQueueMessageTargetSchema.extend({
    type: z.literal("cancel"),
    token: z.string().min(1),
  }),
  LarkRelayQueueMessageTargetSchema.extend({
    type: z.literal("renew"),
    token: z.string().min(1),
  }),
  LarkRelayQueueMessageTargetSchema.extend({ type: z.literal("remove") }),
  z.object({
    type: z.literal("reorder"),
    order: z.array(LarkRelayQueueMessageTargetSchema),
  }),
  LarkRelayQueueMessageTargetSchema.extend({ type: z.literal("steer") }),
]);
export type LarkRelayQueueAction = z.infer<typeof LarkRelayQueueActionSchema>;

export const LarkRelayQueueMutateRequestSchema = z.object({
  type: z.literal("channel.lark.queue.mutate.request"),
  requestId: z.string(),
  agentId: z.string().min(1),
  action: LarkRelayQueueActionSchema,
});
export type LarkRelayQueueMutateRequest = z.infer<typeof LarkRelayQueueMutateRequestSchema>;

export const LarkRelayQueueMutateResponseSchema = z.object({
  type: z.literal("channel.lark.queue.mutate.response"),
  payload: z.object({
    requestId: z.string(),
    status: LarkChannelStatusSchema.nullable().optional(),
    error: z.string().nullable().optional(),
    editToken: z.string().optional(),
    expiresAt: z.string().optional(),
  }),
});
export type LarkRelayQueueMutateResponse = z.infer<typeof LarkRelayQueueMutateResponseSchema>;

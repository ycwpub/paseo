import { z } from "zod";

const LarkHandoffSourceSchema = z.object({
  botId: z.string(),
  appId: z.string(),
  chatId: z.string(),
  messageId: z.string(),
});

const LarkHandoffSnapshotSchema = z.object({
  agentId: z.string(),
  sessionId: z.string(),
  invocationId: z.string(),
  turnId: z.string(),
  source: LarkHandoffSourceSchema,
  answerText: z.string(),
});

const LarkHandoffTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("oncall"), url: z.string() }),
  z.object({ kind: z.literal("group"), chatId: z.string() }),
]);

/** 转人工账本记录；与 daemon 侧 LarkHandoffRecord 保持字段一致。 */
export const LarkHandoffRecordSchema = z.object({
  handoffId: z.string(),
  snapshot: LarkHandoffSnapshotSchema,
  target: LarkHandoffTargetSchema,
  operatorId: z.string().nullable(),
  status: z.enum([
    "prepared",
    "confirmed",
    "creating",
    "created",
    "transferred",
    "failed",
    "cancelled",
  ]),
  partial: z.enum(["restricted_merge", "waiting_for_bot"]).nullable(),
  externalId: z.string().nullable(),
  updatedAt: z.number().finite().nonnegative(),
});
export type LarkHandoffRecord = z.infer<typeof LarkHandoffRecordSchema>;

export const LarkHandoffListRequestSchema = z.object({
  type: z.literal("channel.lark.handoff.list.request"),
  requestId: z.string(),
});

export const LarkHandoffListResponseSchema = z.object({
  type: z.literal("channel.lark.handoff.list.response"),
  payload: z.object({
    requestId: z.string(),
    handoffs: z.array(LarkHandoffRecordSchema),
    error: z.string().nullable(),
  }),
});

export const LarkHandoffGetRequestSchema = z.object({
  type: z.literal("channel.lark.handoff.get.request"),
  requestId: z.string(),
  handoffId: z.string().min(1),
});

export const LarkHandoffGetResponseSchema = z.object({
  type: z.literal("channel.lark.handoff.get.response"),
  payload: z.object({
    requestId: z.string(),
    handoff: LarkHandoffRecordSchema.nullable(),
    error: z.string().nullable(),
  }),
});

import { z } from "zod";

const LarkAnswerRatingSchema = z.enum(["positive", "progress", "negative"]);
const LarkAnswerSourceSchema = z.object({
  botId: z.string(),
  appId: z.string(),
  chatId: z.string(),
  messageId: z.string(),
});
const LarkAnswerDeliverySchema = z.object({
  messageId: z.string(),
  cardId: z.string().nullable(),
  threadId: z.string().nullable(),
});

/** 最终回答评价账本记录；与 daemon 侧 LarkAnswerEvaluationRecord 保持字段一致。 */
export const LarkAnswerEvaluationRecordSchema = z.object({
  agentId: z.string(),
  sessionId: z.string(),
  invocationId: z.string(),
  turnId: z.string(),
  source: LarkAnswerSourceSchema,
  delivery: LarkAnswerDeliverySchema,
  carrierId: z.string(),
  policySnapshot: z.record(z.string(), z.unknown()),
  rating: LarkAnswerRatingSchema.nullable(),
  reason: z.string().nullable(),
  comment: z.string().nullable(),
  operatorId: z.string().nullable(),
  revision: z.number().int().nonnegative(),
  updatedAt: z.number().finite().nonnegative(),
});
export type LarkAnswerEvaluationRecord = z.infer<typeof LarkAnswerEvaluationRecordSchema>;

export const LarkAnswerEvaluationListRequestSchema = z.object({
  type: z.literal("channel.lark.evaluation.list.request"),
  requestId: z.string(),
});

export const LarkAnswerEvaluationListResponseSchema = z.object({
  type: z.literal("channel.lark.evaluation.list.response"),
  payload: z.object({
    requestId: z.string(),
    evaluations: z.array(LarkAnswerEvaluationRecordSchema),
    error: z.string().nullable(),
  }),
});

export const LarkAnswerEvaluationGetRequestSchema = z.object({
  type: z.literal("channel.lark.evaluation.get.request"),
  requestId: z.string(),
  carrierId: z.string().min(1),
});

export const LarkAnswerEvaluationGetResponseSchema = z.object({
  type: z.literal("channel.lark.evaluation.get.response"),
  payload: z.object({
    requestId: z.string(),
    evaluation: LarkAnswerEvaluationRecordSchema.nullable(),
    error: z.string().nullable(),
  }),
});

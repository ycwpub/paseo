import { z } from "zod";

export const LarkVoiceSummaryStatusSchema = z.enum([
  "registered",
  "summarizing",
  "synthesizing",
  "encoding",
  "unknown",
  "delivered",
  "cancelled",
  "failed",
  "unavailable",
]);
export type LarkVoiceSummaryStatus = z.infer<typeof LarkVoiceSummaryStatusSchema>;

export const LarkVoiceSummarySourceSchema = z
  .object({
    agentId: z.string().min(1),
    invocationId: z.string().min(1),
    turnId: z.string().min(1),
    carrierId: z.string().min(1),
    botId: z.string().min(1),
    appId: z.string().min(1),
    chatId: z.string().min(1),
    sourceMessageId: z.string().min(1),
    answerMessageId: z.string().min(1),
  })
  .strict();
export type LarkVoiceSummarySource = z.infer<typeof LarkVoiceSummarySourceSchema>;

export const LarkVoiceSummaryRecordSchema = z
  .object({
    actionId: z.string().min(1),
    source: LarkVoiceSummarySourceSchema,
    status: LarkVoiceSummaryStatusSchema,
    errorCategory: z.enum(["processing_failed", "capability_unavailable"]).nullable(),
    updatedAt: z.number().finite().nonnegative(),
    replyMessageId: z.string().min(1).nullable(),
  })
  .strict()
  .refine((job) => job.status !== "delivered" || job.replyMessageId !== null);
export type LarkVoiceSummaryRecord = z.infer<typeof LarkVoiceSummaryRecordSchema>;

export const LarkVoiceSummaryListRequestSchema = z
  .object({
    type: z.literal("channel.lark.voice_summary.list.request"),
    requestId: z.string().min(1),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export const LarkVoiceSummaryListResponseSchema = z
  .object({
    type: z.literal("channel.lark.voice_summary.list.response"),
    payload: z
      .object({
        requestId: z.string(),
        jobs: z.array(LarkVoiceSummaryRecordSchema).max(100),
        error: z.string().nullable(),
      })
      .strict(),
  })
  .strict();
export const LarkVoiceSummaryGetRequestSchema = z
  .object({
    type: z.literal("channel.lark.voice_summary.get.request"),
    requestId: z.string().min(1),
    actionId: z.string().min(1),
  })
  .strict();
export const LarkVoiceSummaryGetResponseSchema = z
  .object({
    type: z.literal("channel.lark.voice_summary.get.response"),
    payload: z
      .object({
        requestId: z.string(),
        job: LarkVoiceSummaryRecordSchema.nullable(),
        error: z.string().nullable(),
      })
      .strict(),
  })
  .strict();
export const LarkVoiceSummaryCancelRequestSchema = z
  .object({
    type: z.literal("channel.lark.voice_summary.cancel.request"),
    requestId: z.string().min(1),
    actionId: z.string().min(1),
  })
  .strict();
export const LarkVoiceSummaryCancelResponseSchema = z
  .object({
    type: z.literal("channel.lark.voice_summary.cancel.response"),
    payload: z
      .object({
        requestId: z.string(),
        job: LarkVoiceSummaryRecordSchema.nullable(),
        error: z.string().nullable(),
      })
      .strict(),
  })
  .strict();
export const LarkVoiceSummaryChangedSchema = z
  .object({
    type: z.literal("channel.lark.voice_summary.changed"),
    payload: z.object({ job: LarkVoiceSummaryRecordSchema }).strict(),
  })
  .strict();

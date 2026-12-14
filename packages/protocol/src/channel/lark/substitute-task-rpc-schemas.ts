import { z } from "zod";
import { LarkSubstituteTaskSchema } from "./substitute-task-types.js";

const LarkSubstituteTaskListPayloadSchema = z.object({
  requestId: z.string(),
  tasks: z.array(LarkSubstituteTaskSchema),
  error: z.string().nullable(),
});
export const LarkSubstituteTaskReviewRequestSchema = z.object({
  type: z.literal("channel.lark.substitute_task.review.request"),
  requestId: z.string(),
  modeId: z.string().min(1),
  taskId: z.string().min(1),
  decision: z.enum(["save", "send", "discard"]),
  body: z.string().max(64000).optional(),
});
export const LarkSubstituteTaskReviewResponseSchema = z.object({
  type: z.literal("channel.lark.substitute_task.review.response"),
  payload: LarkSubstituteTaskListPayloadSchema,
});

export const LarkSubstituteTaskListRequestSchema = z.object({
  type: z.literal("channel.lark.substitute_task.list.request"),
  requestId: z.string(),
  modeId: z.string().trim().min(1).optional(),
});

export const LarkSubstituteTaskListResponseSchema = z.object({
  type: z.literal("channel.lark.substitute_task.list.response"),
  payload: LarkSubstituteTaskListPayloadSchema,
});

export const LarkSubstituteTaskScanRangeSchema = z
  .object({
    lookbackMinutes: z.number().int().min(1).max(10_080),
    excludeRecentMinutes: z.number().int().min(0).max(10_079),
    targets: z
      .array(
        z.object({
          chatId: z.string().trim().min(1).max(80).regex(/^\d+$/u),
          kind: z.enum(["group", "private"]),
        }),
      )
      .min(1)
      .max(100)
      .refine(
        (targets) => new Set(targets.map((target) => target.chatId)).size === targets.length,
        { message: "Duplicate scan chat IDs" },
      )
      .optional(),
  })
  .refine((value) => value.excludeRecentMinutes < value.lookbackMinutes, {
    message: "excludeRecentMinutes must be less than lookbackMinutes",
    path: ["excludeRecentMinutes"],
  });

export type LarkSubstituteTaskScanRange = z.infer<typeof LarkSubstituteTaskScanRangeSchema>;

export const LarkSubstituteScanJobSchema = z.object({
  id: z.string(),
  status: z.enum(["running", "completed", "failed", "cancelled"]),
  stage: z.enum(["directory", "messages", "scanning"]),
  processed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  pages: z.number().int().nonnegative().optional(),
  startedAt: z.string(),
  elapsedMs: z.number().nonnegative(),
});
export type LarkSubstituteScanJob = z.infer<typeof LarkSubstituteScanJobSchema>;

export const LarkSubstituteTaskScanRequestSchema = z.object({
  type: z.literal("channel.lark.substitute_task.scan.request"),
  requestId: z.string(),
  modeId: z.string().trim().min(1).optional(),
  scanRange: LarkSubstituteTaskScanRangeSchema.optional(),
  background: z.boolean().optional(),
  jobId: z.string().min(1).optional(),
  cancel: z.boolean().optional(),
});

export const LarkSubstituteTaskScanResponseSchema = z.object({
  type: z.literal("channel.lark.substitute_task.scan.response"),
  payload: LarkSubstituteTaskListPayloadSchema.extend({
    enabledModeCount: z.number().int().nonnegative(),
    groupScanCount: z.number().int().nonnegative(),
    privateScanCount: z.number().int().nonnegative(),
    job: LarkSubstituteScanJobSchema.optional(),
  }),
});

export const LarkSubstituteTaskPauseRequestSchema = z.object({
  type: z.literal("channel.lark.substitute_task.pause.request"),
  requestId: z.string(),
  modeId: z.string().trim().min(1).optional(),
  taskIds: z.array(z.string().min(1)).min(1).max(500),
});

export const LarkSubstituteTaskPauseResponseSchema = z.object({
  type: z.literal("channel.lark.substitute_task.pause.response"),
  payload: LarkSubstituteTaskListPayloadSchema.extend({
    pausedTaskIds: z.array(z.string()),
  }),
});

export const LarkSubstituteTaskRetryRequestSchema = z.object({
  type: z.literal("channel.lark.substitute_task.retry.request"),
  requestId: z.string(),
  modeId: z.string().trim().min(1).optional(),
  taskIds: z.array(z.string().min(1)).min(1).max(500),
});

export const LarkSubstituteTaskRetryResponseSchema = z.object({
  type: z.literal("channel.lark.substitute_task.retry.response"),
  payload: LarkSubstituteTaskListPayloadSchema.extend({
    retriedTaskIds: z.array(z.string()),
  }),
});

export const LarkSubstituteTaskDeleteRequestSchema = z.object({
  type: z.literal("channel.lark.substitute_task.delete.request"),
  requestId: z.string(),
  modeId: z.string().trim().min(1).optional(),
  taskIds: z.array(z.string().min(1)).min(1).max(500),
});

export const LarkSubstituteTaskDeleteResponseSchema = z.object({
  type: z.literal("channel.lark.substitute_task.delete.response"),
  payload: LarkSubstituteTaskListPayloadSchema.extend({
    deletedTaskIds: z.array(z.string()),
  }),
});

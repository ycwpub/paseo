import { z } from "zod";

const id = z.string().min(1).max(256);
const prompt = z.union([z.string().max(4_000_000), z.array(z.unknown())]);

export const QueuedInputResourcesSchema = z
  .object({
    selectedMcpServerIds: z.array(id).max(256),
    selectedSkillIds: z.array(id).max(256),
  })
  .strict();
export type QueuedInputResources = z.infer<typeof QueuedInputResourcesSchema>;

export const QueuedInputStatusSchema = z.enum([
  "queued",
  "delivering",
  "delivered",
  "unknown",
  "deleted",
  "expired",
]);
export type QueuedInputStatus = z.infer<typeof QueuedInputStatusSchema>;

export const QueuedInputProjectionSchema = z
  .object({
    inputId: id,
    agentId: id,
    revision: z.number().int().positive(),
    status: QueuedInputStatusSchema,
    prompt,
    resources: QueuedInputResourcesSchema,
    nativeTurnId: id.optional(),
  })
  .strict();
export type QueuedInputProjection = z.infer<typeof QueuedInputProjectionSchema>;

const request = { requestId: id, agentId: id };
const withInput = { ...request, inputId: id };

export const QueuedInputEnqueueRequestSchema = z
  .object({
    type: z.literal("agent.queuedInput.enqueue.request"),
    ...withInput,
    prompt,
    resources: QueuedInputResourcesSchema,
  })
  .strict();

export const QueuedInputListRequestSchema = z
  .object({ type: z.literal("agent.queuedInput.list.request"), ...request })
  .strict();

export const QueuedInputGetRequestSchema = z
  .object({ type: z.literal("agent.queuedInput.get.request"), ...withInput })
  .strict();

export const QueuedInputReconcileRequestSchema = z
  .object({ type: z.literal("agent.queuedInput.reconcile.request"), ...withInput })
  .strict();

export const QueuedInputEditRequestSchema = z
  .object({
    type: z.literal("agent.queuedInput.edit.request"),
    ...withInput,
    revision: z.number().int().positive(),
    changes: z
      .object({
        prompt: prompt.optional(),
        resources: QueuedInputResourcesSchema.optional(),
      })
      .strict(),
  })
  .strict();

export const QueuedInputReorderRequestSchema = z
  .object({
    type: z.literal("agent.queuedInput.reorder.request"),
    ...request,
    entries: z
      .array(z.object({ inputId: id, revision: z.number().int().positive() }).strict())
      .min(1)
      .max(1024),
  })
  .strict();

export const QueuedInputDeleteRequestSchema = z
  .object({
    type: z.literal("agent.queuedInput.delete.request"),
    ...withInput,
    revision: z.number().int().positive(),
    reason: z.string().max(256).optional(),
  })
  .strict();

export const QueuedInputSteerRequestSchema = z
  .object({
    type: z.literal("agent.queuedInput.steer.request"),
    ...request,
    expectedTurnId: id,
    prompt,
    resources: QueuedInputResourcesSchema.optional(),
  })
  .strict();

const receiptPayload = z
  .object({
    requestId: id,
    agentId: id,
    record: QueuedInputProjectionSchema.nullable(),
    error: z.string().max(2000).optional(),
  })
  .strict();

export const QueuedInputEnqueueResponseSchema = z
  .object({
    type: z.literal("agent.queuedInput.enqueue.response"),
    payload: receiptPayload,
  })
  .strict();

export const QueuedInputListResponseSchema = z
  .object({
    type: z.literal("agent.queuedInput.list.response"),
    payload: z
      .object({
        requestId: id,
        agentId: id,
        records: z.array(QueuedInputProjectionSchema).max(65536),
        error: z.string().max(2000).optional(),
      })
      .strict(),
  })
  .strict();

export const QueuedInputGetResponseSchema = z
  .object({
    type: z.literal("agent.queuedInput.get.response"),
    payload: receiptPayload,
  })
  .strict();

export const QueuedInputReconcileResponseSchema = z
  .object({
    type: z.literal("agent.queuedInput.reconcile.response"),
    payload: receiptPayload,
  })
  .strict();

export const QueuedInputEditResponseSchema = z
  .object({
    type: z.literal("agent.queuedInput.edit.response"),
    payload: receiptPayload,
  })
  .strict();

export const QueuedInputReorderResponseSchema = z
  .object({
    type: z.literal("agent.queuedInput.reorder.response"),
    payload: z
      .object({
        requestId: id,
        agentId: id,
        error: z.string().max(2000).optional(),
      })
      .strict(),
  })
  .strict();

export const QueuedInputDeleteResponseSchema = z
  .object({
    type: z.literal("agent.queuedInput.delete.response"),
    payload: receiptPayload,
  })
  .strict();

export const QueuedInputSteerResponseSchema = z
  .object({
    type: z.literal("agent.queuedInput.steer.response"),
    payload: z
      .object({
        requestId: id,
        agentId: id,
        expectedTurnId: id,
        status: z.enum(["accepted", "unavailable", "unknown"]),
        error: z.string().max(2000).optional(),
      })
      .strict(),
  })
  .strict();

export const QueuedInputInboundSchemas = [
  QueuedInputEnqueueRequestSchema,
  QueuedInputListRequestSchema,
  QueuedInputGetRequestSchema,
  QueuedInputReconcileRequestSchema,
  QueuedInputEditRequestSchema,
  QueuedInputReorderRequestSchema,
  QueuedInputDeleteRequestSchema,
  QueuedInputSteerRequestSchema,
] as const;

export const QueuedInputOutboundSchemas = [
  QueuedInputEnqueueResponseSchema,
  QueuedInputListResponseSchema,
  QueuedInputGetResponseSchema,
  QueuedInputReconcileResponseSchema,
  QueuedInputEditResponseSchema,
  QueuedInputReorderResponseSchema,
  QueuedInputDeleteResponseSchema,
  QueuedInputSteerResponseSchema,
] as const;

export const QueuedInputInboundSchema = z.discriminatedUnion("type", QueuedInputInboundSchemas);
export const QueuedInputOutboundSchema = z.discriminatedUnion("type", QueuedInputOutboundSchemas);
export type QueuedInputRequestMessage = z.infer<typeof QueuedInputInboundSchema>;
export type QueuedInputResponseMessage = z.infer<typeof QueuedInputOutboundSchema>;

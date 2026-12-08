import { z } from "zod";

const id = z.string().min(1).max(160);
const modelId = z.string().min(1).max(256);
export const RecoveryPolicySchema = z
  .object({
    modelId: modelId.nullable(),
    source: z.enum(["config", "provider", "recovery-fixed"]),
    revision: z.number().int().nonnegative(),
  })
  .strict();
export type RecoveryPolicy = z.infer<typeof RecoveryPolicySchema>;
export const RecoveryActionSchema = z
  .object({
    actionId: id,
    agentId: id,
    runtimeGeneration: id,
    turnId: id,
    pendingToken: id,
    requestVersion: id,
    kind: z.enum(["wait", "once", "fixed"]),
    modelId: modelId.nullable(),
    policy: RecoveryPolicySchema,
    expiresAt: z.number().int().nonnegative(),
    status: z.enum(["offered", "intent", "accepted", "waiting", "expired", "unknown", "error"]),
    nativeTurnId: id.optional(),
    error: z.string().max(2000).optional(),
  })
  .strict()
  .refine((action) => action.status !== "accepted" || !!action.nativeTurnId, {
    message: "Native acceptance requires an observed turn ID",
  })
  .refine(
    (action) => (action.kind === "wait" ? action.modelId === null : action.modelId !== null),
    {
      message: "Model choice does not match recovery action kind",
    },
  );
export type RecoveryAction = z.infer<typeof RecoveryActionSchema>;
export const RecoveryModelSchema = z
  .object({
    provider: id,
    id: modelId,
    label: z.string().min(1).max(512),
  })
  .strict();
export type RecoveryModel = z.infer<typeof RecoveryModelSchema>;
export const RecoveryRestorationSchema = z
  .object({
    status: z.enum(["pending", "restored", "failed", "lost"]),
    error: z.string().max(2000).optional(),
  })
  .strict();
export type RecoveryRestoration = z.infer<typeof RecoveryRestorationSchema>;

const request = { requestId: id, agentId: id };
const actionRequest = { ...request, actionId: id };
export const RecoveryListRequestSchema = z
  .object({
    type: z.literal("agent.recovery.list.request"),
    ...request,
  })
  .strict();
export const RecoveryGetRequestSchema = z
  .object({
    type: z.literal("agent.recovery.get.request"),
    ...actionRequest,
  })
  .strict();
export const RecoveryConfirmRequestSchema = z
  .object({
    type: z.literal("agent.recovery.confirm.request"),
    ...actionRequest,
  })
  .strict();
export const RecoveryReconcileRequestSchema = z
  .object({
    type: z.literal("agent.recovery.reconcile.request"),
    ...actionRequest,
  })
  .strict();
export const RecoveryWaitCancelRequestSchema = z
  .object({
    type: z.literal("agent.recovery.wait.cancel.request"),
    ...actionRequest,
    waitRequestId: id,
  })
  .strict();
export const RecoveryWaitRequestSchema = z
  .object({
    type: z.literal("agent.recovery.wait.request"),
    ...actionRequest,
    timeoutMs: z.number().int().min(0).max(30_000).default(0),
  })
  .strict();
export const RecoveryModelsRequestSchema = z
  .object({
    type: z.literal("agent.recovery.models.request"),
    ...request,
  })
  .strict();
const response = { ...request, error: z.string().max(2000).optional() };
const result = {
  ...response,
  action: RecoveryActionSchema.nullable(),
  // COMPAT(confirmedRecovery): added in v0.7, remove after 2027-06-03 once host floor >= v0.7.
  operationId: id.nullable().optional(),
  restoration: RecoveryRestorationSchema.nullable().optional(),
};
export const RecoveryListResponseSchema = z
  .object({
    type: z.literal("agent.recovery.list.response"),
    payload: z.object({ ...response, actions: z.array(RecoveryActionSchema).max(33) }).strict(),
  })
  .strict();
export const RecoveryGetResponseSchema = z
  .object({
    type: z.literal("agent.recovery.get.response"),
    payload: z.object(result).strict(),
  })
  .strict();
export const RecoveryConfirmResponseSchema = z
  .object({
    type: z.literal("agent.recovery.confirm.response"),
    payload: z.object(result).strict(),
  })
  .strict();
export const RecoveryWaitResponseSchema = z
  .object({
    type: z.literal("agent.recovery.wait.response"),
    payload: z
      .object({
        ...result,
        waitOutcome: z.enum(["observed", "timed_out", "cancelled", "deleted"]).optional(),
      })
      .strict(),
  })
  .strict();
export const RecoveryReconcileResponseSchema = z
  .object({
    type: z.literal("agent.recovery.reconcile.response"),
    payload: z.object(result).strict(),
  })
  .strict();
export const RecoveryWaitCancelResponseSchema = z
  .object({
    type: z.literal("agent.recovery.wait.cancel.response"),
    payload: z.object({ ...response, waitRequestId: id, cancelled: z.boolean() }).strict(),
  })
  .strict();
export const RecoveryModelsResponseSchema = z
  .object({
    type: z.literal("agent.recovery.models.response"),
    payload: z
      .object({
        ...response,
        models: z.array(RecoveryModelSchema).max(1024),
        policy: RecoveryPolicySchema.nullable(),
      })
      .strict(),
  })
  .strict();
export const RecoveryInboundSchemas = [
  RecoveryListRequestSchema,
  RecoveryGetRequestSchema,
  RecoveryConfirmRequestSchema,
  RecoveryWaitRequestSchema,
  RecoveryModelsRequestSchema,
  RecoveryReconcileRequestSchema,
  RecoveryWaitCancelRequestSchema,
] as const;
export const RecoveryOutboundSchemas = [
  RecoveryListResponseSchema,
  RecoveryGetResponseSchema,
  RecoveryConfirmResponseSchema,
  RecoveryWaitResponseSchema,
  RecoveryModelsResponseSchema,
  RecoveryReconcileResponseSchema,
  RecoveryWaitCancelResponseSchema,
] as const;
export const RecoveryInboundSchema = z.discriminatedUnion("type", RecoveryInboundSchemas);
export const RecoveryOutboundSchema = z.discriminatedUnion("type", RecoveryOutboundSchemas);
export type RecoveryRequestMessage = z.infer<typeof RecoveryInboundSchema>;
export type RecoveryResponseMessage = z.infer<typeof RecoveryOutboundSchema>;

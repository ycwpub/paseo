import { z } from "zod";

/**
 * B17 loopback 模型 API —— 只读状态 RPC 协议。
 *
 * 脱敏硬约束：状态视图绝不包含 clientToken 明文，也不包含 grant 的 model 字段；
 * 调用列表对 result/error 做长度上限，避免把模型输出/错误原文无界塞进 RPC。
 */

/** 调用列表单次返回的数量上限。 */
export const MODEL_API_INVOCATION_LIST_LIMIT = 1000;
/** 状态视图 grantAliases 的别名数量上限。 */
export const MODEL_API_GRANT_ALIAS_LIMIT = 256;
/** 调用项中 id/model 等标识符的长度上限。 */
export const MODEL_API_IDENTITY_LIMIT = 512;
/** 调用项中 result/error 的脱敏截断长度上限。 */
export const MODEL_API_RESULT_ERROR_LIMIT = 4096;
/** 时间戳（毫秒 epoch）上限，用于限定 createdAt/deadlineAt。 */
export const MODEL_API_EPOCH_LIMIT = 8_640_000_000_000_000;

const identity = z.string().min(1).max(MODEL_API_IDENTITY_LIMIT);
const requestId = identity;
const epoch = z.number().int().min(0).max(MODEL_API_EPOCH_LIMIT);

/** 脱敏状态视图：字段与 server 端 ModelApiStatusView 一致，不含 clientToken 明文。 */
export const ModelApiStatusViewSchema = z
  .object({
    provider: identity,
    providerSupported: z.boolean(),
    grantAliases: z.array(identity).max(MODEL_API_GRANT_ALIAS_LIMIT),
    maxBodyBytes: z.number().int().positive(),
    maxConcurrency: z.number().int().positive(),
    defaultDeadlineMs: z.number().int().positive(),
    clientTokenSet: z.boolean(),
  })
  .strict();
export type ModelApiStatusView = z.infer<typeof ModelApiStatusViewSchema>;

/** 调用项视图：result/error 已做长度上限脱敏。 */
export const ModelApiInvocationViewSchema = z
  .object({
    id: identity,
    model: identity,
    status: z.enum(["running", "completed", "failed", "cancelled"]),
    createdAt: epoch,
    deadlineAt: epoch,
    result: z.string().max(MODEL_API_RESULT_ERROR_LIMIT).nullable(),
    error: z.string().max(MODEL_API_RESULT_ERROR_LIMIT).nullable(),
  })
  .strict();
export type ModelApiInvocationView = z.infer<typeof ModelApiInvocationViewSchema>;

export const ModelApiStatusGetRequestSchema = z
  .object({
    type: z.literal("modelApi.status.get.request"),
    requestId,
  })
  .strict();
export const ModelApiStatusGetResponseSchema = z
  .object({
    type: z.literal("modelApi.status.get.response"),
    payload: z
      .object({
        requestId,
        enabled: z.boolean(),
        view: ModelApiStatusViewSchema.nullable(),
      })
      .strict(),
  })
  .strict();

export const ModelApiInvocationsListRequestSchema = z
  .object({
    type: z.literal("modelApi.invocations.list.request"),
    requestId,
  })
  .strict();
export const ModelApiInvocationsListResponseSchema = z
  .object({
    type: z.literal("modelApi.invocations.list.response"),
    payload: z
      .object({
        requestId,
        invocations: z.array(ModelApiInvocationViewSchema).max(MODEL_API_INVOCATION_LIST_LIMIT),
      })
      .strict(),
  })
  .strict();

export const ModelApiInboundSchemas = [
  ModelApiStatusGetRequestSchema,
  ModelApiInvocationsListRequestSchema,
] as const;
export const ModelApiOutboundSchemas = [
  ModelApiStatusGetResponseSchema,
  ModelApiInvocationsListResponseSchema,
] as const;
export const ModelApiInboundSchema = z.discriminatedUnion("type", ModelApiInboundSchemas);
export const ModelApiOutboundSchema = z.discriminatedUnion("type", ModelApiOutboundSchemas);
export type ModelApiInboundMessage = z.infer<typeof ModelApiInboundSchema>;
export type ModelApiOutboundMessage = z.infer<typeof ModelApiOutboundSchema>;

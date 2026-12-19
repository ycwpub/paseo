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
/** 支持独立零工具推理的 Provider ID。 */
export const MODEL_API_PROVIDER_IDS = ["claude", "aiden-claude", "codex", "aiden-codex"] as const;
export const MODEL_API_DEFAULT_PROVIDER = "claude";
export const MODEL_API_DEFAULT_MAX_BODY_BYTES = 1_000_000;
export const MODEL_API_DEFAULT_MAX_CONCURRENCY = 4;
export const MODEL_API_DEFAULT_DEADLINE_MS = 300_000;
export const MODEL_API_MAX_BODY_BYTES_LIMIT = 100_000_000;
export const MODEL_API_MAX_CONCURRENCY_LIMIT = 1024;
export const MODEL_API_MAX_DEADLINE_MS_LIMIT = 86_400_000;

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

export const ModelApiGrantSchema = z
  .object({
    alias: identity,
    model: identity,
  })
  .strict();
export type ModelApiGrant = z.infer<typeof ModelApiGrantSchema>;

export const ModelApiEditableConfigSchema = z
  .object({
    enabled: z.boolean(),
    provider: identity,
    grants: z.array(ModelApiGrantSchema).max(MODEL_API_GRANT_ALIAS_LIMIT),
    maxBodyBytes: z.number().int().positive().max(MODEL_API_MAX_BODY_BYTES_LIMIT),
    maxConcurrency: z.number().int().positive().max(MODEL_API_MAX_CONCURRENCY_LIMIT),
    defaultDeadlineMs: z.number().int().positive().max(MODEL_API_MAX_DEADLINE_MS_LIMIT),
  })
  .strict();
export type ModelApiEditableConfig = z.infer<typeof ModelApiEditableConfigSchema>;

export const ModelApiConfigViewSchema = ModelApiEditableConfigSchema.extend({
  clientTokenSet: z.boolean(),
  providerSupported: z.boolean(),
}).strict();
export type ModelApiConfigView = z.infer<typeof ModelApiConfigViewSchema>;

export const ModelApiConfigGetRequestSchema = z
  .object({
    type: z.literal("modelApi.config.get.request"),
    requestId,
  })
  .strict();
export const ModelApiConfigGetResponseSchema = z
  .object({
    type: z.literal("modelApi.config.get.response"),
    payload: z
      .object({
        requestId,
        config: ModelApiConfigViewSchema.nullable(),
      })
      .strict(),
  })
  .strict();

export const ModelApiConfigSaveRequestSchema = z
  .object({
    type: z.literal("modelApi.config.save.request"),
    requestId,
    config: ModelApiEditableConfigSchema,
    /** 省略或留空表示沿用已保存的 client token。 */
    clientToken: z.string().trim().min(1).max(4096).optional(),
  })
  .strict();
export const ModelApiConfigSaveResponseSchema = z
  .object({
    type: z.literal("modelApi.config.save.response"),
    payload: z
      .object({
        requestId,
        config: ModelApiConfigViewSchema.nullable(),
        error: z.string().nullable(),
      })
      .strict(),
  })
  .strict();

export const ModelApiInboundSchemas = [
  ModelApiStatusGetRequestSchema,
  ModelApiInvocationsListRequestSchema,
  ModelApiConfigGetRequestSchema,
  ModelApiConfigSaveRequestSchema,
] as const;
export const ModelApiOutboundSchemas = [
  ModelApiStatusGetResponseSchema,
  ModelApiInvocationsListResponseSchema,
  ModelApiConfigGetResponseSchema,
  ModelApiConfigSaveResponseSchema,
] as const;
export const ModelApiInboundSchema = z.discriminatedUnion("type", ModelApiInboundSchemas);
export const ModelApiOutboundSchema = z.discriminatedUnion("type", ModelApiOutboundSchemas);
export type ModelApiInboundMessage = z.infer<typeof ModelApiInboundSchema>;
export type ModelApiOutboundMessage = z.infer<typeof ModelApiOutboundSchema>;

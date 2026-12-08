import { z } from "zod";

/**
 * B18 零额外注入 —— 执行配置保存/恢复 RPC 协议。
 *
 * 只读 get 与写 set 两对 request/response，字段仅 zeroInjection 布尔，读写的是 daemon
 * 自身 paseoHome 下的 execution-profile.json。schema 一律 strict，拒绝未知字段。
 */

const identity = z.string().min(1).max(512);
const requestId = identity;

export const ExecutionProfileGetRequestSchema = z
  .object({
    type: z.literal("executionProfile.get.request"),
    requestId,
  })
  .strict();

export const ExecutionProfileGetResponseSchema = z
  .object({
    type: z.literal("executionProfile.get.response"),
    payload: z
      .object({
        requestId,
        zeroInjection: z.boolean(),
      })
      .strict(),
  })
  .strict();

export const ExecutionProfileSetRequestSchema = z
  .object({
    type: z.literal("executionProfile.set.request"),
    requestId,
    zeroInjection: z.boolean(),
  })
  .strict();

export const ExecutionProfileSetResponseSchema = z
  .object({
    type: z.literal("executionProfile.set.response"),
    payload: z
      .object({
        requestId,
        zeroInjection: z.boolean(),
      })
      .strict(),
  })
  .strict();

export const ExecutionProfileInboundSchemas = [
  ExecutionProfileGetRequestSchema,
  ExecutionProfileSetRequestSchema,
] as const;
export const ExecutionProfileOutboundSchemas = [
  ExecutionProfileGetResponseSchema,
  ExecutionProfileSetResponseSchema,
] as const;
export const ExecutionProfileInboundSchema = z.discriminatedUnion(
  "type",
  ExecutionProfileInboundSchemas,
);
export const ExecutionProfileOutboundSchema = z.discriminatedUnion(
  "type",
  ExecutionProfileOutboundSchemas,
);
export type ExecutionProfileInboundMessage = z.infer<typeof ExecutionProfileInboundSchema>;
export type ExecutionProfileOutboundMessage = z.infer<typeof ExecutionProfileOutboundSchema>;

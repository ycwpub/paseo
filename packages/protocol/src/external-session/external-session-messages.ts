import { z } from "zod";

/**
 * B15 外部实时接管 —— daemon websocket RPC 协议。
 *
 * discover/list 返回脱敏视图：会话与绑定只含进程身份与租约/游标等元数据，绝不含 input
 * 字段；send 的 input 只存在于 request 侧，不进入任何 response。
 */

/** 单次 discover/list 返回的数量上限。 */
export const EXTERNAL_SESSION_LIST_LIMIT = 1000;
/** 受控输入的长度上限。 */
export const EXTERNAL_SESSION_INPUT_LIMIT = 64_000;
/** 身份字段（executable/endpoint/nativeSession）的长度上限。 */
export const EXTERNAL_SESSION_IDENTITY_LIMIT = 4096;
/** bindingId / requestId 的长度上限。 */
export const EXTERNAL_SESSION_BINDING_ID_LIMIT = 128;

const requestId = z.string().min(1).max(EXTERNAL_SESSION_BINDING_ID_LIMIT);
const bindingId = z.string().min(1).max(EXTERNAL_SESSION_BINDING_ID_LIMIT);
const executable = z.string().min(1).max(EXTERNAL_SESSION_IDENTITY_LIMIT);
const endpoint = z.string().max(EXTERNAL_SESSION_IDENTITY_LIMIT).nullable();
const nativeSession = z.string().max(EXTERNAL_SESSION_IDENTITY_LIMIT).nullable();

/** 进程身份：pid + startTime 为单调身份，其余为快照元数据。 */
export const ExternalSessionProcessIdentitySchema = z
  .object({
    pid: z.number().int().positive(),
    startTime: z.number().int().positive(),
    executable,
    uid: z.number().int().nonnegative().nullable(),
    sourceEndpoint: endpoint,
    nativeSession,
  })
  .strict();
export type ExternalSessionProcessIdentity = z.infer<typeof ExternalSessionProcessIdentitySchema>;

/** 绑定脱敏视图：与 manager 的 ExternalSessionBinding 同构，不含任何 input。 */
export const ExternalSessionBindingSchema = z
  .object({
    bindingId,
    pid: z.number().int().positive(),
    startTime: z.number().int().positive(),
    executable,
    uid: z.number().int().nonnegative().nullable(),
    sourceEndpoint: endpoint,
    nativeSession,
    exclusiveLease: z.boolean(),
    shared: z.boolean(),
    generation: z.number().int().positive(),
    cursor: z.number().int().nonnegative(),
    maxCursor: z.number().int().positive(),
    leasedUntil: z.number().int().nonnegative(),
    attachedAt: z.number().int().nonnegative(),
  })
  .strict();
export type ExternalSessionBindingView = z.infer<typeof ExternalSessionBindingSchema>;

/** 可接管会话描述：identity + 独占租约判定。 */
export const ExternalSessionDescriptorSchema = z
  .object({
    identity: ExternalSessionProcessIdentitySchema,
    exclusiveLease: z.boolean(),
    shared: z.boolean(),
  })
  .strict();
export type ExternalSessionDescriptorView = z.infer<typeof ExternalSessionDescriptorSchema>;

export const ExternalSessionAttachRejectReasonSchema = z.enum([
  "invalid-identity",
  "invalid-options",
  "isolation-refused",
  "limit",
]);

// zod-aot emits string cases for boolean discriminators. Keep the boolean wire shape
// with a sequential union; external-session-messages.test.ts covers the generated boundary.
export const ExternalSessionAttachOutcomeSchema = z.union([
  z.object({ ok: z.literal(true), binding: ExternalSessionBindingSchema }).strict(),
  z.object({ ok: z.literal(false), reason: ExternalSessionAttachRejectReasonSchema }).strict(),
]);
export type ExternalSessionAttachOutcome = z.infer<typeof ExternalSessionAttachOutcomeSchema>;

export const ExternalSessionSendRejectReasonSchema = z.enum([
  "not-found",
  "empty-input",
  "shared-input-conflict",
  "lease-expired",
  "stale-identity",
  "executable-replaced",
  "endpoint-replaced",
  "stale-generation",
  "stale-cursor",
  "endpoint-missing",
  "send-input-failed",
]);

export const ExternalSessionSendOutcomeSchema = z.union([
  z.object({ ok: z.literal(true), binding: ExternalSessionBindingSchema }).strict(),
  z.object({ ok: z.literal(false), reason: ExternalSessionSendRejectReasonSchema }).strict(),
]);
export type ExternalSessionSendOutcome = z.infer<typeof ExternalSessionSendOutcomeSchema>;

export const ExternalSessionDiscoverRequestSchema = z
  .object({
    type: z.literal("externalSession.discover.request"),
    requestId,
  })
  .strict();
export const ExternalSessionDiscoverResponseSchema = z
  .object({
    type: z.literal("externalSession.discover.response"),
    payload: z
      .object({
        requestId,
        sessions: z.array(ExternalSessionDescriptorSchema).max(EXTERNAL_SESSION_LIST_LIMIT),
      })
      .strict(),
  })
  .strict();

export const ExternalSessionListRequestSchema = z
  .object({
    type: z.literal("externalSession.list.request"),
    requestId,
  })
  .strict();
export const ExternalSessionListResponseSchema = z
  .object({
    type: z.literal("externalSession.list.response"),
    payload: z
      .object({
        requestId,
        bindings: z.array(ExternalSessionBindingSchema).max(EXTERNAL_SESSION_LIST_LIMIT),
      })
      .strict(),
  })
  .strict();

export const ExternalSessionAttachRequestSchema = z
  .object({
    type: z.literal("externalSession.attach.request"),
    requestId,
    identity: ExternalSessionProcessIdentitySchema,
    exclusiveLease: z.boolean(),
    requireIsolation: z.boolean(),
    maxCursor: z.number().int().positive().optional(),
    leaseTtlMs: z.number().int().positive().optional(),
  })
  .strict();
export const ExternalSessionAttachResponseSchema = z
  .object({
    type: z.literal("externalSession.attach.response"),
    payload: z
      .object({
        requestId,
        outcome: ExternalSessionAttachOutcomeSchema,
      })
      .strict(),
  })
  .strict();

export const ExternalSessionSendRequestSchema = z
  .object({
    type: z.literal("externalSession.send.request"),
    requestId,
    bindingId,
    input: z.string().max(EXTERNAL_SESSION_INPUT_LIMIT),
    expectedGeneration: z.number().int().positive(),
    expectedCursor: z.number().int().nonnegative(),
    snapshot: ExternalSessionProcessIdentitySchema,
  })
  .strict();
export const ExternalSessionSendResponseSchema = z
  .object({
    type: z.literal("externalSession.send.response"),
    payload: z
      .object({
        requestId,
        outcome: ExternalSessionSendOutcomeSchema,
      })
      .strict(),
  })
  .strict();

export const ExternalSessionDetachRequestSchema = z
  .object({
    type: z.literal("externalSession.detach.request"),
    requestId,
    bindingId,
  })
  .strict();
export const ExternalSessionDetachResponseSchema = z
  .object({
    type: z.literal("externalSession.detach.response"),
    payload: z
      .object({
        requestId,
        detached: z.boolean(),
      })
      .strict(),
  })
  .strict();

export const ExternalSessionInboundSchemas = [
  ExternalSessionDiscoverRequestSchema,
  ExternalSessionListRequestSchema,
  ExternalSessionAttachRequestSchema,
  ExternalSessionSendRequestSchema,
  ExternalSessionDetachRequestSchema,
] as const;
export const ExternalSessionOutboundSchemas = [
  ExternalSessionDiscoverResponseSchema,
  ExternalSessionListResponseSchema,
  ExternalSessionAttachResponseSchema,
  ExternalSessionSendResponseSchema,
  ExternalSessionDetachResponseSchema,
] as const;
export const ExternalSessionInboundSchema = z.discriminatedUnion(
  "type",
  ExternalSessionInboundSchemas,
);
export const ExternalSessionOutboundSchema = z.discriminatedUnion(
  "type",
  ExternalSessionOutboundSchemas,
);
export type ExternalSessionInboundMessage = z.infer<typeof ExternalSessionInboundSchema>;
export type ExternalSessionOutboundMessage = z.infer<typeof ExternalSessionOutboundSchema>;

/** attach 入参（不含 requestId/type，供客户端与 App 使用）。 */
export interface ExternalSessionAttachInput {
  identity: ExternalSessionProcessIdentity;
  exclusiveLease: boolean;
  requireIsolation: boolean;
  maxCursor?: number;
  leaseTtlMs?: number;
}

/** send 入参（不含 requestId/type）。input 只进 request，不进日志与错误信息。 */
export interface ExternalSessionSendInput {
  bindingId: string;
  input: string;
  expectedGeneration: number;
  expectedCursor: number;
  snapshot: ExternalSessionProcessIdentity;
}

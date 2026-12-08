import { z } from "zod";

export const LarkLanePolicySchema = z.enum(["shared", "per-person"]);
export type LarkLanePolicy = z.infer<typeof LarkLanePolicySchema>;

export const LarkLaneDirectoryPolicySchema = z.enum(["isolated", "shared"]);
export type LarkLaneDirectoryPolicy = z.infer<typeof LarkLaneDirectoryPolicySchema>;

export const LarkLaneActorSchema = z.object({
  principal: z.object({
    key: z.string().min(1),
    unionId: z.string().nullable(),
    openId: z.string().nullable(),
    appId: z.string(),
    kind: z.enum(["human", "bot"]),
  }),
  displayName: z.string().nullable(),
});
export type LarkLaneActor = z.infer<typeof LarkLaneActorSchema>;

export const LarkLanePolicyRecordSchema = z.object({
  botId: z.string().min(1),
  chatId: z.string().min(1),
  policy: LarkLanePolicySchema,
  epoch: z.number().int().positive(),
  directoryPolicy: LarkLaneDirectoryPolicySchema,
});
export type LarkLanePolicyRecord = z.infer<typeof LarkLanePolicyRecordSchema>;

export const LarkLaneBindingSchema = z.object({
  laneId: z.string().min(1),
  channel: z.string(),
  botId: z.string().min(1),
  chatId: z.string().min(1),
  threadId: z.string().min(1),
  principalKey: z.string().min(1),
  policy: LarkLanePolicySchema,
  policyEpoch: z.number().int().positive(),
  directoryPolicy: LarkLaneDirectoryPolicySchema,
  actor: LarkLaneActorSchema,
  agentId: z.string().nullable(),
  createdAt: z.number().finite().nonnegative(),
  updatedAt: z.number().finite().nonnegative(),
});
export type LarkLaneBinding = z.infer<typeof LarkLaneBindingSchema>;

const LarkLaneKeySchema = z.object({
  botId: z.string().min(1),
  chatId: z.string().min(1),
});

export const LarkLaneGetPolicyRequestSchema = LarkLaneKeySchema.extend({
  type: z.literal("channel.lark.lane.get_policy.request"),
  requestId: z.string(),
});

export const LarkLaneGetPolicyResponseSchema = z.object({
  type: z.literal("channel.lark.lane.get_policy.response"),
  payload: z.object({
    requestId: z.string(),
    policy: LarkLanePolicyRecordSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const LarkLaneSetPolicyRequestSchema = LarkLaneKeySchema.extend({
  type: z.literal("channel.lark.lane.set_policy.request"),
  requestId: z.string(),
  policy: LarkLanePolicySchema,
  directoryPolicy: LarkLaneDirectoryPolicySchema,
});

export const LarkLaneSetPolicyResponseSchema = z.object({
  type: z.literal("channel.lark.lane.set_policy.response"),
  payload: z.object({
    requestId: z.string(),
    policy: LarkLanePolicyRecordSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const LarkLaneListBindingsRequestSchema = LarkLaneKeySchema.extend({
  type: z.literal("channel.lark.lane.list_bindings.request"),
  requestId: z.string(),
});

export const LarkLaneListBindingsResponseSchema = z.object({
  type: z.literal("channel.lark.lane.list_bindings.response"),
  payload: z.object({
    requestId: z.string(),
    bindings: z.array(LarkLaneBindingSchema),
    error: z.string().nullable(),
  }),
});

import { z } from "zod";
import { LarkRuleTreeConfigShape } from "./rule-tree.js";
import { LarkChannelTargetSchema } from "./types.js";
import { LarkSubstituteTimeRangeSchema } from "./substitute-types.js";
import { LarkTaskListScopeSchema } from "./task-list-scope.js";

// Personal numeric IDs never share the application's open_id namespace.
const PersonalId = z.string().regex(/^\d+$/u, "请选择个人账号目录中的 ID");
export const LarkUserAccountSchema = z.object({
  id: z.string().min(1),
  region: z.enum(["feishu", "lark"]),
  userId: PersonalId,
  name: z.string(),
  avatarUrl: z.string().optional(),
  email: z.string().optional(),
  version: z.number().int().positive(),
  state: z.enum(["disconnected", "idle", "connecting", "connected", "reconnecting", "expired"]),
  error: z.string().nullable(),
  updatedAt: z.string(),
});
export type LarkUserAccount = z.infer<typeof LarkUserAccountSchema>;
export const LarkUserLoginSchema = z.object({
  id: z.string(),
  region: z.enum(["feishu", "lark"]),
  state: z.enum(["starting", "waiting", "scanned", "success", "expired", "cancelled", "failed"]),
  qrContent: z.string().optional(),
  expiresAt: z.number(),
  message: z.string(),
  accountId: z.string().optional(),
});
export type LarkUserLogin = z.infer<typeof LarkUserLoginSchema>;
const LarkUserModeInputBaseSchema = z
  .object({
    ...LarkRuleTreeConfigShape,
    identityType: z.literal("user"),
    accountId: z.string().min(1),
    name: z.string().trim().min(1).max(100),
    enabled: z.boolean().default(false),
    triggerPrefix: z.string().trim().min(1).max(100).default("/ai"),
    listenScope: z.enum(["both", "private", "group"]).default("both"),
    listenChats: z.array(PersonalId).max(200).default([]),
    contextMessages: z.number().int().min(0).max(100).default(10),
    sendMode: z.enum(["review", "auto"]).default("review"),
    replyMode: z.enum(["direct", "quote", "thread"]).default("thread"),
    replyInTopic: z.boolean().default(true),
    replySignature: z.string().max(1000).default("AI 替身自动回复，最终结论请以本人确认为准"),
    customPrompt: z
      .string()
      .max(10000)
      .default("仅回答工作相关问题；禁止泄露隐私信息；禁止代替用户做承诺。"),
    activeTimeRanges: z.array(LarkSubstituteTimeRangeSchema).max(32).default([]),
    taskListScope: LarkTaskListScopeSchema.default("processed"),
    target: LarkChannelTargetSchema,
    autoArchiveAgent: z.boolean().default(false),
    autoDeleteAgent: z.boolean().default(false),
    autoArchiveDays: z.number().int().min(0).optional(),
  })
  .refine((mode) => !(mode.autoArchiveAgent && mode.autoDeleteAgent), {
    message: "自动归档与自动删除只能选择一个",
    path: ["autoDeleteAgent"],
  });
export type LarkUserModeInput = z.infer<typeof LarkUserModeInputBaseSchema>;
export const LarkUserModeInputSchema: z.ZodType<LarkUserModeInput> = LarkUserModeInputBaseSchema;
export type LarkUserMode = LarkUserModeInput & {
  id: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
};
export const LarkUserModeSchema: z.ZodType<LarkUserMode> = LarkUserModeInputBaseSchema.safeExtend({
  id: z.string().min(1),
  revision: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const LarkUserMessageSchema = z.object({
  messageId: PersonalId,
  chatId: PersonalId,
  senderId: PersonalId,
  chatType: z.enum(["private", "group"]),
  content: z.string(),
  chatName: z.string(),
  senderName: z.string(),
  createTime: z.number(),
  position: z.number(),
  rootId: z.string(),
  threadId: z.string(),
  raw: z.record(z.string(), z.unknown()),
});
export type LarkUserMessage = z.infer<typeof LarkUserMessageSchema>;
export const LarkUserTaskSchema = z.object({
  id: z.string(),
  identityType: z.literal("user"),
  accountId: z.string(),
  userId: PersonalId,
  accountVersion: z.number().int().positive(),
  modeId: z.string(),
  modeRevision: z.number().int().positive(),
  source: z.enum(["realtime", "backfill"]),
  message: LarkUserMessageSchema,
  status: z.enum([
    "pending",
    "paused",
    "running",
    "review",
    "sending",
    "sent",
    "failed",
    "discarded",
    "unknown",
    "skipped",
  ]),
  draft: z.string(),
  agentId: z.string().nullable(),
  error: z.string().nullable(),
  delivery: z
    .object({ requestId: z.string(), body: z.string(), messageId: z.string().nullable() })
    .nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type LarkUserTask = z.infer<typeof LarkUserTaskSchema>;
export const LarkUserChatSchema = z.object({
  id: PersonalId,
  name: z.string(),
  type: z.enum(["private", "group"]),
  memberCount: z.number(),
  updatedAt: z.string().optional(),
  nameResolved: z.boolean().optional(),
  counterpartId: PersonalId.optional(),
});
export type LarkUserChat = z.infer<typeof LarkUserChatSchema>;
export const LarkUserChatRangeSchema = z.object({
  startTime: z.string().datetime({ offset: true }).optional(),
  endTime: z.string().datetime({ offset: true }).optional(),
  groupsOnly: z.boolean().optional(),
});
export type LarkUserChatRange = z.infer<typeof LarkUserChatRangeSchema>;
export const LarkUserChatProgressSchema = z.object({
  stage: z.enum(["feed", "details", "names", "complete", "cancelled"]),
  pages: z.number().int().nonnegative(),
  discovered: z.number().int().nonnegative(),
  processed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type LarkUserChatProgress = z.infer<typeof LarkUserChatProgressSchema>;
export const LarkUserIdentityActionSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("list") }),
  z.object({ op: z.literal("login_start"), region: z.enum(["feishu", "lark"]) }),
  z.object({ op: z.literal("login_poll"), loginId: z.string() }),
  z.object({ op: z.literal("login_cancel"), loginId: z.string() }),
  z.object({
    op: z.literal("import"),
    region: z.enum(["feishu", "lark"]),
    cookie: z.string().min(1).max(64000),
  }),
  z.object({ op: z.literal("logout"), accountId: z.string() }),
  z.object({
    op: z.literal("users"),
    accountId: z.string(),
    userIds: z.array(PersonalId).min(1).max(50),
  }),
  z.object({
    op: z.literal("user_search"),
    accountId: z.string(),
    queries: z.array(z.string().trim().min(1).max(256)).min(1).max(10),
  }),
  z.object({
    op: z.literal("chats"),
    accountId: z.string(),
    query: z.string().optional(),
    ...LarkUserChatRangeSchema.shape,
    background: z.boolean().optional(),
    queryId: z.string().optional(),
    cancel: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("p2p_chat"),
    accountId: z.string(),
    userId: PersonalId,
  }),
  z.object({
    op: z.literal("chat_members"),
    accountId: z.string(),
    chatId: PersonalId,
  }),
  z.object({
    op: z.literal("save"),
    modeId: z.string().optional(),
    mode: LarkUserModeInputSchema,
  }),
  z.object({ op: z.literal("set_enabled"), modeId: z.string(), enabled: z.boolean() }),
  z.object({ op: z.literal("delete"), modeId: z.string() }),
  z.object({
    op: z.literal("tasks"),
    modeId: z.string(),
    limit: z.number().int().min(1).max(500).default(100),
  }),
  z.object({
    op: z.literal("review"),
    taskId: z.string(),
    decision: z.enum(["send", "discard"]),
    body: z.string().trim().min(1).max(64000).optional(),
  }),
  z.object({ op: z.literal("retry"), taskId: z.string() }),
  z.object({ op: z.literal("save_draft"), taskId: z.string(), body: z.string().max(64000) }),
  z.object({
    op: z.literal("task_batch"),
    modeId: z.string(),
    taskIds: z.array(z.string().min(1)).min(1).max(500),
    operation: z.enum(["pause", "resume", "retry", "delete"]),
  }),
  z.object({
    op: z.literal("scan"),
    modeId: z.string(),
    lookbackMinutes: z.number().int().min(1).max(10080),
    excludeRecentMinutes: z.number().int().min(0).max(10079),
  }),
  z.object({
    op: z.literal("task_review"),
    kind: z.enum(["substitute", "group"]),
    taskId: z.string(),
    decision: z.enum(["send", "discard"]),
    body: z.string().trim().min(1).max(64000).optional(),
  }),
]);
export type LarkUserIdentityAction = z.infer<typeof LarkUserIdentityActionSchema>;
export const LarkUserIdentityRequestSchema = z.object({
  type: z.literal("channel.lark.user_identity.manage.request"),
  requestId: z.string(),
  action: LarkUserIdentityActionSchema,
});
export const LarkUserIdentitySnapshotSchema = z.object({
  accounts: z.array(LarkUserAccountSchema),
  modes: z.array(LarkUserModeSchema),
});
export const LarkUserIdentityResponseSchema = z.object({
  type: z.literal("channel.lark.user_identity.manage.response"),
  payload: z.object({
    requestId: z.string(),
    ...LarkUserIdentitySnapshotSchema.shape,
    tasks: z.array(LarkUserTaskSchema).optional(),
    login: LarkUserLoginSchema.optional(),
    chats: z.array(LarkUserChatSchema).optional(),
    p2pChat: LarkUserChatSchema.optional(),
    users: z
      .array(z.object({ id: PersonalId, name: z.string(), email: z.string().optional() }))
      .optional(),
    chatQuery: z
      .object({
        ...LarkUserChatRangeSchema.shape,
        complete: z.boolean(),
        missingTimeCount: z.number().int().nonnegative(),
        queryId: z.string().optional(),
        progress: LarkUserChatProgressSchema.optional(),
      })
      .optional(),
    error: z.string().nullable(),
  }),
});
export type LarkUserIdentityResponse = z.infer<typeof LarkUserIdentityResponseSchema>["payload"];

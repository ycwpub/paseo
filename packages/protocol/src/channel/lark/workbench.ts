import { z } from "zod";
import type {
  LarkWorkbenchAction,
  LarkWorkbenchAssistantBrief,
  LarkWorkbenchAssistantDigest,
  LarkWorkbenchAssistantDigestItem,
  LarkWorkbenchAssistantStatus,
  LarkWorkbenchConfig,
  LarkWorkbenchConversation,
  LarkWorkbenchConversationSettings,
  LarkWorkbenchMatter,
  LarkWorkbenchMatterSettings,
  LarkWorkbenchMeetingItem,
  LarkWorkbenchMessage,
  LarkWorkbenchProfile,
  LarkWorkbenchResponse,
  LarkWorkbenchSubMatter,
} from "./workbench-types.js";

const id = z.string().min(1);
const optionalId = id.nullable().optional();
const category = z.enum(["private", "mention", "meeting", "watched_group", "watched_user"]);
const filter = z.enum([
  "all",
  "messages",
  "private",
  "bot_private",
  "mention",
  "meeting",
  "watched_group",
  "watched_user",
]);
const page = { cursor: z.string().optional(), limit: z.number().int().min(1).max(500).optional() };
const configFields = {
  enabled: z.boolean(),
  defaultProjectId: optionalId,
  defaultProvider: optionalId,
  defaultModel: optionalId,
  defaultModelScenarioId: optionalId,
  summaryProjectId: optionalId,
  summaryProvider: optionalId,
  summaryModel: optionalId,
  summaryModelScenarioId: optionalId,
  matterSummaryBackground: z.boolean().optional(),
  watchedChatIds: z.array(id).max(1000).optional(),
  contactChatIds: z.array(id).max(1000).optional(),
  contactUserIds: z.array(id).max(1000).optional(),
  contactBotIds: z.array(id).max(1000).optional(),
  watchedUserIds: z.array(id).max(1000).optional(),
  watchedBotIds: z.array(id).max(1000).optional(),
  blockedChatIds: z.array(id).max(1000).optional(),
  blockedBotIds: z.array(id).max(1000).optional(),
  excludedWatchedChatIds: z.array(id).max(1000).optional(),
  ignoredChatIds: z.array(id).max(1000).optional(),
  ignoredBotIds: z.array(id).max(1000).optional(),
  watchedGroupRule: z
    .object({
      userIds: z.array(id).max(200),
      maxMemberCount: z.number().int().positive().nullable(),
    })
    .optional(),
  mentionAllRule: z
    .object({
      senderIds: z.array(id).max(200),
      maxMemberCount: z.number().int().positive().nullable(),
    })
    .optional(),
  autoCompleteEmptyMeetings: z.boolean().optional(),
  assistantEnabled: z.boolean().optional(),
  assistantId: optionalId,
};
export const LarkWorkbenchConfigSchema: z.ZodType<LarkWorkbenchConfig> = z.object({
  accountId: id,
  ...configFields,
});
export const LarkWorkbenchConversationSettingsSchema: z.ZodType<LarkWorkbenchConversationSettings> =
  z.object({
    projectId: optionalId,
    provider: optionalId,
    model: optionalId,
    modelScenarioId: optionalId,
    summaryProjectId: optionalId,
    summaryProvider: optionalId,
    summaryModel: optionalId,
    summaryModelScenarioId: optionalId,
    substituteModeId: optionalId,
    substitute: z
      .object({
        enabled: z.boolean(),
        sendMode: z.enum(["review", "auto"]).optional(),
        customPrompt: z.string().max(10000).optional(),
      })
      .optional(),
  });
export const LarkWorkbenchMatterSettingsSchema: z.ZodType<LarkWorkbenchMatterSettings> = z.object({
  projectId: optionalId,
  provider: optionalId,
  model: optionalId,
  modelScenarioId: optionalId,
  summaryProjectId: optionalId,
  summaryProvider: optionalId,
  summaryModel: optionalId,
  summaryModelScenarioId: optionalId,
});
export const LarkWorkbenchConversationSchema: z.ZodType<LarkWorkbenchConversation> = z.object({
  accountId: id,
  chatId: id,
  chatType: z.enum(["private", "group"]),
  name: z.string(),
  avatarUrl: z.string().optional(),
  counterpartId: id.optional(),
  updatedAt: z.number().optional(),
  settings: LarkWorkbenchConversationSettingsSchema.optional(),
  memberCount: z.number().int().nonnegative().optional(),
  memberIds: z.array(id).optional(),
  membersComplete: z.boolean().optional(),
  directoryError: z.string().nullable().optional(),
});
export const LarkWorkbenchMessageSchema: z.ZodType<LarkWorkbenchMessage> = z.object({
  id,
  accountId: id,
  accountVersion: z.number().int().positive(),
  messageId: id,
  chatId: id,
  chatType: z.enum(["private", "group"]),
  chatName: z.string().optional(),
  threadId: id.optional(),
  rootId: id.optional(),
  senderId: z.string(),
  senderName: z.string().optional(),
  senderAvatarUrl: z.string().optional(),
  content: z.string(),
  images: z
    .array(z.object({ key: id, url: z.string().optional() }))
    .max(50)
    .optional(),
  raw: z.record(z.string(), z.unknown()).optional(),
  senderType: z.enum(["human", "bot", "unknown"]).optional(),
  createTime: z.number(),
  position: z.number().optional(),
  outbound: z.boolean(),
  source: z.enum(["realtime", "history", "outbound"]),
  categories: z.array(category),
  completed: z.boolean(),
  completedAt: z.string().nullable().optional(),
  deleted: z.boolean().optional(),
  edited: z.boolean().optional(),
  meeting: z
    .object({
      kind: z.enum(["invite", "update", "minutes"]),
      meetingId: id.optional(),
      title: z.string().optional(),
      url: z.string().optional(),
      startTime: z.number().optional(),
      endTime: z.number().optional(),
      organizerId: id.optional(),
      cancelled: z.boolean().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});
export const LarkWorkbenchSubMatterSchema: z.ZodType<LarkWorkbenchSubMatter> = z.object({
  id,
  title: z.string(),
  summary: z.string(),
  status: z.enum(["open", "done"]),
  messageIds: z.array(id),
  updatedAt: z.string(),
});
export const LarkWorkbenchMeetingItemSchema: z.ZodType<LarkWorkbenchMeetingItem> = z.object({
  id,
  accountId: id,
  accountVersion: z.number().int().positive(),
  meetingId: id.optional(),
  title: z.string(),
  url: z.string().optional(),
  startTime: z.number().optional(),
  endTime: z.number().optional(),
  organizerId: id.optional(),
  status: z.enum(["upcoming", "ongoing", "completed"]),
  minutesUrl: z.string().optional(),
  hasMinutes: z.boolean(),
  chatId: id.optional(),
  chatName: z.string().optional(),
  matterId: id.optional(),
  messageIds: z.array(id),
  lastMessageAt: z.number(),
  summary: z.string(),
  summaryStatus: z.enum(["pending", "updating", "ready", "error", "unconfigured"]),
  summaryError: z.string().nullable().optional(),
  summaryUpdatedAt: z.string().nullable().optional(),
  subMatters: z.array(LarkWorkbenchSubMatterSchema),
  noMatters: z.boolean(),
  completed: z.boolean(),
  completedAt: z.string().nullable().optional(),
  autoCompleted: z.boolean(),
});
export const LarkWorkbenchMatterSchema: z.ZodType<LarkWorkbenchMatter> = z.object({
  id,
  accountId: id,
  accountVersion: z.number().int().positive(),
  chatId: id,
  chatType: z.enum(["private", "group"]),
  chatName: z.string().optional(),
  categories: z.array(category),
  messageIds: z.array(id),
  messageCount: z.number().int().nonnegative(),
  senderIds: z.array(id),
  preview: z.string(),
  previewSenderId: id.optional(),
  previewSenderName: z.string().optional(),
  firstMessageAt: z.number(),
  lastMessageAt: z.number(),
  completed: z.boolean(),
  completedAt: z.string().nullable().optional(),
  summary: z.string().default(""),
  summaryStatus: z
    .enum(["pending", "updating", "ready", "error", "unconfigured"])
    .default("pending"),
  summaryError: z.string().nullable().optional(),
  summaryUpdatedAt: z.string().nullable().optional(),
  summarySourceMessageIds: z.array(id).default([]),
  summaryContextDigests: z.record(z.string(), z.string()).optional(),
  summaryRevision: z.number().int().nonnegative().default(0),
  sourceDigest: z.string().optional(),
  subMatters: z.array(LarkWorkbenchSubMatterSchema).default([]),
  settings: LarkWorkbenchMatterSettingsSchema.optional(),
});
export const LarkWorkbenchAssistantDigestItemSchema: z.ZodType<LarkWorkbenchAssistantDigestItem> =
  z.object({
    id,
    title: z.string(),
    detail: z.string(),
    sourceMessageIds: z.array(id).max(200),
    sourceMatterIds: z.array(id).max(200),
    chatId: id.optional(),
    chatName: z.string().optional(),
    suggestedAction: z.string().optional(),
  });
export const LarkWorkbenchAssistantDigestSchema: z.ZodType<LarkWorkbenchAssistantDigest> = z.object(
  {
    accountId: id,
    generatedAt: z.string().min(1),
    summary: z.string(),
    items: z.array(LarkWorkbenchAssistantDigestItemSchema).max(100),
    sourceMessageCount: z.number().int().nonnegative(),
    truncated: z.boolean(),
  },
);
export const LarkWorkbenchAssistantStatusSchema: z.ZodType<LarkWorkbenchAssistantStatus> = z.object(
  {
    enabled: z.boolean(),
    assistantId: id.optional(),
    agentId: id.optional(),
    organizing: z.boolean().optional(),
    organizeError: z.string().nullable().optional(),
    digest: LarkWorkbenchAssistantDigestSchema.optional(),
  },
);
export const LarkWorkbenchAssistantBriefSchema: z.ZodType<LarkWorkbenchAssistantBrief> = z.object({
  status: z.enum(["used", "skipped", "error"]),
  summary: z.string().optional(),
  relatedMessageIds: z.array(id).max(200).optional(),
  relatedMatterIds: z.array(id).max(200).optional(),
  notes: z.string().optional(),
  error: z.string().optional(),
});
export const LarkWorkbenchActionSchema: z.ZodType<LarkWorkbenchAction> = z.discriminatedUnion(
  "op",
  [
    z.object({ op: z.literal("list"), accountId: id.optional() }),
    z.object({ op: z.literal("profile"), accountId: id, userId: id }),
    z.object({
      op: z.literal("configure"),
      accountId: id,
      config: z.object(configFields).partial(),
    }),
    z.object({
      op: z.literal("messages"),
      accountId: id,
      filter: filter.optional(),
      chatId: id.optional(),
      threadId: id.optional(),
      messageIds: z.array(id).max(500).optional(),
      completed: z.boolean().optional(),
      search: z.string().max(1000).optional(),
      ...page,
    }),
    z.object({
      op: z.literal("matters"),
      accountId: id,
      filter: filter.optional(),
      completed: z.boolean().optional(),
      search: z.string().max(1000).optional(),
      summarized: z.boolean().optional(),
      ...page,
    }),
    z.object({
      op: z.literal("complete_matter"),
      accountId: id,
      matterIds: z.array(id).min(1).max(500),
      completed: z.boolean(),
    }),
    z.object({
      op: z.literal("meetings"),
      accountId: id,
      status: z.enum(["upcoming", "completed"]).optional(),
      completed: z.boolean().optional(),
      search: z.string().max(1000).optional(),
      ...page,
    }),
    z.object({
      op: z.literal("complete_meeting"),
      accountId: id,
      meetingIds: z.array(id).min(1).max(500),
      completed: z.boolean(),
    }),
    z.object({
      op: z.literal("refresh_matter"),
      accountId: id,
      matterId: id,
    }),
    z.object({
      op: z.literal("context"),
      accountId: id,
      chatId: id,
      messageId: id,
      direction: z.enum(["older", "newer"]),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    z.object({
      op: z.literal("sync"),
      accountId: id,
      chatId: id.optional(),
      threadId: id.optional(),
      before: z.number().optional(),
      ...page,
    }),
    z.object({
      op: z.literal("complete"),
      accountId: id,
      messageIds: z.array(id).min(1).max(500),
      completed: z.boolean(),
    }),
    z.object({
      op: z.literal("send"),
      accountId: id,
      chatId: id,
      threadId: id.optional(),
      text: z.string().min(1).max(64000).optional(),
      mentions: z.array(id).max(50).optional(),
      images: z
        .array(
          z.object({
            fileName: z.string().max(255).optional(),
            mimeType: z.string().max(100).optional(),
            dataBase64: z.string().min(1).max(15_000_000),
          }),
        )
        .max(9)
        .optional(),
      clientRequestId: id,
    }),
    z.object({
      op: z.literal("image"),
      accountId: id,
      messageId: id,
      key: id,
    }),
    z.object({
      op: z.literal("conversation"),
      accountId: id,
      chatId: id,
      settings: LarkWorkbenchConversationSettingsSchema,
    }),
    z.object({
      op: z.literal("ai"),
      accountId: id,
      chatId: id,
      threadId: id.optional(),
      matterId: id.optional(),
      prompt: z.string().max(64000).optional(),
      kind: z.enum(["summary", "reply"]),
      agentId: id.optional(),
    }),
    z.object({
      op: z.literal("handle_matter"),
      accountId: id,
      matterId: id,
      subMatterIds: z.array(id).max(200).optional(),
      sendMode: z.enum(["review", "auto"]),
      prompt: z.string().max(64000).optional(),
      detach: z.boolean().optional(),
    }),
    z.object({ op: z.literal("handoff"), accountId: id, matterId: id }),
    z.object({
      op: z.literal("matter_settings"),
      accountId: id,
      matterId: id,
      settings: LarkWorkbenchMatterSettingsSchema,
    }),
    z.object({
      op: z.literal("assistant"),
      accountId: id,
      action: z.enum(["status", "chat", "organize"]),
      prompt: z.string().max(64000).optional(),
    }),
  ],
);
export const LarkWorkbenchRequestSchema = z.object({
  type: z.literal("channel.lark.workbench.manage.request"),
  requestId: id,
  action: LarkWorkbenchActionSchema,
});
export const LarkWorkbenchContactSchema = z.object({
  accountId: id,
  kind: z.enum(["person", "group", "bot"]),
  id,
  name: z.string(),
  avatarUrl: z.string().optional(),
  chatId: id.optional(),
  followed: z.boolean(),
  blocked: z.boolean(),
});
export const LarkWorkbenchProfileSchema: z.ZodType<LarkWorkbenchProfile> = z.object({
  accountId: id,
  userId: id,
  name: z.string(),
  avatarUrl: z.string().optional(),
  email: z.string().optional(),
  departmentNames: z.array(z.string()).optional(),
  departmentError: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
});
export const LarkWorkbenchResponsePayloadSchema: z.ZodType<LarkWorkbenchResponse> = z.object({
  requestId: z.string(),
  error: z.string().nullable(),
  configs: z.array(LarkWorkbenchConfigSchema).optional(),
  messages: z.array(LarkWorkbenchMessageSchema).optional(),
  matters: z.array(LarkWorkbenchMatterSchema).optional(),
  meetings: z.array(LarkWorkbenchMeetingItemSchema).optional(),
  conversations: z.array(LarkWorkbenchConversationSchema).optional(),
  profile: LarkWorkbenchProfileSchema.optional(),
  profiles: z.array(LarkWorkbenchProfileSchema).optional(),
  contacts: z.array(LarkWorkbenchContactSchema).optional(),
  followedMatters: z.array(LarkWorkbenchMatterSchema).optional(),
  followedMessages: z.array(LarkWorkbenchMessageSchema).optional(),
  counts: z
    .object({
      all: z.number(),
      messages: z.number(),
      private: z.number(),
      bot_private: z.number(),
      mention: z.number(),
      meeting: z.number(),
      watched_group: z.number(),
      watched_user: z.number(),
      completed: z.number(),
      summarized: z.number().optional(),
    })
    .optional(),
  sync: z
    .object({
      accountId: id,
      chatId: id.optional(),
      threadId: id.optional(),
      state: z.enum(["idle", "syncing", "partial", "complete", "error"]),
      since: z.number().optional(),
      until: z.number().optional(),
      cursor: z.string().nullable().optional(),
      hasMore: z.boolean().optional(),
      coverage: z.enum(["cached", "seven_days", "range"]).optional(),
      updatedAt: z.string().optional(),
      error: z.string().nullable().optional(),
    })
    .optional(),
  cursor: z.string().nullable().optional(),
  hasMore: z.boolean().optional(),
  agentId: id.optional(),
  summary: z.string().optional(),
  sourceScope: z
    .object({ accountId: id, chatId: id, threadId: id.optional(), messageIds: z.array(id) })
    .optional(),
  resource: z.object({ mimeType: z.string().min(1), dataBase64: z.string() }).optional(),
  handoff: z
    .object({
      matterId: id,
      chatId: id,
      threadId: id.optional(),
      agentId: id.optional(),
      text: z.string(),
      sendMode: z.enum(["review", "auto"]),
      clientRequestId: id,
      status: z.enum(["running", "ready", "error"]).optional(),
      error: z.string().nullable().optional(),
      assistantBrief: LarkWorkbenchAssistantBriefSchema.optional(),
    })
    .optional(),
  receipt: z
    .object({
      accountId: id,
      chatId: id,
      threadId: id.optional(),
      clientRequestId: id,
      state: z.enum(["sending", "sent", "failed", "unknown"]),
      messageId: z.string().nullable().optional(),
      error: z.string().nullable().optional(),
    })
    .optional(),
  tasks: z
    .array(
      z.object({
        id,
        kind: z.enum(["substitute", "group"]),
        accountId: id,
        chatId: id,
        messageId: id,
        configurationId: id,
        agentId: z.string().nullable().optional(),
        status: z.string(),
        error: z.string().nullable().optional(),
      }),
    )
    .optional(),
  assistantStatus: LarkWorkbenchAssistantStatusSchema.optional(),
  assistantDigest: LarkWorkbenchAssistantDigestSchema.optional(),
  assistantBrief: LarkWorkbenchAssistantBriefSchema.optional(),
});
export const LarkWorkbenchResponseSchema = z.object({
  type: z.literal("channel.lark.workbench.manage.response"),
  payload: LarkWorkbenchResponsePayloadSchema,
});

import { StoreOperations, pathExists } from "../async-storage.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type pino from "pino";
import { z } from "zod";
import {
  LarkPromptSettingsShape,
  type LarkPromptVariable,
} from "@getpaseo/protocol/channel/lark/prompt-variables";
import {
  LarkAnswerCardActionsSchema,
  parseLarkAnswerCardActions,
  type LarkAnswerCardAction,
} from "@getpaseo/protocol/channel/lark/answer-card-actions";
import {
  LarkReplyModeSchema,
  type LarkReplyMode,
} from "@getpaseo/protocol/channel/lark/reply-mode";
import {
  LarkChannelAuthorizedUserSchema,
  LarkChannelDomainSchema,
  LarkChannelPendingPairingSchema,
  LarkChannelSubstituteSchema,
  LarkChannelStatusSchema,
  LarkChannelTargetSchema,
  type LarkChannelAuthorizedUser,
  type LarkChannelBot,
  type LarkChannelBotStatus,
  type LarkChannelConnectionStatus,
  type LarkChannelPendingPairing,
  type LarkChannelStatus,
  type LarkChannelSubstitute,
  type LarkChannelTarget,
} from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";
import { larkBotCredentialFingerprint } from "./lark-bot-permission-binding.js";
import {
  LarkAgentDockSettingsSchema,
  type LarkAgentDockSettings,
} from "@getpaseo/protocol/channel/lark/agent-dock-types";

const LARK_CHANNEL_STORE_VERSION = 5;
const LEGACY_LARK_CHANNEL_STORE_VERSION_V4 = 4;
const LEGACY_LARK_CHANNEL_STORE_VERSION_V3 = 3;
const LEGACY_DEFAULT_BOT_ID = "default";
const PROCESSED_EVENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PROCESSED_EVENTS_PER_BOT = 5_000;

const LegacyStoredLarkChannelConfigBaseSchema = z.object({
  ...LarkPromptSettingsShape,
  customPrompt: z.string().max(64000).optional(),
  enabled: z.boolean(),
  appId: z.string().nullable(),
  appSecret: z.string().nullable(),
  encryptKey: z.string().nullable(),
  verificationToken: z.string().nullable(),
  domain: LarkChannelDomainSchema,
  replyMode: LarkReplyModeSchema.optional(),
  replyMentionSender: z.boolean().optional(),
  answerEvaluationEnabled: z.boolean().optional(),
  answerCardActions: LarkAnswerCardActionsSchema.optional(),
  voiceMessageEnabled: z.boolean().optional(),
  progressMessagesEnabled: z.boolean().optional(),
  autoArchiveAgent: z.boolean().optional(),
  autoDeleteAgent: z.boolean().optional(),
  autoArchiveDays: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  agentDock: LarkAgentDockSettingsSchema.optional(),
  target: LarkChannelTargetSchema,
});

const StoredLarkChannelConfigSchema = LegacyStoredLarkChannelConfigBaseSchema.extend({
  substitute: LarkChannelSubstituteSchema,
  credentialRevision: z.string().uuid().optional(),
});

export type StoredLarkChannelConfig = z.infer<typeof StoredLarkChannelConfigSchema>;

const LarkChannelConversationSchema = z.object({
  chatId: z.string(),
  threadId: z.string(),
  rootMessageId: z.string().nullable(),
  userId: z.string(),
  agentId: z.string(),
  title: z.string(),
  createdAt: z.string(),
  lastInboundAt: z.string(),
  lastOutboundAt: z.string().nullable(),
});

export type LarkChannelConversation = z.infer<typeof LarkChannelConversationSchema>;

const LarkChannelProcessedEventSchema = z.object({
  key: z.string().min(1),
  processedAt: z.string(),
});

export type LarkChannelProcessedEvent = z.infer<typeof LarkChannelProcessedEventSchema>;

const StoredLarkChannelBotSchema = z.object({
  id: z.string().min(1),
  name: z.string().nullable(),
  config: StoredLarkChannelConfigSchema,
  authorizedUsers: z.array(LarkChannelAuthorizedUserSchema),
  pendingPairings: z.array(LarkChannelPendingPairingSchema),
  conversations: z.array(LarkChannelConversationSchema),
  processedEvents: z.array(LarkChannelProcessedEventSchema),
});

export type StoredLarkChannelBot = z.infer<typeof StoredLarkChannelBotSchema>;

const LarkChannelStorePayloadSchema = z.object({
  version: z.literal(LARK_CHANNEL_STORE_VERSION),
  activeBotId: z.string().nullable(),
  bots: z.array(StoredLarkChannelBotSchema),
});

export type LarkChannelStorePayload = z.infer<typeof LarkChannelStorePayloadSchema>;

const LegacyLarkChannelTargetSchema = z.object({
  kind: z.literal("agent"),
  agentId: z.string().nullable(),
});

const LegacyStoredLarkChannelConfigSchema = LegacyStoredLarkChannelConfigBaseSchema.extend({
  target: z.union([LarkChannelTargetSchema, LegacyLarkChannelTargetSchema]),
});

const LegacyLarkChannelConversationSchema = z.object({
  chatId: z.string(),
  userId: z.string(),
  agentId: z.string(),
  lastInboundAt: z.string(),
  lastOutboundAt: z.string().nullable(),
});

const LegacyStoredLarkChannelBotSchema = z.object({
  id: z.string().min(1),
  name: z.string().nullable().optional(),
  config: LegacyStoredLarkChannelConfigSchema,
  authorizedUsers: z.array(LarkChannelAuthorizedUserSchema),
  pendingPairings: z.array(LarkChannelPendingPairingSchema),
  conversations: z.array(
    z.union([LarkChannelConversationSchema, LegacyLarkChannelConversationSchema]),
  ),
});

const LegacyStoredLarkChannelBotV4Schema = LegacyStoredLarkChannelBotSchema.extend({
  processedEvents: z.array(LarkChannelProcessedEventSchema),
});

const LegacyLarkChannelStorePayloadV4Schema = z.object({
  version: z.literal(LEGACY_LARK_CHANNEL_STORE_VERSION_V4),
  activeBotId: z.string().nullable(),
  bots: z.array(LegacyStoredLarkChannelBotV4Schema),
});

const LegacyLarkChannelStorePayloadV3Schema = z.object({
  version: z.literal(LEGACY_LARK_CHANNEL_STORE_VERSION_V3),
  activeBotId: z.string().nullable().optional(),
  bots: z.array(LegacyStoredLarkChannelBotSchema),
});

const LegacyLarkChannelStorePayloadV2Schema = z.object({
  version: z.number(),
  config: LegacyStoredLarkChannelConfigSchema,
  authorizedUsers: z.array(LarkChannelAuthorizedUserSchema),
  pendingPairings: z.array(LarkChannelPendingPairingSchema),
  conversations: z.array(
    z.union([LarkChannelConversationSchema, LegacyLarkChannelConversationSchema]),
  ),
});

export interface LarkChannelRuntimeStatusInput {
  connectionStatus: LarkChannelConnectionStatus;
  error: string | null;
  bot: LarkChannelBot | null;
}

export interface LarkChannelStoreStatusInput {
  byBotId?: Map<string, LarkChannelRuntimeStatusInput>;
}

export interface ConfigureLarkChannelStoreInput {
  customPrompt?: string;
  includeCurrentMessage?: boolean;
  includeInvocationContext?: boolean;
  promptVariables?: LarkPromptVariable[];
  botId?: string;
  name?: string;
  createNew?: boolean;
  appId?: string;
  appSecret?: string;
  encryptKey?: string;
  verificationToken?: string;
  clearEncryptKey?: boolean;
  clearVerificationToken?: boolean;
  domain?: StoredLarkChannelConfig["domain"];
  replyMode?: LarkReplyMode;
  replyMentionSender?: boolean;
  answerEvaluationEnabled?: boolean;
  answerCardActions?: LarkAnswerCardAction[];
  voiceMessageEnabled?: boolean;
  progressMessagesEnabled?: boolean;
  autoArchiveAgent?: boolean;
  autoDeleteAgent?: boolean;
  autoArchiveDays?: number;
  agentDock?: LarkAgentDockSettings;
  target?: LarkChannelTarget;
  substitute?: LarkChannelSubstitute;
}

export interface UpsertLarkPendingPairingInput {
  openId: string | null;
  unionId: string | null;
  chatId: string;
  displayName: string;
  createdAt: string;
  expiresAt: string;
}

export interface RecordLarkThreadConversationInput {
  chatId: string;
  threadId: string;
  rootMessageId: string | null;
  userId: string;
  agentId: string;
  title: string;
  now: string;
}

function createDefaultTarget(): LarkChannelTarget {
  return {
    kind: "workspace",
    provider: null,
    model: null,
    cwd: null,
    workspaceId: null,
  };
}

function applyBotReplySettings(
  config: StoredLarkChannelConfig,
  input: ConfigureLarkChannelStoreInput,
): void {
  const autoArchiveAgent = input.autoArchiveAgent ?? config.autoArchiveAgent ?? false;
  const autoDeleteAgent = input.autoDeleteAgent ?? config.autoDeleteAgent ?? false;
  if (autoArchiveAgent && autoDeleteAgent) throw new Error("自动归档与自动删除只能选择一个");
  config.autoArchiveAgent = autoArchiveAgent;
  config.autoDeleteAgent = autoDeleteAgent;
  if (input.autoArchiveDays !== undefined) config.autoArchiveDays = input.autoArchiveDays;
  if (input.replyMode !== undefined) config.replyMode = input.replyMode;
  if (input.replyMentionSender !== undefined) config.replyMentionSender = input.replyMentionSender;
  if (input.answerEvaluationEnabled !== undefined)
    config.answerEvaluationEnabled = input.answerEvaluationEnabled;
  if (input.answerCardActions !== undefined)
    config.answerCardActions = parseLarkAnswerCardActions(input.answerCardActions);
  if (input.voiceMessageEnabled !== undefined)
    config.voiceMessageEnabled = input.voiceMessageEnabled;
  if (input.progressMessagesEnabled !== undefined)
    config.progressMessagesEnabled = input.progressMessagesEnabled;
  if (input.customPrompt !== undefined) config.customPrompt = input.customPrompt;
  if (input.includeCurrentMessage !== undefined)
    config.includeCurrentMessage = input.includeCurrentMessage;
  if (input.includeInvocationContext !== undefined)
    config.includeInvocationContext = input.includeInvocationContext;
  if (input.promptVariables !== undefined)
    config.promptVariables = LarkPromptSettingsShape.promptVariables.parse(input.promptVariables);
  if (input.agentDock !== undefined)
    config.agentDock = LarkAgentDockSettingsSchema.parse(input.agentDock);
}

function createDefaultConfig(): StoredLarkChannelConfig {
  return {
    enabled: false,
    appId: null,
    appSecret: null,
    encryptKey: null,
    verificationToken: null,
    domain: "feishu",
    replyMode: "thread",
    replyMentionSender: true,
    answerEvaluationEnabled: false,
    voiceMessageEnabled: false,
    progressMessagesEnabled: false,
    autoArchiveAgent: false,
    autoDeleteAgent: false,
    autoArchiveDays: 1,
    target: createDefaultTarget(),
    substitute: createDefaultSubstitute(),
  };
}

function createDefaultSubstitute(): LarkChannelSubstitute {
  return {
    enabled: false,
    openId: null,
    name: null,
  };
}

function createStoredBot(input: { id?: string; name?: string | null } = {}): StoredLarkChannelBot {
  return {
    id: input.id ?? randomUUID(),
    name: trimToNull(input.name),
    config: createDefaultConfig(),
    authorizedUsers: [],
    pendingPairings: [],
    conversations: [],
    processedEvents: [],
  };
}

function createDefaultPayload(): LarkChannelStorePayload {
  return {
    version: LARK_CHANNEL_STORE_VERSION,
    activeBotId: null,
    bots: [],
  };
}

function trimToNull(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function clonePayload(payload: LarkChannelStorePayload): LarkChannelStorePayload {
  return LarkChannelStorePayloadSchema.parse(JSON.parse(JSON.stringify(payload)));
}

function cloneBot(bot: StoredLarkChannelBot): StoredLarkChannelBot {
  return StoredLarkChannelBotSchema.parse(JSON.parse(JSON.stringify(bot)));
}

function sameLarkIdentity(
  user: { openId: string | null; unionId: string | null; chatId: string },
  other: { openId: string | null; unionId: string | null; chatId: string },
): boolean {
  if (user.openId && other.openId && user.openId === other.openId) {
    return true;
  }
  if (user.unionId && other.unionId && user.unionId === other.unionId) {
    return true;
  }
  return user.chatId === other.chatId;
}

function normalizeTarget(
  target: z.infer<typeof LegacyStoredLarkChannelConfigSchema>["target"],
): LarkChannelTarget {
  if (target.kind === "workspace" || target.kind === "assistant" || target.kind === "team") {
    return target;
  }
  return createDefaultTarget();
}

function normalizeConversation(
  conversation: z.infer<typeof LegacyLarkChannelStorePayloadV2Schema>["conversations"][number],
): LarkChannelConversation | null {
  if ("threadId" in conversation) {
    return conversation;
  }
  return null;
}

function normalizeSubstitute(
  substitute: LarkChannelSubstitute | null | undefined,
): LarkChannelSubstitute {
  if (!substitute) {
    return createDefaultSubstitute();
  }
  const openId = trimToNull(substitute.openId);
  if (substitute.enabled && !openId) {
    return createDefaultSubstitute();
  }
  return {
    enabled: substitute.enabled,
    openId,
    name: trimToNull(substitute.name),
  };
}

function normalizeBot(
  bot: z.infer<typeof LegacyStoredLarkChannelBotSchema>,
  processedEvents: LarkChannelProcessedEvent[] = [],
): StoredLarkChannelBot {
  const conversations = bot.conversations
    .map((conversation) => normalizeConversation(conversation))
    .filter((conversation): conversation is LarkChannelConversation => conversation !== null);
  return StoredLarkChannelBotSchema.parse({
    id: bot.id,
    name: trimToNull(bot.name),
    config: {
      ...bot.config,
      replyMode: bot.config.replyMode ?? "thread",
      replyMentionSender: bot.config.replyMentionSender !== false,
      answerEvaluationEnabled: bot.config.answerEvaluationEnabled === true,
      voiceMessageEnabled: bot.config.voiceMessageEnabled === true,
      progressMessagesEnabled: bot.config.progressMessagesEnabled === true,
      autoArchiveAgent: bot.config.autoArchiveAgent === true,
      autoDeleteAgent: bot.config.autoDeleteAgent === true,
      autoArchiveDays: bot.config.autoArchiveDays ?? 1,
      target: normalizeTarget(bot.config.target),
      substitute: createDefaultSubstitute(),
    },
    authorizedUsers: bot.authorizedUsers,
    pendingPairings: bot.pendingPairings,
    conversations,
    processedEvents,
  });
}

function normalizeActiveBotId(
  activeBotId: string | null | undefined,
  bots: StoredLarkChannelBot[],
): string | null {
  if (activeBotId && bots.some((bot) => bot.id === activeBotId)) {
    return activeBotId;
  }
  return bots[0]?.id ?? null;
}

function normalizePayload(raw: unknown): LarkChannelStorePayload {
  const parsedCurrent = LarkChannelStorePayloadSchema.safeParse(raw);
  if (parsedCurrent.success) {
    return parsedCurrent.data;
  }

  const parsedV4 = LegacyLarkChannelStorePayloadV4Schema.safeParse(raw);
  if (parsedV4.success) {
    const bots = parsedV4.data.bots.map((bot) => normalizeBot(bot, bot.processedEvents));
    return LarkChannelStorePayloadSchema.parse({
      version: LARK_CHANNEL_STORE_VERSION,
      activeBotId: normalizeActiveBotId(parsedV4.data.activeBotId, bots),
      bots,
    });
  }

  const parsedV3 = LegacyLarkChannelStorePayloadV3Schema.safeParse(raw);
  if (parsedV3.success) {
    const bots = parsedV3.data.bots.map((bot) => normalizeBot(bot));
    return LarkChannelStorePayloadSchema.parse({
      version: LARK_CHANNEL_STORE_VERSION,
      activeBotId: normalizeActiveBotId(parsedV3.data.activeBotId ?? null, bots),
      bots,
    });
  }

  const parsedV2 = LegacyLarkChannelStorePayloadV2Schema.parse(raw);
  const legacyBot = normalizeBot({
    id: LEGACY_DEFAULT_BOT_ID,
    name: null,
    config: parsedV2.config,
    authorizedUsers: parsedV2.authorizedUsers,
    pendingPairings: parsedV2.pendingPairings,
    conversations: parsedV2.conversations,
  });
  return LarkChannelStorePayloadSchema.parse({
    version: LARK_CHANNEL_STORE_VERSION,
    activeBotId: legacyBot.id,
    bots: [legacyBot],
  });
}

function getRuntimeForBot(
  bot: StoredLarkChannelBot,
  input: LarkChannelStoreStatusInput,
): LarkChannelRuntimeStatusInput {
  return (
    input.byBotId?.get(bot.id) ?? {
      connectionStatus: bot.config.enabled ? "idle" : "disabled",
      error: null,
      bot: null,
    }
  );
}

function buildBotStatus(
  bot: StoredLarkChannelBot,
  runtime: LarkChannelRuntimeStatusInput,
): LarkChannelBotStatus {
  return {
    id: bot.id,
    name: bot.name,
    customPrompt: bot.config.customPrompt,
    includeCurrentMessage: bot.config.includeCurrentMessage,
    includeInvocationContext: bot.config.includeInvocationContext,
    promptVariables: bot.config.promptVariables,
    enabled: bot.config.enabled,
    connectionStatus: runtime.connectionStatus,
    error: runtime.error,
    appId: bot.config.appId,
    hasAppSecret: Boolean(bot.config.appSecret),
    hasEncryptKey: Boolean(bot.config.encryptKey),
    hasVerificationToken: Boolean(bot.config.verificationToken),
    domain: bot.config.domain,
    replyMode: bot.config.replyMode ?? "thread",
    replyMentionSender: bot.config.replyMentionSender !== false,
    answerEvaluationEnabled: bot.config.answerEvaluationEnabled === true,
    answerCardActions: bot.config.answerCardActions,
    voiceMessageEnabled: bot.config.voiceMessageEnabled === true,
    progressMessagesEnabled: bot.config.progressMessagesEnabled === true,
    autoArchiveAgent: bot.config.autoArchiveAgent === true,
    autoDeleteAgent: bot.config.autoDeleteAgent === true,
    autoArchiveDays: bot.config.autoArchiveDays ?? 1,
    agentDock: bot.config.agentDock,
    target: bot.config.target,
    substitute: bot.config.substitute,
    bot: runtime.bot,
    pendingPairings: bot.pendingPairings,
    authorizedUsers: bot.authorizedUsers,
  };
}

function buildEmptyStatus(): Omit<LarkChannelStatus, "activeBotId" | "bots"> {
  return {
    enabled: false,
    connectionStatus: "disabled",
    error: null,
    appId: null,
    hasAppSecret: false,
    hasEncryptKey: false,
    hasVerificationToken: false,
    domain: "feishu",
    replyMode: "thread",
    replyMentionSender: true,
    answerEvaluationEnabled: false,
    voiceMessageEnabled: false,
    progressMessagesEnabled: false,
    autoArchiveAgent: false,
    autoDeleteAgent: false,
    autoArchiveDays: 1,
    target: createDefaultTarget(),
    substitute: createDefaultSubstitute(),
    bot: null,
    pendingPairings: [],
    authorizedUsers: [],
  };
}

export class LarkChannelStore {
  async initialize(): Promise<void> {
    return await this.operations.run(async () => {
      if (!this.loaded) await this.load();
    });
  }

  private readonly operations = new StoreOperations();
  static async open(options: {
    paseoHome: string;
    logger: pino.Logger;
  }): Promise<LarkChannelStore> {
    const store = new LarkChannelStore(options);
    await store.initialize();
    return store;
  }

  private readonly filePath: string;
  private readonly logger: pino.Logger;
  private loaded = false;
  private payload: LarkChannelStorePayload = createDefaultPayload();

  constructor(options: { paseoHome: string; logger: pino.Logger }) {
    this.filePath = path.join(options.paseoHome, "channels", "lark.json");
    this.logger = options.logger.child({ module: "lark-channel-store" });
  }

  getFilePath(): string {
    return this.filePath;
  }

  getPayload(): LarkChannelStorePayload {
    this.ensureLoaded();
    return clonePayload(this.payload);
  }

  getBots(): StoredLarkChannelBot[] {
    return this.getPayload().bots;
  }

  getBotRetentionSettings(botId: string) {
    this.ensureLoaded();
    const bot = this.payload.bots.find((entry) => entry.id === botId);
    if (!bot) return null;
    return {
      id: bot.id,
      target: { ...bot.config.target },
      autoArchiveAgent: bot.config.autoArchiveAgent === true,
      autoDeleteAgent: bot.config.autoDeleteAgent === true,
      autoArchiveDays: bot.config.autoArchiveDays ?? 1,
    };
  }

  getBot(botId?: string | null): StoredLarkChannelBot | null {
    this.ensureLoaded();
    const bot = this.resolveBot(this.payload, botId);
    return bot ? cloneBot(bot) : null;
  }

  getConfig(botId?: string | null): StoredLarkChannelConfig {
    return this.getBot(botId)?.config ?? createDefaultConfig();
  }

  getStatus(input: LarkChannelStoreStatusInput = {}): LarkChannelStatus {
    this.ensureLoaded();
    const bots = this.payload.bots.map((bot) => buildBotStatus(bot, getRuntimeForBot(bot, input)));
    const activeBotId = normalizeActiveBotId(this.payload.activeBotId, this.payload.bots);
    const activeStatus = bots.find((bot) => bot.id === activeBotId) ?? bots[0] ?? null;
    const base = activeStatus
      ? {
          enabled: activeStatus.enabled,
          connectionStatus: activeStatus.connectionStatus,
          error: activeStatus.error,
          appId: activeStatus.appId,
          hasAppSecret: activeStatus.hasAppSecret,
          hasEncryptKey: activeStatus.hasEncryptKey,
          hasVerificationToken: activeStatus.hasVerificationToken,
          domain: activeStatus.domain,
          replyMode: activeStatus.replyMode,
          replyMentionSender: activeStatus.replyMentionSender,
          answerEvaluationEnabled: activeStatus.answerEvaluationEnabled,
          answerCardActions: activeStatus.answerCardActions,
          voiceMessageEnabled: activeStatus.voiceMessageEnabled,
          progressMessagesEnabled: activeStatus.progressMessagesEnabled,
          autoArchiveAgent: activeStatus.autoArchiveAgent,
          autoDeleteAgent: activeStatus.autoDeleteAgent,
          autoArchiveDays: activeStatus.autoArchiveDays,
          agentDock: activeStatus.agentDock,
          target: activeStatus.target,
          substitute: activeStatus.substitute,
          bot: activeStatus.bot,
          pendingPairings: activeStatus.pendingPairings,
          authorizedUsers: activeStatus.authorizedUsers,
        }
      : buildEmptyStatus();
    return LarkChannelStatusSchema.parse({
      ...base,
      activeBotId,
      bots,
    });
  }

  async configure(
    input: ConfigureLarkChannelStoreInput,
    expectedCredentialFingerprint?: string,
  ): Promise<StoredLarkChannelBot> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const next: LarkChannelStorePayload = clonePayload(this.payload);
      const index = this.resolveConfigureIndex(next, input);
      const bot = next.bots[index]!;
      if (
        expectedCredentialFingerprint !== undefined &&
        larkBotCredentialFingerprint(bot.config) !== expectedCredentialFingerprint
      ) {
        throw new Error("飞书机器人凭证在权限核验期间已变化，请重新申请权限更新");
      }
      const previousCredential = {
        appId: bot.config.appId,
        appSecret: bot.config.appSecret,
        domain: bot.config.domain,
      };

      if (input.name !== undefined) {
        bot.name = trimToNull(input.name);
      }
      const appId = trimToNull(input.appId);
      if (appId) {
        bot.config.appId = appId;
      }
      const appSecret = trimToNull(input.appSecret);
      if (appSecret) {
        bot.config.appSecret = appSecret;
      }
      const encryptKey = trimToNull(input.encryptKey);
      if (encryptKey) {
        bot.config.encryptKey = encryptKey;
      } else if (input.clearEncryptKey) {
        bot.config.encryptKey = null;
      }
      const verificationToken = trimToNull(input.verificationToken);
      if (verificationToken) {
        bot.config.verificationToken = verificationToken;
      } else if (input.clearVerificationToken) {
        bot.config.verificationToken = null;
      }
      if (input.domain) {
        bot.config.domain = input.domain;
      }
      applyBotReplySettings(bot.config, input);
      if (
        previousCredential.appId !== bot.config.appId ||
        previousCredential.appSecret !== bot.config.appSecret ||
        previousCredential.domain !== bot.config.domain
      ) {
        bot.config.credentialRevision = randomUUID();
      }
      if (input.target) {
        bot.config.target = input.target;
      }
      if (input.substitute) {
        const substitute = normalizeSubstitute(input.substitute);
        if (input.substitute.enabled && !substitute.openId) {
          throw new Error("Substitute Open ID is required when substitute mode is enabled");
        }
        bot.config.substitute = substitute;
      }
      next.activeBotId = bot.id;
      await this.replaceAndPersist(next);
      return this.getBot(bot.id)!;
    });
  }

  async deleteBot(botId: string): Promise<boolean> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const next = clonePayload(this.payload);
      const remaining = next.bots.filter((bot) => bot.id !== botId);
      if (remaining.length === next.bots.length) {
        return false;
      }
      next.bots = remaining;
      next.activeBotId = normalizeActiveBotId(
        next.activeBotId === botId ? null : next.activeBotId,
        next.bots,
      );
      await this.replaceAndPersist(next);
      return true;
    });
  }

  async setEnabled(
    botId: string | null | undefined,
    enabled: boolean,
  ): Promise<StoredLarkChannelBot> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const next = clonePayload(this.payload);
      const index = this.requireBotIndex(next, botId);
      next.bots[index]!.config.enabled = enabled;
      next.activeBotId = next.bots[index]!.id;
      await this.replaceAndPersist(next);
      return this.getBot(next.activeBotId)!;
    });
  }

  async upsertPendingPairing(
    botId: string | null | undefined,
    input: UpsertLarkPendingPairingInput,
  ): Promise<LarkChannelPendingPairing> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const next = clonePayload(this.payload);
      const index = this.requireBotIndex(next, botId);
      const bot = next.bots[index]!;
      const existingIndex = bot.pendingPairings.findIndex((pairing) =>
        sameLarkIdentity(pairing, input),
      );
      const pairing: LarkChannelPendingPairing = {
        code:
          existingIndex >= 0 ? bot.pendingPairings[existingIndex]!.code : randomUUID().slice(0, 8),
        openId: input.openId,
        unionId: input.unionId,
        chatId: input.chatId,
        displayName: input.displayName,
        createdAt: input.createdAt,
        expiresAt: input.expiresAt,
      };
      if (existingIndex >= 0) {
        bot.pendingPairings[existingIndex] = pairing;
      } else {
        bot.pendingPairings.push(pairing);
      }
      await this.replaceAndPersist(next);
      return pairing;
    });
  }

  async approvePairing(
    botId: string | null | undefined,
    code: string,
    authorizedAt: string,
  ): Promise<LarkChannelAuthorizedUser | null> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const next = clonePayload(this.payload);
      const index = this.requireBotIndex(next, botId);
      const bot = next.bots[index]!;
      const pairingIndex = bot.pendingPairings.findIndex((pairing) => pairing.code === code);
      if (pairingIndex < 0) {
        return null;
      }
      const [pairing] = bot.pendingPairings.splice(pairingIndex, 1);
      const existingIndex = bot.authorizedUsers.findIndex((user) =>
        sameLarkIdentity(user, pairing),
      );
      const user: LarkChannelAuthorizedUser = {
        id: existingIndex >= 0 ? bot.authorizedUsers[existingIndex]!.id : randomUUID(),
        openId: pairing.openId,
        unionId: pairing.unionId,
        chatId: pairing.chatId,
        displayName: pairing.displayName,
        authorizedAt,
      };
      if (existingIndex >= 0) {
        bot.authorizedUsers[existingIndex] = user;
      } else {
        bot.authorizedUsers.push(user);
      }
      await this.replaceAndPersist(next);
      return user;
    });
  }

  async rejectPairing(botId: string | null | undefined, code: string): Promise<boolean> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const next = clonePayload(this.payload);
      const index = this.requireBotIndex(next, botId);
      const bot = next.bots[index]!;
      const remaining = bot.pendingPairings.filter((pairing) => pairing.code !== code);
      if (remaining.length === bot.pendingPairings.length) {
        return false;
      }
      bot.pendingPairings = remaining;
      await this.replaceAndPersist(next);
      return true;
    });
  }

  async revokeUser(botId: string | null | undefined, userId: string): Promise<boolean> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const next = clonePayload(this.payload);
      const index = this.requireBotIndex(next, botId);
      const bot = next.bots[index]!;
      const remaining = bot.authorizedUsers.filter((user) => user.id !== userId);
      if (remaining.length === bot.authorizedUsers.length) {
        return false;
      }
      bot.authorizedUsers = remaining;
      bot.conversations = bot.conversations.filter(
        (conversation) => conversation.userId !== userId,
      );
      await this.replaceAndPersist(next);
      return true;
    });
  }

  findAuthorizedUser(
    botId: string | null | undefined,
    input: {
      openId: string | null;
      unionId: string | null;
      chatId: string;
    },
  ): LarkChannelAuthorizedUser | null {
    this.ensureLoaded();
    const bot = this.resolveBot(this.payload, botId);
    return bot?.authorizedUsers.find((user) => sameLarkIdentity(user, input)) ?? null;
  }

  findAuthorizedUserByChat(
    botId: string | null | undefined,
    chatId: string,
  ): LarkChannelAuthorizedUser | null {
    this.ensureLoaded();
    const bot = this.resolveBot(this.payload, botId);
    return bot?.authorizedUsers.find((user) => user.chatId === chatId) ?? null;
  }

  findConversationByThread(
    botId: string | null | undefined,
    chatId: string,
    threadId: string,
  ): LarkChannelConversation | null {
    this.ensureLoaded();
    const bot = this.resolveBot(this.payload, botId);
    return (
      bot?.conversations.find(
        (conversation) => conversation.chatId === chatId && conversation.threadId === threadId,
      ) ?? null
    );
  }

  async claimIncomingEvent(
    botId: string | null | undefined,
    eventKey: string,
    processedAt: string,
  ): Promise<boolean> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const now = Date.parse(processedAt);
      if (!Number.isFinite(now)) {
        throw new Error("Invalid Lark event processedAt timestamp");
      }
      const next = clonePayload(this.payload);
      const botIndex = this.requireBotIndex(next, botId);
      const bot = next.bots[botIndex]!;
      const retentionCutoff = now - PROCESSED_EVENT_RETENTION_MS;
      const retainedEvents = bot.processedEvents.filter((event) => {
        const timestamp = Date.parse(event.processedAt);
        return Number.isFinite(timestamp) && timestamp > retentionCutoff;
      });
      const alreadyProcessed = retainedEvents.some((event) => event.key === eventKey);
      if (alreadyProcessed) {
        if (retainedEvents.length !== bot.processedEvents.length) {
          bot.processedEvents = retainedEvents;
          await this.replaceAndPersist(next);
        }
        return false;
      }

      retainedEvents.push({ key: eventKey, processedAt });
      retainedEvents.sort(
        (left, right) => Date.parse(left.processedAt) - Date.parse(right.processedAt),
      );
      bot.processedEvents = retainedEvents.slice(-MAX_PROCESSED_EVENTS_PER_BOT);
      await this.replaceAndPersist(next);
      return true;
    });
  }

  async recordThreadConversation(
    botId: string | null | undefined,
    input: RecordLarkThreadConversationInput,
  ): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const next = clonePayload(this.payload);
      const botIndex = this.requireBotIndex(next, botId);
      const bot = next.bots[botIndex]!;
      const index = bot.conversations.findIndex(
        (conversation) =>
          conversation.chatId === input.chatId && conversation.threadId === input.threadId,
      );
      const record: LarkChannelConversation = {
        chatId: input.chatId,
        threadId: input.threadId,
        rootMessageId: input.rootMessageId,
        userId: input.userId,
        agentId: input.agentId,
        title: input.title,
        createdAt: index >= 0 ? bot.conversations[index]!.createdAt : input.now,
        lastInboundAt: input.now,
        lastOutboundAt: index >= 0 ? bot.conversations[index]!.lastOutboundAt : null,
      };
      if (index >= 0) {
        bot.conversations[index] = record;
      } else {
        bot.conversations.push(record);
      }
      await this.replaceAndPersist(next);
    });
  }

  async markConversationOutbound(
    botId: string | null | undefined,
    agentId: string,
    chatId: string,
    threadId: string,
    outboundAt: string,
  ): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const next = clonePayload(this.payload);
      const botIndex = this.requireBotIndex(next, botId);
      const bot = next.bots[botIndex]!;
      const index = bot.conversations.findIndex(
        (conversation) =>
          conversation.agentId === agentId &&
          conversation.chatId === chatId &&
          conversation.threadId === threadId,
      );
      if (index < 0) {
        return;
      }
      bot.conversations[index] = {
        ...bot.conversations[index]!,
        lastOutboundAt: outboundAt,
      };
      await this.replaceAndPersist(next);
    });
  }

  async cleanupExpiredPairings(nowIso: string): Promise<boolean> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const now = Date.parse(nowIso);
      const next = clonePayload(this.payload);
      let changed = false;
      next.bots = next.bots.map((bot) => {
        const pendingPairings = bot.pendingPairings.filter(
          (pairing) => Date.parse(pairing.expiresAt) > now,
        );
        if (pendingPairings.length !== bot.pendingPairings.length) {
          changed = true;
        }
        return { ...bot, pendingPairings };
      });
      if (!changed) {
        return false;
      }
      await this.replaceAndPersist(next);
      return true;
    });
  }

  private resolveConfigureIndex(
    payload: LarkChannelStorePayload,
    input: ConfigureLarkChannelStoreInput,
  ): number {
    if (input.createNew) {
      payload.bots.push(createStoredBot({ name: input.name }));
      return payload.bots.length - 1;
    }
    if (input.botId) {
      const index = payload.bots.findIndex((bot) => bot.id === input.botId);
      if (index < 0) {
        throw new Error("Lark bot not found");
      }
      return index;
    }
    const activeIndex = this.findActiveBotIndex(payload);
    if (activeIndex >= 0) {
      return activeIndex;
    }
    payload.bots.push(createStoredBot({ name: input.name }));
    return payload.bots.length - 1;
  }

  private requireBotIndex(payload: LarkChannelStorePayload, botId?: string | null): number {
    if (botId) {
      const index = payload.bots.findIndex((bot) => bot.id === botId);
      if (index >= 0) {
        return index;
      }
      throw new Error("Lark bot not found");
    }
    const activeIndex = this.findActiveBotIndex(payload);
    if (activeIndex >= 0) {
      return activeIndex;
    }
    payload.bots.push(createStoredBot());
    payload.activeBotId = payload.bots[payload.bots.length - 1]!.id;
    return payload.bots.length - 1;
  }

  private findActiveBotIndex(payload: LarkChannelStorePayload): number {
    if (payload.activeBotId) {
      const activeIndex = payload.bots.findIndex((bot) => bot.id === payload.activeBotId);
      if (activeIndex >= 0) {
        return activeIndex;
      }
    }
    return payload.bots.length > 0 ? 0 : -1;
  }

  private resolveBot(
    payload: LarkChannelStorePayload,
    botId?: string | null,
  ): StoredLarkChannelBot | null {
    if (botId) {
      return payload.bots.find((bot) => bot.id === botId) ?? null;
    }
    const activeIndex = this.findActiveBotIndex(payload);
    return activeIndex >= 0 ? payload.bots[activeIndex]! : null;
  }

  private ensureLoaded(): void {
    this.operations.assertAvailable();
    if (!this.loaded)
      throw new Error("LarkChannelStore is not loaded; await LarkChannelStore.open()");
  }
  private async load(): Promise<void> {
    if (!(await pathExists(this.filePath))) {
      this.payload = createDefaultPayload();
      this.loaded = true;
      return;
    }
    await ensurePrivateFileAsync(this.filePath);
    const raw = await readFile(this.filePath, "utf8");
    try {
      this.payload = normalizePayload(JSON.parse(raw));
    } catch (error) {
      this.logger.error(
        { err: error, filePath: this.filePath },
        "Failed to parse Lark channel store",
      );
      throw error;
    }
    this.loaded = true;
  }

  private async replaceAndPersist(payload: LarkChannelStorePayload): Promise<void> {
    const activeBotId = normalizeActiveBotId(payload.activeBotId, payload.bots);
    const parsed = LarkChannelStorePayloadSchema.parse({ ...payload, activeBotId });
    await writePrivateFileAtomic(this.filePath, JSON.stringify(parsed, null, 2));
    this.payload = parsed;
    this.loaded = true;
  }
}

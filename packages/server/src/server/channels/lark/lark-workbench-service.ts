import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { z } from "zod";
import type {
  LarkWorkbenchAction,
  LarkWorkbenchAssistantBrief,
  LarkWorkbenchAssistantStatus,
  LarkWorkbenchConfig,
  LarkWorkbenchConversation,
  LarkWorkbenchConversationSettings,
  LarkWorkbenchHandoff,
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
  LarkWorkbenchResponse,
  LarkWorkbenchSendReceipt,
  LarkWorkbenchSourceScope,
  LarkWorkbenchSubMatter,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { LarkWorkbenchActionSchema } from "@getpaseo/protocol/channel/lark/workbench";
import type { LarkUserIdentityService } from "./user-session/service.js";
import type { LarkAvailableChat, LarkProtocolClientLike } from "./user-session/protocol/client.js";
import { personalErrorCode, safePersonalError, LarkUserError } from "./user-session/errors.js";
import { isIgnoredWorkbenchMessage, workbenchSenderType } from "./lark-workbench-rules.js";
import { personalCommandResources } from "./lark-user-command-source.js";
import { LarkWorkbenchStore, type LarkWorkbenchIngestEntry } from "./lark-workbench-store.js";
import { buildWorkbenchContacts } from "./lark-workbench-contacts.js";
import { effectiveWorkbenchRouting } from "@getpaseo/protocol/channel/lark/workbench-routing";
import { LarkWorkbenchProfiles } from "./lark-workbench-profiles.js";
import {
  MATTER_SUMMARY_MAX_CALLS,
  buildMatterSummaryPrompt,
  changedSummaryMessages,
  normalizeSubMatters,
  parseMatterSummaryModelOutput,
} from "./lark-workbench-matter-summary.js";
import {
  MATTER_SUMMARY_MAX_RADIUS,
  MATTER_SUMMARY_SURROUNDING,
  selectMatterSummaryContext,
} from "./lark-workbench-matters.js";
import {
  ASSISTANT_MAX_RELATED_MESSAGES,
  LARK_WORKBENCH_ASSISTANT_NAME,
  buildAssistantChatPrompt,
  buildAssistantContext,
  buildAssistantEnrichPrompt,
  buildAssistantOrganizePrompt,
  parseAssistantEnrichOutput,
  parseAssistantOrganizeOutput,
} from "./lark-workbench-assistant.js";

export interface WorkbenchAIInput extends LarkWorkbenchSourceScope {
  projectId: string;
  provider?: string | null;
  model?: string | null;
  modelScenarioId?: string | null;
  prompt: string;
  kind: "summary" | "reply" | "matter" | "handle" | "assistant";
  background?: boolean;
  messages: LarkWorkbenchMessage[];
  contextMessages?: LarkWorkbenchMessage[];
  assistantId?: string;
  assistantName?: string;
  awaitResult?: boolean;
  agentId?: string;
  onAgent: (agentId: string) => Promise<void>;
}
function sameWorkbenchRouting(
  left: { provider?: string | null; model?: string | null; modelScenarioId?: string | null },
  right: { provider?: string | null; model?: string | null; modelScenarioId?: string | null },
) {
  return (
    (left.provider ?? null) === (right.provider ?? null) &&
    (left.model ?? null) === (right.model ?? null) &&
    (left.modelScenarioId ?? null) === (right.modelScenarioId ?? null)
  );
}
const cursorSchema = z.object({
  accountId: z.string(),
  version: z.number(),
  chatId: z.string().optional(),
  threadId: z.string().optional(),
  token: z.string().optional(),
  processedChatIds: z.array(z.string().min(1)).optional(),
});
const MAX_WORKBENCH_RESOURCE_BYTES = 10 * 1024 * 1024;
const SYNC_REQUEST_TIMEOUT_MS = 60_000;
const SYNC_DIRECTORY_TIMEOUT_MS = 300_000;
const SYNC_DIRECTORY_CACHE_MS = 300_000;
const SYNC_CHAT_TIMEOUT_MS = 45_000;
const SYNC_CHATS_PER_BATCH = 5;
const WARM_SYNC_DEADLINE_MS = 1_800_000;
const WARM_CURSOR_RESUME_MAX_AGE_MS = 600_000;
const ASSISTANT_ORGANIZE_DEBOUNCE_MS = 20_000;

function imageMimeType(bytes: Uint8Array): string {
  const head = Buffer.from(bytes.subarray(0, 12)).toString("hex");
  if (head.startsWith("89504e47")) return "image/png";
  if (head.startsWith("ffd8ff")) return "image/jpeg";
  if (head.startsWith("47494638")) return "image/gif";
  if (head.startsWith("52494646") && head.slice(16, 24) === "57454250") return "image/webp";
  return "application/octet-stream";
}
function imageExtension(mimeType: string): string {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/gif") return "gif";
  if (mimeType === "image/webp") return "webp";
  return "bin";
}
async function readStreamBytes(stream: NodeJS.ReadableStream, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string | Uint8Array);
    total += buffer.length;
    if (total > limit) throw new LarkUserError("图片过大，无法在工作台展示。");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function matterReadThreadId(message: LarkWorkbenchMessage): string {
  const rawThreadId = typeof message.raw?.threadId === "string" ? message.raw.threadId.trim() : "";
  const threadId = (message.threadId ?? "").trim() || rawThreadId;
  if (!threadId) return "";
  // 网页协议里顶层消息也会带 threadId = 自身消息 ID，但没有 thread_entity；
  // 按话题已读会被网关以 no thread_entity 拒绝，应走会话级 maxPosition。
  if (threadId === message.messageId) return "";
  return threadId;
}

function matterReadGroups(
  messages: readonly LarkWorkbenchMessage[],
): Map<string, LarkWorkbenchMessage[]> {
  const groups = new Map<string, LarkWorkbenchMessage[]>();
  for (const message of messages) {
    if (!message.position || message.position <= 0) continue;
    const threadId = matterReadThreadId(message);
    const list = groups.get(threadId);
    if (list) list.push(message);
    else groups.set(threadId, [message]);
  }
  return groups;
}

export class LarkWorkbenchService {
  readonly store: LarkWorkbenchStore;
  private readonly profiles: LarkWorkbenchProfiles;
  private readonly chats = new Map<
    string,
    { expires: number; value: import("./user-session/protocol/proto.js").LarkChatInfo }
  >();
  private timer?: NodeJS.Timeout;
  private started = false;
  private stopped = false;
  private readonly summaryDebounceMs: number;
  private readonly organizeDebounceMs: number;
  private readonly organizeTimers = new Map<string, NodeJS.Timeout>();
  private readonly organizing = new Set<string>();
  private readonly organizeDirty = new Set<string>();
  private readonly organizeErrors = new Map<string, string>();
  private readonly directories = new Map<string, { expires: number; value: LarkAvailableChat[] }>();
  private readonly summaryTimers = new Map<string, NodeJS.Timeout>();
  private readonly summaryForce = new Set<string>();
  private readonly summaryQueued = new Map<string, boolean>();
  private readonly summaryInFlight = new Set<string>();
  private readonly pending = new Map<
    string,
    { fingerprint: string; operation: Promise<LarkWorkbenchResponse> }
  >();
  private readonly handoffs = new Map<
    string,
    { generation: string; handoff: LarkWorkbenchHandoff; receipt?: LarkWorkbenchSendReceipt }
  >();
  private readonly syncing = new Map<string, Promise<LarkWorkbenchResponse>>();
  private readonly warming = new Map<string, Promise<void>>();
  private readonly warmed = new Map<string, number>();
  private readonly warmRevision = new Map<string, number>();
  private readonly assistantQueues = new Map<string, Promise<void>>();
  private readonly membership = new Map<
    string,
    { expires: number; result: { memberIds: string[]; memberCount: number; complete: boolean } }
  >();
  constructor(
    home: string,
    private readonly options: {
      identity: LarkUserIdentityService;
      runAI: (input: WorkbenchAIInput) => Promise<{ agentId: string; summary?: string }>;
      bindConversation: (
        accountId: string,
        chatId: string,
        settings: LarkWorkbenchConversationSettings,
      ) => Promise<LarkWorkbenchConversationSettings>;
      tasks?: (accountId?: string) => NonNullable<LarkWorkbenchResponse["tasks"]>;
      clearMatterUnread?: (input: {
        accountId: string;
        chatIds: string[];
        agentIds: string[];
      }) => Promise<void> | void;
      assistant?: {
        ensure: (existingId: string | null | undefined) => Promise<{ id: string; name?: string }>;
      };
      matterSummaryDebounceMs?: number;
      assistantOrganizeDebounceMs?: number;
      logger?: Pick<import("pino").Logger, "warn">;
    },
  ) {
    this.store = new LarkWorkbenchStore(home);
    this.profiles = new LarkWorkbenchProfiles(this.store, options.identity);
    this.summaryDebounceMs = options.matterSummaryDebounceMs ?? 15_000;
    this.organizeDebounceMs = options.assistantOrganizeDebounceMs ?? ASSISTANT_ORGANIZE_DEBOUNCE_MS;
  }
  async initialize() {
    await this.store.initialize();
    this.options.identity.runtime.observeWorkbench(async (input) => {
      if (!this.store.config(input.accountId).enabled || this.stopped) return;
      await this.ingest(
        input.accountId,
        input.version,
        input.message,
        input.source === "realtime" ? "realtime" : "history",
      );
    });
  }
  // oxlint-disable-next-line complexity -- Directory failures must preserve the message while keeping membership coverage explicit.
  private async prepareIngest(
    accountId: string,
    version: number,
    message: import("./user-session/protocol/proto.js").LarkIncomingMessage,
    source: "history" | "realtime",
  ): Promise<LarkWorkbenchIngestEntry> {
    const { account, client } = this.options.identity.runtime.requireConnection(accountId, version);
    let lookup: import("./user-session/protocol/client.js").LarkProtocolLookup | undefined;
    let directoryError: string | null = "群成员未完整读取，成员规则未执行。";
    const chatKey = JSON.stringify([accountId, version, message.chatId]);
    const cachedChat = this.chats.get(chatKey);
    const cachedSender = this.profiles.cached(accountId, version, message.fromId);
    const previous = this.store.conversations(accountId).find((c) => c.chatId === message.chatId);
    let counterpartId: string | undefined;
    if (message.chatType === 1)
      counterpartId =
        message.fromId && message.fromId !== account.userId
          ? message.fromId
          : previous?.counterpartId;
    const cachedCounterpart =
      counterpartId && counterpartId !== account.userId && counterpartId !== message.fromId
        ? this.profiles.cached(accountId, version, counterpartId)
        : undefined;
    const missingChat = !cachedChat || cachedChat.expires <= Date.now();
    const lookupUserIds = [
      ...(!cachedSender ? [message.fromId] : []),
      ...(counterpartId &&
      counterpartId !== account.userId &&
      counterpartId !== message.fromId &&
      !cachedCounterpart
        ? [counterpartId]
        : []),
    ];
    try {
      if (missingChat || lookupUserIds.length)
        lookup = await client.lookup?.(missingChat ? [message.chatId] : [], lookupUserIds);
    } catch (error) {
      directoryError = safePersonalError(error);
    }
    this.options.identity.runtime.requireConnection(accountId, version);
    const chat =
      lookup?.chats.get(message.chatId) ??
      (cachedChat && cachedChat.expires > Date.now() ? cachedChat.value : undefined);
    const sender = lookup?.chatters.get(message.fromId);
    const lookedUpCounterpart = counterpartId ? lookup?.chatters.get(counterpartId) : undefined;
    const counterpart =
      lookedUpCounterpart ??
      cachedCounterpart ??
      (counterpartId === message.fromId ? cachedSender : undefined);
    const senderChatterType =
      sender?.type ?? this.profiles.cachedChatterType(accountId, version, message.fromId);
    if (chat) this.chats.set(chatKey, { expires: Date.now() + 60000, value: chat });
    const seedProfiles: import("./user-session/protocol/proto.js").LarkChatterInfo[] = [];
    if (sender) seedProfiles.push(sender);
    if (lookedUpCounterpart && lookedUpCounterpart.id !== sender?.id)
      seedProfiles.push(lookedUpCounterpart);
    if (seedProfiles.length) {
      try {
        await this.profiles.seed(accountId, version, seedProfiles);
      } catch {
        /* Optional profile cache writes must not discard a source message. */
      }
    }
    let members: { memberIds: string[]; memberCount: number; complete: boolean } | undefined;
    if (message.chatType !== 1 && client.listChatMembers) {
      const key = JSON.stringify([accountId, version, message.chatId]);
      const cached = this.membership.get(key);
      try {
        members =
          cached && cached.expires > Date.now()
            ? cached.result
            : await client.listChatMembers(message.chatId);
        this.options.identity.runtime.requireConnection(accountId, version);
        if (!members.complete || (chat?.memberCount && members.memberCount !== chat.memberCount))
          throw new LarkUserError("群成员人数已变化或未完整读取，请重试；成员规则未执行。");
        this.membership.set(key, { expires: Date.now() + 60000, result: members });
        directoryError = null;
      } catch (error) {
        members = undefined;
        this.membership.delete(key);
        directoryError = safePersonalError(error);
      }
    }
    this.options.identity.runtime.requireConnection(accountId, version);
    const directoryMemberCount =
      chat?.memberCount && chat.memberCount > 0 ? chat.memberCount : undefined;
    const privateName = message.chatType === 1 ? counterpart?.name.trim() : undefined;
    const privateAvatar = message.chatType === 1 ? counterpart?.avatarUrl : undefined;
    return {
      conversation: {
        accountId,
        chatId: message.chatId,
        chatType: message.chatType === 1 ? "private" : "group",
        name: chat?.name.trim() || privateName || previous?.name || message.chatId,
        avatarUrl: chat?.avatarUrl || privateAvatar || previous?.avatarUrl,
        counterpartId,
        memberCount: members?.memberCount ?? directoryMemberCount ?? previous?.memberCount,
        memberIds: members?.memberIds,
        membersComplete: members?.complete ?? message.chatType === 1,
        directoryError: message.chatType === 1 ? null : directoryError,
      },
      input: {
        accountId,
        accountVersion: version,
        userId: account.userId,
        source,
        message: {
          ...message,
          raw: {
            ...message.raw,
            ...(senderChatterType !== undefined ? { senderChatterType } : {}),
            ...(sender?.name ? { senderName: sender.name } : {}),
            ...(sender?.avatarUrl || cachedSender?.avatarUrl
              ? { senderAvatarUrl: sender?.avatarUrl || cachedSender?.avatarUrl }
              : {}),
            ...(!sender?.name && cachedSender?.name ? { senderName: cachedSender.name } : {}),
          },
        },
      },
    };
  }
  private async ingest(
    accountId: string,
    version: number,
    message: import("./user-session/protocol/proto.js").LarkIncomingMessage,
    source: "history" | "realtime",
  ) {
    if (isIgnoredWorkbenchMessage(this.store.config(accountId), message)) return undefined;
    const entry = await this.prepareIngest(accountId, version, message, source);
    const stored = (await this.store.ingestBatch([entry]))[0];
    if (stored && this.started && !this.stopped) {
      this.scheduleMatterSummary(accountId, stored.chatId);
      if (this.assistantDigestStale(accountId)) this.scheduleAssistantOrganize(accountId);
    }
    return stored;
  }
  start() {
    clearInterval(this.timer);
    this.stopped = false;
    this.started = true;
    const warm = () => {
      for (const config of this.store.configs())
        if (config.enabled) void this.warmAccount(config.accountId);
    };
    warm();
    for (const matter of this.store.mattersAwaitingSummary(undefined, true))
      if (this.store.config(matter.accountId).enabled)
        this.scheduleMatterSummary(matter.accountId, matter.chatId, 0);
    for (const config of this.store.configs())
      if (config.enabled && this.options.assistant && this.assistantDigestStale(config.accountId))
        this.scheduleAssistantOrganize(config.accountId);
    this.timer = setInterval(warm, 60000);
    this.timer.unref();
  }
  private resumableWarmCursor(accountId: string): string | undefined {
    const stored = this.store.syncStatus(accountId);
    if (stored?.state !== "partial" || !stored.cursor || stored.chatId || stored.threadId)
      return undefined;
    const updatedAt = stored.updatedAt ? Date.parse(stored.updatedAt) : Number.NaN;
    if (!Number.isFinite(updatedAt) || Date.now() - updatedAt > WARM_CURSOR_RESUME_MAX_AGE_MS)
      return undefined;
    return stored.cursor;
  }

  private async warmAccount(accountId: string) {
    if (this.warming.has(accountId)) return;
    const operation = (async () => {
      const revision = this.warmRevision.get(accountId) ?? 0;
      let version: number;
      try {
        version = this.enabled(accountId).account.version;
      } catch {
        return;
      }
      if (this.warmed.get(accountId) === version) return;
      let cursor = this.resumableWarmCursor(accountId);
      const deadline = Date.now() + WARM_SYNC_DEADLINE_MS;
      do {
        if (
          this.stopped ||
          Date.now() >= deadline ||
          revision !== (this.warmRevision.get(accountId) ?? 0)
        )
          return;
        const response = await this.manage("warm", { op: "sync", accountId, cursor });
        if (response.error) return;
        cursor = response.cursor ?? undefined;
      } while (cursor);
      this.options.identity.runtime.requireConnection(accountId, version);
      if (revision === (this.warmRevision.get(accountId) ?? 0) && this.allowsProcessing(accountId))
        this.warmed.set(accountId, version);
    })().catch(() => undefined);
    this.warming.set(accountId, operation);
    try {
      await operation;
    } finally {
      this.warming.delete(accountId);
    }
  }
  stop() {
    this.stopped = true;
    this.started = false;
    clearInterval(this.timer);
    for (const timer of this.summaryTimers.values()) clearTimeout(timer);
    this.summaryTimers.clear();
    this.summaryForce.clear();
    this.summaryQueued.clear();
    for (const timer of this.organizeTimers.values()) clearTimeout(timer);
    this.organizeTimers.clear();
    this.organizeDirty.clear();
    this.organizeErrors.clear();
  }
  private summaryKey(accountId: string, chatId: string) {
    return JSON.stringify([accountId, chatId]);
  }
  private summaryBindingKey(
    accountId: string,
    chatId: string,
    projectId: string,
    selection: { provider?: string | null; model?: string | null; modelScenarioId?: string | null },
  ) {
    return JSON.stringify([
      "matter-summary",
      accountId,
      chatId,
      projectId,
      selection.provider ?? "",
      selection.model ?? "",
      selection.modelScenarioId ?? "",
    ]);
  }
  private schedulePendingMatterSummaries(accountId: string, includeFailures = true) {
    if (!this.started || this.stopped) return;
    for (const matter of this.store.mattersAwaitingSummary(accountId, includeFailures))
      this.scheduleMatterSummary(matter.accountId, matter.chatId, 0);
  }
  private scheduleMatterSummary(
    accountId: string,
    chatId: string,
    delay = this.summaryDebounceMs,
    force = false,
  ) {
    if (!this.started || this.stopped) return;
    const key = this.summaryKey(accountId, chatId);
    if (force) this.summaryForce.add(key);
    if (this.summaryInFlight.has(key)) {
      this.summaryQueued.set(key, (this.summaryQueued.get(key) ?? false) || force);
      return;
    }
    const current = this.summaryTimers.get(key);
    if (current) clearTimeout(current);
    const timer = setTimeout(() => {
      this.summaryTimers.delete(key);
      const forceRun = this.summaryForce.has(key);
      this.summaryForce.delete(key);
      void this.runMatterSummary(accountId, chatId, forceRun);
    }, delay);
    timer.unref();
    this.summaryTimers.set(key, timer);
  }
  private async runMatterSummary(accountId: string, chatId: string, force: boolean) {
    const key = this.summaryKey(accountId, chatId);
    if (this.summaryInFlight.has(key)) {
      this.summaryQueued.set(key, (this.summaryQueued.get(key) ?? false) || force);
      return;
    }
    if (!this.started || this.stopped || !this.allowsProcessing(accountId)) return;
    this.summaryInFlight.add(key);
    try {
      await this.updateMatterSummary(accountId, chatId, force);
    } catch {
      /* updateMatterSummary records user-visible failures on the matter. */
    } finally {
      this.summaryInFlight.delete(key);
      const queued = this.summaryQueued.get(key);
      if (queued !== undefined) {
        this.summaryQueued.delete(key);
        if (this.started && !this.stopped) this.scheduleMatterSummary(accountId, chatId, 0, queued);
      }
    }
  }
  private rescheduleChangedMatter(accountId: string, chatId: string, revision: number) {
    const latest = this.store.matterByChat(accountId, chatId);
    if (latest && latest.summaryRevision !== revision && this.started && !this.stopped)
      this.scheduleMatterSummary(accountId, chatId, 0);
  }
  // oxlint-disable-next-line complexity -- Incremental summaries coordinate context expansion, stale revisions and persisted failure states.
  private async updateMatterSummary(accountId: string, chatId: string, force: boolean) {
    const matter = this.store.matterByChat(accountId, chatId);
    if (!matter) return;
    const revision = matter.summaryRevision;
    let bindingKey: string | undefined;
    try {
      const { account } = this.enabled(accountId);
      const marked = await this.store.updateMatterSummary({
        accountId,
        chatId,
        expectedRevision: revision,
        patch: { summaryStatus: "updating", summaryError: null },
      });
      if (!marked) {
        this.rescheduleChangedMatter(accountId, chatId, revision);
        return;
      }
      const config = this.store.config(accountId);
      const settings = this.store
        .conversations(accountId)
        .find((conversation) => conversation.chatId === chatId)?.settings;
      const routing = effectiveWorkbenchRouting({
        config,
        conversation: settings,
        matter: matter.settings,
        task: "summary",
      });
      const { projectId, provider, model, modelScenarioId } = routing;
      if (!projectId) {
        await this.store.updateMatterSummary({
          accountId,
          chatId,
          expectedRevision: revision,
          patch: {
            summaryStatus: "unconfigured",
            summaryError: "运行 AI 前请先选择可用的 Project。",
          },
        });
        return;
      }
      const summaryBindingKey = this.summaryBindingKey(accountId, chatId, projectId, {
        provider,
        model,
        modelScenarioId,
      });
      bindingKey = summaryBindingKey;
      const messages = this.store.matterMessages(accountId, chatId);
      let before = MATTER_SUMMARY_SURROUNDING;
      let after = MATTER_SUMMARY_SURROUNDING;
      let context = selectMatterSummaryContext(messages, { before, after });
      let pendingMessages = changedSummaryMessages(context.messages, matter, { force });
      if (!force && !pendingMessages.length && matter.summary) {
        await this.store.updateMatterSummary({
          accountId,
          chatId,
          expectedRevision: revision,
          patch: {
            summaryStatus: "ready",
            summaryError: null,
            summarySourceMessageIds: context.sourceMessageIds,
            summaryContextDigests: context.digests,
            summaryUpdatedAt: matter.summaryUpdatedAt ?? new Date().toISOString(),
          },
        });
        return;
      }
      const sentIds = new Set(pendingMessages.map((message) => message.messageId));
      let parsed: ReturnType<typeof parseMatterSummaryModelOutput> | undefined;
      for (let round = 0; round < MATTER_SUMMARY_MAX_CALLS; round++) {
        const mustFinalize = round === MATTER_SUMMARY_MAX_CALLS - 1;
        const response = await this.options.runAI({
          accountId,
          chatId,
          projectId,
          provider,
          model,
          modelScenarioId,
          messageIds: context.sourceMessageIds,
          prompt: buildMatterSummaryPrompt({
            matter,
            messages: pendingMessages,
            context,
            round,
            mustFinalize,
          }),
          kind: "matter",
          background: config.matterSummaryBackground !== false,
          awaitResult: true,
          messages: [],
          agentId: this.store.binding(summaryBindingKey),
          onAgent: async (agentId) => {
            this.options.identity.runtime.requireConnection(accountId, account.version);
            await this.store.bind(summaryBindingKey, agentId);
          },
        });
        const output = response.summary?.trim();
        if (!output) throw new LarkUserError("总结模型未返回结果。");
        parsed = parseMatterSummaryModelOutput(output);
        if (parsed.kind === "need_context" && !mustFinalize) {
          const nextBefore = Math.max(
            before,
            Math.min(MATTER_SUMMARY_MAX_RADIUS, parsed.before ?? before),
          );
          const nextAfter = Math.max(
            after,
            Math.min(MATTER_SUMMARY_MAX_RADIUS, parsed.after ?? after),
          );
          if (nextBefore === before && nextAfter === after)
            throw new LarkUserError(
              "总结模型请求更多上下文，但已达到扩展上限，请检查事项上下文后重试。",
            );
          const expanded = selectMatterSummaryContext(messages, {
            before: nextBefore,
            after: nextAfter,
          });
          pendingMessages = expanded.messages.filter((message) => !sentIds.has(message.messageId));
          if (!pendingMessages.length)
            throw new LarkUserError("总结模型需要更多上下文，但没有新增可提供的消息。");
          for (const message of pendingMessages) sentIds.add(message.messageId);
          before = nextBefore;
          after = nextAfter;
          context = expanded;
          continue;
        }
        if (parsed.kind === "need_context")
          throw new LarkUserError("总结模型请求更多上下文，但已达到扩展上限。");
        break;
      }
      if (!parsed || parsed.kind !== "final")
        throw new LarkUserError("总结模型未返回最终结果，请重试。");
      const now = new Date().toISOString();
      const subMatters = normalizeSubMatters(parsed.subMatters, matter, now);
      const applied = await this.store.updateMatterSummary({
        accountId,
        chatId,
        expectedRevision: revision,
        patch: {
          summary: parsed.summary,
          summaryStatus: "ready",
          summaryError: null,
          summaryUpdatedAt: now,
          summarySourceMessageIds: context.sourceMessageIds,
          summaryContextDigests: context.digests,
          subMatters,
        },
      });
      if (!applied) this.rescheduleChangedMatter(accountId, chatId, revision);
      else this.scheduleAssistantOrganize(accountId);
    } catch (error) {
      const message = safePersonalError(error);
      if (message.includes("飞书工作台已停用")) return;
      if (bindingKey && /AI 会话已删除|AI 会话不可用/u.test(message))
        await this.store.unbind(bindingKey).catch(() => undefined);
      const status = /Project|模型配置|Provider/u.test(message) ? "unconfigured" : "error";
      const applied = await this.store
        .updateMatterSummary({
          accountId,
          chatId,
          expectedRevision: revision,
          patch: { summaryStatus: status, summaryError: message },
        })
        .catch(() => false);
      if (!applied) this.rescheduleChangedMatter(accountId, chatId, revision);
    }
  }
  private async markMatterRead(
    accountId: string,
    matters: readonly LarkWorkbenchMatter[],
  ): Promise<void> {
    let client: LarkProtocolClientLike;
    try {
      client = this.options.identity.runtime.requireConnection(accountId).client;
    } catch (error) {
      this.options.logger?.warn(
        { err: error, accountId },
        "工作台同步飞书已读失败：个人账号连接不可用",
      );
      return;
    }
    if (!client.markRead) return;
    for (const matter of matters) {
      const groups = matterReadGroups(this.store.matterMessages(accountId, matter.chatId));
      for (const [threadId, messages] of groups) {
        const maxPosition = Math.max(...messages.map((message) => message.position ?? 0));
        if (maxPosition <= 0) continue;
        const messageIds = messages
          .filter((message) => !message.outbound)
          .map((message) => message.messageId);
        try {
          await client.markRead({
            chatId: matter.chatId,
            ...(messageIds.length ? { messageIds } : {}),
            ...(threadId ? { threadId, threadMaxPosition: maxPosition } : { maxPosition }),
          });
        } catch (error) {
          this.options.logger?.warn(
            { err: error, accountId, chatId: matter.chatId, threadId: threadId || undefined },
            "工作台同步飞书已读失败",
          );
        }
      }
    }
  }
  private async clearMatterUnread(
    accountId: string,
    matters: readonly { chatId: string }[],
  ): Promise<void> {
    const clear = this.options.clearMatterUnread;
    if (!clear) return;
    const chatIds = [...new Set(matters.map((matter) => matter.chatId))];
    const agentIds = new Set(
      chatIds.flatMap((chatId) => this.store.boundAgentIds(accountId, chatId)),
    );
    for (const task of this.options.tasks?.(accountId) ?? []) {
      if (task.accountId === accountId && chatIds.includes(task.chatId) && task.agentId)
        agentIds.add(task.agentId);
    }
    try {
      await clear({ accountId, chatIds, agentIds: [...agentIds] });
    } catch (error) {
      this.options.logger?.warn(
        { err: error, accountId, chatIds },
        "飞书工作台事项完成清理未读失败",
      );
    }
  }
  allowsProcessing(accountId: string) {
    return this.store.config(accountId).enabled && !this.stopped;
  }
  private enabled(accountId: string) {
    if (!this.allowsProcessing(accountId)) throw new LarkUserError("飞书工作台已停用。");
    return this.options.identity.runtime.requireConnection(accountId);
  }
  async manage(requestId: string, input: LarkWorkbenchAction): Promise<LarkWorkbenchResponse> {
    const result = await this.manageResult(requestId, input);
    if (input.op === "list" || input.op === "messages" || input.op === "matters") {
      const accounts = input.accountId
        ? [input.accountId]
        : this.options.identity.store
            .snapshot()
            .accounts.map((a) => a.id)
            .slice(0, 5);
      result.profiles = [];
      for (const accountId of accounts) {
        const ownerId = this.options.identity.store.account(accountId)?.userId;
        const messages = (result.messages ?? []).filter((m) => m.accountId === accountId);
        const matters = (result.matters ?? []).filter((m) => m.accountId === accountId);
        const pageChatIds = new Set([
          ...messages.map((m) => m.chatId),
          ...matters.map((m) => m.chatId),
        ]);
        const conversations =
          input.op === "list"
            ? (result.conversations ?? [])
            : this.store.conversations(accountId).filter((c) => pageChatIds.has(c.chatId));
        const counterpartIds = conversations
          .filter(
            (c) =>
              c.accountId === accountId &&
              c.chatType === "private" &&
              ownerId &&
              c.counterpartId &&
              c.counterpartId !== ownerId,
          )
          .map((c) => c.counterpartId!);
        const config = this.store.config(accountId);
        const ids = [
          ...(config.watchedUserIds ?? []),
          ...(config.contactUserIds ?? []),
          ...(config.watchedBotIds ?? []),
          ...(config.blockedBotIds ?? []),
          ...(config.contactBotIds ?? []),
          ...messages.map((m) => m.senderId),
          ...counterpartIds,
        ];
        for (const matter of matters) {
          ids.push(...matter.senderIds);
          if (matter.previewSenderId) ids.push(matter.previewSenderId);
        }
        result.profiles.push(...(await this.profiles.resolve(accountId, ids)));
      }
      if (input.op === "list") result.contacts = this.contactsFor(accounts);
    }
    return { ...result, tasks: this.options.tasks?.(input.accountId) };
  }
  private contactsFor(accounts: readonly string[]) {
    return accounts.flatMap((accountId) => {
      const account = this.options.identity.store.account(accountId);
      return buildWorkbenchContacts({
        accountId,
        selfUserId: account?.userId,
        config: this.store.config(accountId),
        conversations: this.store.conversations(accountId),
        profiles: this.store.profileSummaries(accountId, account?.version),
      });
    });
  }
  private async manageResult(
    requestId: string,
    input: LarkWorkbenchAction,
  ): Promise<LarkWorkbenchResponse> {
    try {
      const action = LarkWorkbenchActionSchema.parse(input);
      if (action.op === "send") {
        const key = JSON.stringify([action.accountId, action.clientRequestId]);
        const fingerprint = JSON.stringify([
          action.chatId,
          action.threadId ?? "",
          action.text ?? "",
          action.mentions ?? [],
          (action.images ?? []).map((image) => [
            image.fileName ?? "",
            image.mimeType ?? "",
            createHash("sha256").update(image.dataBase64).digest("hex"),
          ]),
        ]);
        const current = this.pending.get(key);
        // Join only identical requests; mismatched keys must be rejected even while in flight.
        if (current) {
          if (current.fingerprint !== fingerprint)
            throw new LarkUserError("发送幂等 ID 已用于其他内容或目标，禁止重复使用。");
          const result = await current.operation;
          return { ...result, requestId };
        }
        const operation = this.execute(requestId, action);
        this.pending.set(key, { fingerprint, operation });
        try {
          return await operation;
        } finally {
          if (this.pending.get(key)?.operation === operation) this.pending.delete(key);
        }
      }
      return await this.execute(requestId, action);
    } catch (error) {
      this.logPersonalError("飞书工作台操作失败", error, {
        op: input.op,
        accountId: input.accountId,
      });
      return { requestId, error: safePersonalError(error) };
    }
  }
  private logPersonalError(message: string, error: unknown, context: Record<string, unknown>) {
    if (error instanceof LarkUserError) return;
    this.options.logger?.warn(
      {
        ...context,
        errorCode: personalErrorCode(error),
        errorName: error instanceof Error ? error.name : typeof error,
      },
      message,
    );
  }
  // oxlint-disable-next-line complexity -- Dispatch the single typed manage API without splitting account authority checks across handlers.
  private async execute(
    requestId: string,
    action: LarkWorkbenchAction,
  ): Promise<LarkWorkbenchResponse> {
    const result: LarkWorkbenchResponse = { requestId, error: null };
    switch (action.op) {
      case "profile":
        result.profile = await this.profiles.detail(action.accountId, action.userId);
        return result;
      case "list": {
        const accounts = this.options.identity.store
          .snapshot()
          .accounts.filter((a) => !action.accountId || a.id === action.accountId);
        result.configs = accounts.map((a) => this.store.config(a.id));
        result.conversations = this.store.conversations(action.accountId);
        if (action.accountId) {
          result.sync = this.store.syncStatus(action.accountId);
          const status = this.assistantStatus(action.accountId);
          result.assistantStatus = status;
          if (status.digest) result.assistantDigest = status.digest;
        }
        return result;
      }
      case "configure": {
        if (!this.options.identity.store.account(action.accountId))
          throw new LarkUserError("个人账号不存在。");
        if (action.config.enabled)
          this.options.identity.runtime.requireConnection(action.accountId);
        const previousConfig = this.store.config(action.accountId);
        let assistantPatch: Partial<LarkWorkbenchConfig> = {};
        const requestedAssistantId =
          action.config.assistantId !== undefined
            ? action.config.assistantId
            : previousConfig.assistantId;
        if (this.options.assistant) {
          const needsEnsure =
            action.config.assistantEnabled === true ||
            action.config.assistantId !== undefined ||
            !previousConfig.assistantId ||
            previousConfig.assistantEnabled !== true;
          if (needsEnsure) {
            const assistant = await this.options.assistant.ensure(requestedAssistantId ?? null);
            if (assistant.id !== requestedAssistantId)
              assistantPatch = { assistantId: assistant.id };
          }
        }
        await this.store.configure({
          ...action.config,
          assistantEnabled: true,
          ...assistantPatch,
          accountId: action.accountId,
        });
        const nextConfig = this.store.config(action.accountId);
        if (
          (previousConfig.matterSummaryBackground !== false) !==
          (nextConfig.matterSummaryBackground !== false)
        ) {
          await this.store.unbindMatterSummary(action.accountId);
        }
        const conversations = this.store.conversations(action.accountId);
        for (const matter of this.store.mattersForAccount(action.accountId)) {
          if (matter.completed) continue;
          const conversation = conversations.find(
            (entry) => entry.chatId === matter.chatId,
          )?.settings;
          const before = effectiveWorkbenchRouting({
            config: previousConfig,
            conversation,
            matter: matter.settings,
            task: "summary",
          });
          const after = effectiveWorkbenchRouting({
            config: nextConfig,
            conversation,
            matter: matter.settings,
            task: "summary",
          });
          if (before.projectId === after.projectId && sameWorkbenchRouting(before, after)) continue;
          await this.store.updateMatterSummary({
            accountId: action.accountId,
            chatId: matter.chatId,
            patch: {
              summaryStatus: "pending",
              summaryError: null,
              summaryContextDigests: undefined,
            },
          });
          this.scheduleMatterSummary(action.accountId, matter.chatId, 0, true);
        }
        if (action.config.enabled !== undefined) {
          this.warmed.delete(action.accountId);
          this.warmRevision.set(
            action.accountId,
            (this.warmRevision.get(action.accountId) ?? 0) + 1,
          );
          if (this.timer && action.config.enabled)
            void (this.warming.get(action.accountId) ?? Promise.resolve()).then(() =>
              this.warmAccount(action.accountId),
            );
        }
        for (const conversation of conversations) {
          if (conversation.settings?.substitute)
            await this.options.bindConversation(
              action.accountId,
              conversation.chatId,
              conversation.settings,
            );
        }
        result.configs = this.store.configs(action.accountId);
        this.schedulePendingMatterSummaries(action.accountId);
        if (this.assistantDigestStale(action.accountId))
          this.scheduleAssistantOrganize(action.accountId);
        return result;
      }
      case "messages": {
        if (!this.options.identity.store.account(action.accountId))
          throw new LarkUserError("个人账号不存在。");
        Object.assign(result, this.store.messages(action));
        result.sync = this.store.syncStatus(action.accountId);
        return result;
      }
      case "matters": {
        if (!this.options.identity.store.account(action.accountId))
          throw new LarkUserError("个人账号不存在。");
        Object.assign(result, this.store.matters(action));
        result.sync = this.store.syncStatus(action.accountId);
        return result;
      }
      case "meetings": {
        if (!this.options.identity.store.account(action.accountId))
          throw new LarkUserError("个人账号不存在。");
        Object.assign(result, this.store.meetings(action));
        result.sync = this.store.syncStatus(action.accountId);
        return result;
      }
      case "complete_meeting": {
        if (!this.options.identity.store.account(action.accountId))
          throw new LarkUserError("个人账号不存在。");
        await this.store.completeMeeting(action.accountId, action.meetingIds, action.completed);
        Object.assign(result, this.store.meetings({ op: "meetings", accountId: action.accountId }));
        result.sync = this.store.syncStatus(action.accountId);
        return result;
      }
      case "complete": {
        if (!this.options.identity.store.account(action.accountId))
          throw new LarkUserError("个人账号不存在。");
        await this.store.complete(action.accountId, action.messageIds, action.completed);
        Object.assign(result, this.store.messages({ op: "messages", accountId: action.accountId }));
        return result;
      }
      case "complete_matter": {
        if (!this.options.identity.store.account(action.accountId))
          throw new LarkUserError("个人账号不存在。");
        const completedMatters = action.completed
          ? action.matterIds.flatMap((id) => {
              const matter = this.store.matter(action.accountId, id);
              return matter ? [matter] : [];
            })
          : [];
        await this.store.completeMatter(action.accountId, action.matterIds, action.completed);
        if (completedMatters.length) {
          await this.clearMatterUnread(action.accountId, completedMatters);
          await this.markMatterRead(action.accountId, completedMatters);
        }
        Object.assign(result, this.store.matters({ op: "matters", accountId: action.accountId }));
        return result;
      }
      case "refresh_matter": {
        this.enabled(action.accountId);
        const matter = this.store.matter(action.accountId, action.matterId);
        if (!matter) throw new LarkUserError("事项不存在。");
        await this.store.updateMatterSummary({
          accountId: action.accountId,
          chatId: matter.chatId,
          patch: { summaryStatus: "pending", summaryError: null },
        });
        this.scheduleMatterSummary(action.accountId, matter.chatId, 0, true);
        Object.assign(result, this.store.matters({ op: "matters", accountId: action.accountId }));
        result.sync = this.store.syncStatus(action.accountId);
        return result;
      }
      case "context":
        return this.contextMessages(requestId, action);
      case "sync":
        return this.sync(requestId, action);
      case "send":
        return this.send(requestId, action);
      case "conversation": {
        this.enabled(action.accountId);
        const existing = this.store
          .conversations(action.accountId)
          .find((c) => c.chatId === action.chatId);
        const requested = { ...existing?.settings, ...action.settings };
        const settings = {
          ...requested,
          ...(await this.options.bindConversation(action.accountId, action.chatId, requested)),
        };
        await this.store.conversation({
          accountId: action.accountId,
          chatId: action.chatId,
          chatType: existing?.chatType ?? "group",
          name: existing?.name ?? action.chatId,
          settings,
        });
        result.conversations = this.store.conversations(action.accountId);
        const config = this.store.config(action.accountId);
        const previousSummary = effectiveWorkbenchRouting({
          config,
          conversation: existing?.settings,
          task: "summary",
        });
        const nextSummary = effectiveWorkbenchRouting({
          config,
          conversation: settings,
          task: "summary",
        });
        if (
          previousSummary.projectId !== nextSummary.projectId ||
          !sameWorkbenchRouting(previousSummary, nextSummary)
        ) {
          const matter = this.store.matterByChat(action.accountId, action.chatId);
          if (matter)
            await this.store.updateMatterSummary({
              accountId: action.accountId,
              chatId: action.chatId,
              patch: {
                summaryStatus: "pending",
                summaryError: null,
                summaryContextDigests: undefined,
              },
            });
          this.scheduleMatterSummary(action.accountId, action.chatId, 0, true);
        } else {
          this.scheduleMatterSummary(action.accountId, action.chatId, 0);
        }
        return result;
      }
      case "ai": {
        const { account } = this.enabled(action.accountId);
        const config = this.store.config(action.accountId);
        const settings = this.store
          .conversations(action.accountId)
          .find((c) => c.chatId === action.chatId)?.settings;
        const matter = action.matterId
          ? this.store.matter(action.accountId, action.matterId)
          : undefined;
        if (action.matterId) {
          if (!matter) throw new LarkUserError("事项不存在。");
          if (matter.chatId !== action.chatId) throw new LarkUserError("事项不属于当前会话。");
        }
        const routing = effectiveWorkbenchRouting({
          config,
          conversation: settings,
          matter: matter?.settings,
          task: "ai",
        });
        const projectId = routing.projectId;
        if (!projectId) throw new LarkUserError("运行 AI 前请先选择可用的 Project。");
        const messages = this.store
          .messages({
            op: "messages",
            accountId: action.accountId,
            chatId: action.chatId,
            threadId: action.threadId,
            filter: "messages",
            limit: 500,
          })
          .messages.filter((m) =>
            action.threadId
              ? m.threadId === action.threadId ||
                m.rootId === action.threadId ||
                m.messageId === action.threadId
              : !m.threadId && !m.rootId,
          )
          .toReversed();
        const scope: LarkWorkbenchSourceScope = {
          accountId: action.accountId,
          chatId: action.chatId,
          threadId: action.threadId,
          messageIds: messages.map((m) => m.messageId),
        };
        const { provider, model, modelScenarioId } = routing;
        const key = JSON.stringify([
          action.accountId,
          action.chatId,
          action.threadId ?? "",
          ...(action.matterId ? ["matter", action.matterId] : []),
          projectId,
          provider,
          model,
          modelScenarioId,
        ]);
        const ai = await this.options.runAI({
          ...scope,
          projectId,
          provider,
          model,
          modelScenarioId,
          kind: action.kind,
          messages,
          agentId: action.agentId ?? this.store.binding(key),
          prompt:
            action.prompt ??
            "Summarize the facts, open questions and suggested next actions. Cite source message IDs. Do not send messages.",
          onAgent: async (agentId) => {
            this.options.identity.runtime.requireConnection(action.accountId, account.version);
            await this.store.bind(key, agentId);
          },
        });
        this.options.identity.runtime.requireConnection(action.accountId, account.version);
        await this.store.bind(key, ai.agentId);
        return { ...result, ...ai, sourceScope: scope };
      }
      case "image": {
        const { client } = this.enabled(action.accountId);
        const message = this.store.message(action.accountId, action.messageId);
        if (message) {
          if (message.deleted) throw new LarkUserError("原消息不存在或已撤回。");
          if (!message.images?.some((image) => image.key === action.key))
            throw new LarkUserError("图片不属于该消息。");
        } else {
          const source = client.messagesByIds
            ? (await client.messagesByIds([action.messageId])).find(
                (entry) => entry.messageId === action.messageId,
              )
            : undefined;
          if (!source || source.raw.status === 2 || source.raw.isDeleted === true)
            throw new LarkUserError("原消息不存在或已撤回。");
          const images = personalCommandResources(source).filter(
            (resource) => resource.type === "image",
          );
          if (!images.some((image) => image.key === action.key))
            throw new LarkUserError("图片不属于该消息。");
        }
        if (!client.downloadResource)
          throw new LarkUserError("当前个人连接不支持图片读取，请重新连接账号。");
        const stream = await client.downloadResource({
          messageId: action.messageId,
          key: action.key,
          type: "image",
          signal: AbortSignal.timeout(SYNC_REQUEST_TIMEOUT_MS),
        });
        const bytes = await readStreamBytes(stream, MAX_WORKBENCH_RESOURCE_BYTES);
        if (!bytes.length) throw new LarkUserError("图片内容为空，无法展示。");
        result.resource = {
          mimeType: imageMimeType(bytes),
          dataBase64: bytes.toString("base64"),
        };
        return result;
      }
      case "handle_matter":
        return this.handleMatter(requestId, action);
      case "handoff":
        return this.handoff(requestId, action);
      case "matter_settings": {
        this.enabled(action.accountId);
        const matter = this.store.matter(action.accountId, action.matterId);
        if (!matter) throw new LarkUserError("事项不存在。");
        const previous = matter.settings ?? {};
        const settings = { ...previous, ...action.settings };
        await this.store.updateMatterSettings(action.accountId, action.matterId, settings);
        const summaryChanged =
          (previous.summaryProjectId ?? null) !== (settings.summaryProjectId ?? null) ||
          (previous.summaryProvider ?? null) !== (settings.summaryProvider ?? null) ||
          (previous.summaryModel ?? null) !== (settings.summaryModel ?? null) ||
          (previous.summaryModelScenarioId ?? null) !== (settings.summaryModelScenarioId ?? null);
        if (summaryChanged) {
          await this.store.updateMatterSummary({
            accountId: action.accountId,
            chatId: matter.chatId,
            patch: {
              summaryStatus: "pending",
              summaryError: null,
              summaryContextDigests: undefined,
            },
          });
          this.scheduleMatterSummary(action.accountId, matter.chatId, 0, true);
        }
        Object.assign(result, this.store.matters({ op: "matters", accountId: action.accountId }));
        result.sync = this.store.syncStatus(action.accountId);
        return result;
      }
      case "assistant":
        return this.assistantAction(requestId, action);
    }
  }
  // oxlint-disable-next-line complexity -- Position resolution, thread routing and transient display filtering belong to one read-only browse path.
  private async contextMessages(
    requestId: string,
    action: Extract<LarkWorkbenchAction, { op: "context" }>,
  ): Promise<LarkWorkbenchResponse> {
    const { account, client } = this.enabled(action.accountId);
    const stored = this.store.message(action.accountId, action.messageId);
    if (stored && stored.chatId !== action.chatId) throw new LarkUserError("消息不属于当前会话。");
    const storedThreadReply = Boolean(
      stored?.threadId && stored.rootId && stored.messageId !== stored.rootId,
    );
    const storedPositionValid =
      stored?.position !== undefined &&
      Number.isInteger(stored.position) &&
      (storedThreadReply ? stored.position >= 0 : stored.position > 0);
    let remote: import("./user-session/protocol/proto.js").LarkIncomingMessage | undefined;
    if (!storedPositionValid) {
      if (!client.messagesByIds)
        throw new LarkUserError("当前个人连接不支持按消息位置读取上下文。");
      remote = (await client.messagesByIds([action.messageId])).find(
        (message) => message.messageId === action.messageId,
      );
      if (!remote) throw new LarkUserError("未读取到该消息位置，请稍后重试。");
      if (remote.chatId && remote.chatId !== action.chatId)
        throw new LarkUserError("消息不属于当前会话。");
      if (stored && Number.isInteger(remote.position))
        await this.store.updateMessagePosition(action.accountId, action.messageId, remote.position);
    }
    const threadId = stored?.threadId || remote?.threadId || undefined;
    const rootId = stored?.rootId || remote?.rootId || undefined;
    const threadReply = stored
      ? storedThreadReply
      : Boolean(threadId && rootId && action.messageId !== rootId);
    const position = storedPositionValid ? stored!.position! : remote!.position;
    if (
      position === undefined ||
      !Number.isInteger(position) ||
      position < 0 ||
      (!threadReply && position === 0)
    )
      throw new LarkUserError("消息位置尚未同步，请读取此会话历史后重试。");
    const limit = Math.min(100, Math.max(1, action.limit ?? 50));
    const signal = AbortSignal.timeout(SYNC_REQUEST_TIMEOUT_MS * 2);
    let fetched: import("./user-session/protocol/proto.js").LarkIncomingMessage[];
    if (threadReply) {
      if (!threadId) throw new LarkUserError("话题消息缺少话题标识。");
      if (action.direction === "older") {
        if (!client.threadHistory)
          throw new LarkUserError("当前个人连接不支持按位置读取话题消息。");
        fetched = await client.threadHistory(action.chatId, threadId, position - 1, limit, signal);
      } else {
        if (!client.threadHistoryAfter)
          throw new LarkUserError("当前个人连接不支持按位置读取话题消息。");
        fetched = await client.threadHistoryAfter(action.chatId, threadId, position, limit, signal);
      }
    } else if (action.direction === "older") {
      if (!client.history) throw new LarkUserError("当前个人连接不支持按位置读取消息。");
      fetched = await client.history(action.chatId, position - 1, limit, signal);
    } else {
      if (!client.historyAfter) throw new LarkUserError("当前个人连接不支持按位置读取消息。");
      fetched = await client.historyAfter(action.chatId, position, limit, signal);
    }
    this.options.identity.runtime.requireConnection(action.accountId, account.version);
    const config = this.store.config(action.accountId);
    const unique = new Map<
      string,
      import("./user-session/protocol/proto.js").LarkIncomingMessage
    >();
    for (const message of fetched) {
      if (message.messageId === action.messageId) continue;
      if (message.chatId && message.chatId !== action.chatId) continue;
      if (threadReply && message.threadId && threadId && message.threadId !== threadId) continue;
      if (!threadReply && isIgnoredWorkbenchMessage(config, message)) continue;
      unique.set(message.messageId, message);
    }
    const incoming = [...unique.values()];
    const conversation = this.store
      .conversations(action.accountId)
      .find((entry) => entry.chatId === action.chatId);
    const senderIds = [...new Set(incoming.map((message) => message.fromId).filter(Boolean))];
    const named = new Map<string, { name?: string; avatarUrl?: string }>();
    const missing: string[] = [];
    for (const id of senderIds) {
      const cached = this.profiles.cached(action.accountId, account.version, id);
      if (cached) named.set(id, { name: cached.name, avatarUrl: cached.avatarUrl });
      else missing.push(id);
    }
    if (missing.length && client.lookup) {
      try {
        const lookup = await client.lookup([], missing);
        const chatters = [...lookup.chatters.values()];
        for (const chatter of chatters)
          named.set(chatter.id, { name: chatter.name, avatarUrl: chatter.avatarUrl });
        if (chatters.length)
          await this.profiles
            .seed(action.accountId, account.version, chatters)
            .catch(() => undefined);
      } catch {
        /* Display falls back to stored sender names when directory lookup fails. */
      }
      this.options.identity.runtime.requireConnection(action.accountId, account.version);
    }
    const messages = incoming
      .map((message): LarkWorkbenchMessage => {
        const existing = this.store.message(action.accountId, message.messageId);
        if (existing) return existing;
        return this.contextMessage({
          accountId: action.accountId,
          accountVersion: account.version,
          userId: account.userId,
          chatId: action.chatId,
          chatName: conversation?.name,
          threadId,
          rootId,
          sender: named.get(message.fromId),
          message,
        });
      })
      .sort(
        (left, right) =>
          left.createTime - right.createTime ||
          (left.position ?? 0) - (right.position ?? 0) ||
          left.id.localeCompare(right.id),
      );
    return { requestId, error: null, messages, hasMore: fetched.length >= limit };
  }
  private contextMessage(input: {
    accountId: string;
    accountVersion: number;
    userId: string;
    chatId: string;
    chatName?: string;
    threadId?: string;
    rootId?: string;
    sender?: { name?: string; avatarUrl?: string };
    message: import("./user-session/protocol/proto.js").LarkIncomingMessage;
  }): LarkWorkbenchMessage {
    const { message } = input;
    const images = personalCommandResources(message)
      .filter((resource) => resource.type === "image")
      .map((resource) =>
        resource.url ? { key: resource.key, url: resource.url } : { key: resource.key },
      );
    const rawName = typeof message.raw.senderName === "string" ? message.raw.senderName : "";
    const rawAvatar =
      typeof message.raw.senderAvatarUrl === "string" ? message.raw.senderAvatarUrl : "";
    const value: LarkWorkbenchMessage = {
      id: createHash("sha256")
        .update(JSON.stringify([input.accountId, message.messageId]))
        .digest("hex"),
      accountId: input.accountId,
      accountVersion: input.accountVersion,
      messageId: message.messageId,
      chatId: input.chatId,
      chatType: message.chatType === 1 ? "private" : "group",
      senderId: message.fromId,
      senderType: workbenchSenderType(message.raw),
      content: message.content,
      createTime:
        message.createTime > 0 && message.createTime < 1e12
          ? message.createTime * 1000
          : message.createTime,
      position: message.position,
      outbound: message.fromId === input.userId,
      source: "history",
      categories: [],
      completed: false,
      deleted: message.raw.status === 2 || message.raw.isDeleted === true,
    };
    if (input.chatName) value.chatName = input.chatName;
    const messageThreadId = message.threadId || input.threadId;
    if (messageThreadId) value.threadId = messageThreadId;
    const messageRootId = message.rootId || input.rootId;
    if (messageRootId) value.rootId = messageRootId;
    const senderName = input.sender?.name || rawName;
    if (senderName) value.senderName = senderName;
    const senderAvatarUrl = input.sender?.avatarUrl || rawAvatar;
    if (senderAvatarUrl) value.senderAvatarUrl = senderAvatarUrl;
    if (images.length) value.images = images;
    return value;
  }
  private matterHandoffKey(accountId: string, matterId: string) {
    return `${accountId}\u0000${matterId}`;
  }
  private handoff(
    requestId: string,
    action: Extract<LarkWorkbenchAction, { op: "handoff" }>,
  ): LarkWorkbenchResponse {
    if (!this.options.identity.store.account(action.accountId))
      throw new LarkUserError("个人账号不存在。");
    const job = this.handoffs.get(this.matterHandoffKey(action.accountId, action.matterId));
    if (!job) throw new LarkUserError("AI 处理任务已失效，请重新委派 AI 处理。");
    return {
      requestId,
      error: null,
      agentId: job.handoff.agentId,
      handoff: job.handoff,
      ...(job.receipt ? { receipt: job.receipt } : {}),
    };
  }
  private assistantBindingKey(
    accountId: string,
    routing: {
      projectId?: string | null;
      provider?: string | null;
      model?: string | null;
      modelScenarioId?: string | null;
    },
  ) {
    return JSON.stringify([
      "lark-workbench-assistant",
      accountId,
      routing.projectId ?? null,
      routing.provider ?? null,
      routing.model ?? null,
      routing.modelScenarioId ?? null,
    ]);
  }
  private assistantDigestStale(accountId: string) {
    const digest = this.store.assistantDigest(accountId);
    if (!digest) return this.store.assistantMessages(accountId).length > 0;
    const generatedAt = Date.parse(digest.generatedAt);
    if (!Number.isFinite(generatedAt)) return true;
    const latest = Math.max(
      0,
      ...this.store.assistantMessages(accountId).map((message) => message.createTime),
    );
    return latest > generatedAt;
  }
  private async ensureAssistantId(accountId: string): Promise<string | null> {
    const config = this.store.config(accountId);
    if (config.assistantId) return config.assistantId;
    if (!this.options.assistant) return null;
    const assistant = await this.options.assistant.ensure(config.assistantId ?? null);
    await this.store.configure({ accountId, assistantId: assistant.id, assistantEnabled: true });
    return assistant.id;
  }
  private scheduleAssistantOrganize(accountId: string, delay = this.organizeDebounceMs) {
    if (!this.started || this.stopped || !this.options.assistant) return;
    if (!this.store.config(accountId).enabled) return;
    const existing = this.organizeTimers.get(accountId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.organizeTimers.delete(accountId);
      void this.runAutoOrganize(accountId);
    }, delay);
    timer.unref();
    this.organizeTimers.set(accountId, timer);
  }
  private async runAutoOrganize(accountId: string) {
    if (this.organizing.has(accountId)) {
      this.organizeDirty.add(accountId);
      return;
    }
    if (!this.started || this.stopped || !this.options.assistant) return;
    if (!this.store.config(accountId).enabled) return;
    this.organizing.add(accountId);
    try {
      await this.organizeAssistant(accountId);
      this.organizeErrors.delete(accountId);
    } catch (error) {
      const message = safePersonalError(error);
      if (!message.includes("飞书工作台已停用")) this.organizeErrors.set(accountId, message);
    } finally {
      this.organizing.delete(accountId);
      if (this.organizeDirty.delete(accountId)) this.scheduleAssistantOrganize(accountId, 0);
    }
  }
  private async organizeAssistant(accountId: string) {
    const { account } = this.enabled(accountId);
    const assistantId = await this.ensureAssistantId(accountId);
    if (!assistantId) throw new LarkUserError("飞书助理尚未初始化，请重新保存工作台设置。");
    if (!this.options.assistant) throw new LarkUserError("当前主机暂不支持飞书助理，请升级主机。");
    const config = this.store.config(accountId);
    const routing = effectiveWorkbenchRouting({ config, task: "ai" });
    if (!routing.projectId) throw new LarkUserError("运行 AI 助理前请先选择可用的 Project。");
    const messages = this.store.assistantMessages(accountId);
    const matters = this.store.assistantMatters(accountId);
    const context = buildAssistantContext({ accountId, messages, matters });
    const generatedAt = new Date().toISOString();
    const ai = await this.runAssistant({
      accountId,
      accountVersion: account.version,
      config,
      assistantId,
      prompt: buildAssistantOrganizePrompt(context.context),
      messages: context.includedMessages,
    });
    const digest = parseAssistantOrganizeOutput(
      ai.summary ?? "",
      {
        messageIds: context.knownMessageIds,
        matterIds: context.knownMatterIds,
        chatIds: context.knownChatIds,
      },
      {
        accountId,
        generatedAt,
        sourceMessageCount: context.sourceMessageCount,
        truncated: context.truncated,
      },
    );
    await this.store.saveAssistantDigest(digest);
    return { agentId: ai.agentId, digest };
  }
  private assistantStatus(accountId: string): LarkWorkbenchAssistantStatus {
    const config = this.store.config(accountId);
    const routing = effectiveWorkbenchRouting({ config, task: "ai" });
    const agentId = routing.projectId
      ? this.store.binding(this.assistantBindingKey(accountId, routing))
      : undefined;
    const digest = this.store.assistantDigest(accountId);
    const organizing = this.organizing.has(accountId);
    const organizeError = this.organizeErrors.get(accountId) ?? null;
    return {
      enabled: true,
      ...(config.assistantId ? { assistantId: config.assistantId } : {}),
      ...(agentId ? { agentId } : {}),
      ...(organizing ? { organizing: true } : {}),
      ...(organizeError ? { organizeError } : {}),
      ...(digest ? { digest } : {}),
    };
  }
  private runAssistantSerial<T>(accountId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.assistantQueues.get(accountId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.assistantQueues.set(accountId, tail);
    void tail.then(() => {
      if (this.assistantQueues.get(accountId) === tail) this.assistantQueues.delete(accountId);
      return undefined;
    });
    return next;
  }
  private async runAssistant(input: {
    accountId: string;
    accountVersion: number;
    config: LarkWorkbenchConfig;
    assistantId: string;
    prompt: string;
    messages: LarkWorkbenchMessage[];
  }): Promise<{ agentId: string; summary?: string }> {
    const routing = effectiveWorkbenchRouting({ config: input.config, task: "ai" });
    const projectId = routing.projectId;
    if (!projectId) throw new LarkUserError("运行 AI 助理前请先选择可用的 Project。");
    const key = this.assistantBindingKey(input.accountId, { ...routing, projectId });
    const chatId = `assistant:${input.accountId}`;
    return this.runAssistantSerial(input.accountId, async () => {
      const result = await this.options.runAI({
        accountId: input.accountId,
        chatId,
        projectId,
        provider: routing.provider,
        model: routing.model,
        modelScenarioId: routing.modelScenarioId,
        kind: "assistant",
        messages: input.messages,
        awaitResult: true,
        agentId: this.store.binding(key),
        assistantId: input.assistantId,
        assistantName: LARK_WORKBENCH_ASSISTANT_NAME,
        prompt: input.prompt,
        messageIds: input.messages.map((message) => message.messageId),
        onAgent: async (agentId) => {
          this.options.identity.runtime.requireConnection(input.accountId, input.accountVersion);
          await this.store.bind(key, agentId);
        },
      });
      this.options.identity.runtime.requireConnection(input.accountId, input.accountVersion);
      await this.store.bind(key, result.agentId);
      return result;
    });
  }
  private async assistantAction(
    requestId: string,
    action: Extract<LarkWorkbenchAction, { op: "assistant" }>,
  ): Promise<LarkWorkbenchResponse> {
    if (!this.options.identity.store.account(action.accountId))
      throw new LarkUserError("个人账号不存在。");
    if (action.action === "status") {
      const status = this.assistantStatus(action.accountId);
      return {
        requestId,
        error: null,
        assistantStatus: status,
        ...(status.digest ? { assistantDigest: status.digest } : {}),
      };
    }
    const { account } = this.enabled(action.accountId);
    if (!this.options.assistant) throw new LarkUserError("当前主机暂不支持飞书助理，请升级主机。");
    if (action.action === "organize") {
      const organized = await this.organizeAssistant(action.accountId);
      this.organizeErrors.delete(action.accountId);
      const status = this.assistantStatus(action.accountId);
      return {
        requestId,
        error: null,
        agentId: organized.agentId,
        assistantDigest: organized.digest,
        assistantStatus: status,
      };
    }
    const config = this.store.config(action.accountId);
    const routing = effectiveWorkbenchRouting({ config, task: "ai" });
    if (!routing.projectId) throw new LarkUserError("运行 AI 助理前请先选择可用的 Project。");
    const assistantId = await this.ensureAssistantId(action.accountId);
    if (!assistantId) throw new LarkUserError("飞书助理尚未初始化，请重新保存工作台设置。");
    const messages = this.store.assistantMessages(action.accountId);
    const matters = this.store.assistantMatters(action.accountId);
    const question =
      action.prompt?.trim() || "请基于当前飞书消息和事项，总结我现在需要关注的事项和建议的下一步。";
    const context = buildAssistantContext({
      accountId: action.accountId,
      messages,
      matters,
    });
    const ai = await this.runAssistant({
      accountId: action.accountId,
      accountVersion: account.version,
      config: this.store.config(action.accountId),
      assistantId,
      prompt: buildAssistantChatPrompt(question, context.context),
      messages: context.includedMessages,
    });
    const sourceScope: LarkWorkbenchSourceScope = {
      accountId: action.accountId,
      chatId: `assistant:${action.accountId}`,
      messageIds: context.includedMessages.map((message) => message.messageId),
    };
    return {
      requestId,
      error: null,
      agentId: ai.agentId,
      summary: ai.summary ?? "",
      sourceScope,
      assistantStatus: this.assistantStatus(action.accountId),
    };
  }
  private async enrichMatterContext(input: {
    accountId: string;
    accountVersion: number;
    config: LarkWorkbenchConfig;
    matter: LarkWorkbenchMatter;
    subMatters: readonly LarkWorkbenchSubMatter[];
    instruction?: string;
  }): Promise<{ brief: LarkWorkbenchAssistantBrief; relatedMessages: LarkWorkbenchMessage[] }> {
    if (!this.options.assistant)
      return {
        brief: { status: "error", error: "当前主机暂不支持飞书助理，请升级主机。" },
        relatedMessages: [],
      };
    try {
      const assistantId = await this.ensureAssistantId(input.accountId);
      if (!assistantId)
        return {
          brief: { status: "error", error: "飞书助理尚未初始化，请重新保存工作台设置。" },
          relatedMessages: [],
        };
      const allMessages = this.store.assistantMessages(input.accountId);
      const allMatters = this.store.assistantMatters(input.accountId);
      const targetIds = new Set(input.matter.messageIds);
      const matterMessages = allMessages
        .filter((message) => targetIds.has(message.messageId) && !message.deleted)
        .sort(
          (left, right) => left.createTime - right.createTime || left.id.localeCompare(right.id),
        )
        .slice(-80);
      const participantIds = new Set([
        ...input.matter.senderIds,
        ...matterMessages.map((message) => message.senderId),
      ]);
      const relatedPool = allMessages
        .filter(
          (message) =>
            !message.deleted &&
            !targetIds.has(message.messageId) &&
            (message.chatId === input.matter.chatId || participantIds.has(message.senderId)),
        )
        .sort(
          (left, right) => right.createTime - left.createTime || right.id.localeCompare(left.id),
        )
        .slice(0, 40);
      const otherMatters = allMatters.filter(
        (matter) => matter.id !== input.matter.id && !matter.completed,
      );
      const { prompt, knownMessageIds, knownMatterIds } = buildAssistantEnrichPrompt({
        accountId: input.accountId,
        matter: input.matter,
        subMatters: input.subMatters,
        matterMessages,
        relatedMessages: relatedPool,
        otherMatters,
        instruction: input.instruction,
      });
      const ai = await this.runAssistant({
        accountId: input.accountId,
        accountVersion: input.accountVersion,
        config: this.store.config(input.accountId),
        assistantId,
        prompt,
        messages: [...matterMessages, ...relatedPool],
      });
      const brief = parseAssistantEnrichOutput(ai.summary ?? "", {
        messageIds: knownMessageIds,
        matterIds: knownMatterIds,
      });
      const relatedIds = new Set(brief.relatedMessageIds ?? []);
      const relatedMessages = allMessages
        .filter((message) => !message.deleted && relatedIds.has(message.messageId))
        .sort(
          (left, right) => left.createTime - right.createTime || left.id.localeCompare(right.id),
        )
        .slice(-ASSISTANT_MAX_RELATED_MESSAGES);
      return { brief, relatedMessages };
    } catch (error) {
      return {
        brief: {
          status: "error",
          error:
            error instanceof Error
              ? error.message.slice(0, 1000)
              : "AI 助理补充上下文失败，请直接执行。",
        },
        relatedMessages: [],
      };
    }
  }
  // oxlint-disable-next-line complexity -- Matter handling builds source scope, routes the Agent and either drafts or delivers the result.
  private async handleMatter(
    requestId: string,
    action: Extract<LarkWorkbenchAction, { op: "handle_matter" }>,
  ): Promise<LarkWorkbenchResponse> {
    const { account } = this.enabled(action.accountId);
    const matter = this.store.matter(action.accountId, action.matterId);
    if (!matter) throw new LarkUserError("事项不存在。");
    const config = this.store.config(action.accountId);
    const settings = this.store
      .conversations(action.accountId)
      .find((conversation) => conversation.chatId === matter.chatId)?.settings;
    const routing = effectiveWorkbenchRouting({
      config,
      conversation: settings,
      matter: matter.settings,
      task: "ai",
    });
    const { projectId, provider, model, modelScenarioId } = routing;
    if (!projectId) throw new LarkUserError("指派 AI 处理前请先选择可用的 Project。");
    const selectedSubMatterIds = [...new Set(action.subMatterIds ?? [])];
    const subMatters = selectedSubMatterIds.length
      ? matter.subMatters.filter((subMatter) => selectedSubMatterIds.includes(subMatter.id))
      : matter.subMatters;
    if (selectedSubMatterIds.length && subMatters.length !== selectedSubMatterIds.length)
      throw new LarkUserError("所选子事项不存在，请刷新事项后重试。");
    const linked = this.store
      .matterMessages(action.accountId, matter.chatId)
      .filter((message) => matter.messageIds.includes(message.messageId))
      .sort((left, right) => left.createTime - right.createTime || left.id.localeCompare(right.id));
    const selectedMessageIds = new Set(
      selectedSubMatterIds.length ? subMatters.flatMap((subMatter) => subMatter.messageIds) : [],
    );
    const scopedMessages =
      selectedMessageIds.size > 0
        ? linked.filter((message) => selectedMessageIds.has(message.messageId))
        : [];
    const messages = (scopedMessages.length ? scopedMessages : linked).slice(-500);
    const threadId = messages.at(-1)?.threadId;
    const scope: LarkWorkbenchSourceScope = {
      accountId: action.accountId,
      chatId: matter.chatId,
      threadId,
      messageIds: messages.map((message) => message.messageId),
    };
    const key = JSON.stringify([
      "matter-handle",
      action.accountId,
      matter.chatId,
      threadId ?? "",
      projectId,
      provider,
      model,
      modelScenarioId,
    ]);
    let assistantBrief: LarkWorkbenchAssistantBrief | undefined;
    let contextMessages: LarkWorkbenchMessage[] | undefined;
    if (this.options.assistant) {
      const enriched = await this.enrichMatterContext({
        accountId: action.accountId,
        accountVersion: account.version,
        config,
        matter,
        subMatters,
        instruction: action.prompt?.trim(),
      });
      assistantBrief = enriched.brief;
      if (assistantBrief.status === "used") {
        const scopeIds = new Set(messages.map((message) => message.messageId));
        const related = enriched.relatedMessages.filter(
          (message) => !scopeIds.has(message.messageId),
        );
        if (related.length) contextMessages = related;
      }
    }
    const assistantContext =
      assistantBrief?.status === "used"
        ? {
            summary: assistantBrief.summary,
            relatedMessageIds: assistantBrief.relatedMessageIds,
            relatedMatterIds: assistantBrief.relatedMatterIds,
            notes: assistantBrief.notes,
          }
        : undefined;
    const prompt = JSON.stringify({
      task: "你是当前飞书用户的 AI 助手。请根据事项总结、子事项和源消息处理该事项，并输出一段可以直接发送给会话用户的简体中文结果。只输出要发送的正文，不要解释分析过程，不要编造未确认的信息。",
      matter: {
        id: matter.id,
        chatType: matter.chatType,
        chatName: matter.chatName,
        categories: matter.categories,
        summary: matter.summary,
        subMatters: subMatters.map((subMatter) => ({
          title: subMatter.title,
          summary: subMatter.summary,
          status: subMatter.status,
        })),
      },
      instruction: action.prompt?.trim() || undefined,
      ...(assistantContext ? { assistantContext } : {}),
    });
    let agentReady: ((value: { agentId: string } | { error: unknown }) => void) | undefined;
    const ready = action.detach
      ? new Promise<{ agentId: string } | { error: unknown }>((resolve) => {
          agentReady = resolve;
        })
      : undefined;
    const run = this.options.runAI({
      ...scope,
      projectId,
      provider,
      model,
      modelScenarioId,
      kind: "handle",
      messages,
      ...(contextMessages ? { contextMessages } : {}),
      awaitResult: true,
      agentId: this.store.binding(key),
      prompt,
      onAgent: async (agentId) => {
        this.options.identity.runtime.requireConnection(action.accountId, account.version);
        await this.store.bind(key, agentId);
        agentReady?.({ agentId });
      },
    });
    if (ready) {
      void run.then(
        () => undefined,
        (error) => agentReady?.({ error }),
      );
      const first = await ready;
      if ("error" in first) throw first.error;
      const handoffKey = this.matterHandoffKey(action.accountId, matter.id);
      const generation = randomUUID();
      const handoff: LarkWorkbenchHandoff = {
        matterId: matter.id,
        chatId: matter.chatId,
        threadId,
        agentId: first.agentId,
        text: "",
        sendMode: action.sendMode,
        clientRequestId: `workbench-handoff-${matter.id}-${generation}`,
        status: "running",
        ...(assistantBrief ? { assistantBrief } : {}),
      };
      const update = (next: LarkWorkbenchHandoff, receipt?: LarkWorkbenchSendReceipt) => {
        if (this.handoffs.get(handoffKey)?.generation === generation)
          this.handoffs.set(handoffKey, { generation, handoff: next, receipt });
      };
      this.handoffs.set(handoffKey, { generation, handoff });
      void run.then(
        async (result) => {
          try {
            const text = result.summary?.trim();
            if (!text) throw new LarkUserError("AI 未返回处理结果。");
            await this.store.bind(key, result.agentId);
            if (this.handoffs.get(handoffKey)?.generation !== generation) return undefined;
            if (action.sendMode === "review") {
              update({ ...handoff, text, status: "ready" });
              return undefined;
            }
            const delivered = await this.send(requestId, {
              op: "send",
              accountId: action.accountId,
              chatId: matter.chatId,
              threadId,
              text,
              clientRequestId: handoff.clientRequestId,
            });
            update({ ...handoff, text, status: "ready" }, delivered.receipt);
          } catch (error) {
            update({
              ...handoff,
              status: "error",
              error: error instanceof Error ? error.message : String(error),
            });
          }
          return undefined;
        },
        (error) => {
          update({
            ...handoff,
            status: "error",
            error: error instanceof Error ? error.message : String(error),
          });
        },
      );
      return {
        requestId,
        error: null,
        agentId: first.agentId,
        sourceScope: scope,
        handoff,
        ...(assistantBrief ? { assistantBrief } : {}),
      };
    }
    const ai = await run;
    this.options.identity.runtime.requireConnection(action.accountId, account.version);
    const text = ai.summary?.trim();
    if (!text) throw new LarkUserError("AI 未返回处理结果。");
    await this.store.bind(key, ai.agentId);
    const handoff: LarkWorkbenchHandoff = {
      matterId: matter.id,
      chatId: matter.chatId,
      threadId,
      agentId: ai.agentId,
      text,
      sendMode: action.sendMode,
      clientRequestId: `workbench-handoff-${matter.id}-${randomUUID()}`,
      ...(assistantBrief ? { assistantBrief } : {}),
    };
    if (action.sendMode === "review")
      return {
        requestId,
        error: null,
        agentId: ai.agentId,
        summary: text,
        sourceScope: scope,
        handoff,
        ...(assistantBrief ? { assistantBrief } : {}),
      };
    const delivered = await this.send(requestId, {
      op: "send",
      accountId: action.accountId,
      chatId: matter.chatId,
      threadId,
      text,
      clientRequestId: handoff.clientRequestId,
    });
    return {
      requestId,
      error: null,
      agentId: ai.agentId,
      summary: text,
      sourceScope: scope,
      handoff,
      receipt: delivered.receipt,
      sync: delivered.sync,
      ...(assistantBrief ? { assistantBrief } : {}),
    };
  }
  // oxlint-disable-next-line complexity -- Sending joins text, @ mentions and images under one idempotent receipt.
  private async send(
    requestId: string,
    action: Extract<LarkWorkbenchAction, { op: "send" }>,
  ): Promise<LarkWorkbenchResponse> {
    const { account, client } = this.enabled(action.accountId);
    const rawText = action.text ?? "";
    const mentionIds = [...new Set(action.mentions ?? [])];
    const imageInputs = action.images ?? [];
    const old = this.store.receipt(action.accountId, action.clientRequestId);
    if (old) {
      const unchangedPlain =
        mentionIds.length === 0 && imageInputs.length === 0 && old.text === rawText;
      if (!unchangedPlain && old.chatId === action.chatId && old.threadId === action.threadId) {
        // Retried rich sends resolve the canonical text below before comparing.
      } else if (
        old.chatId !== action.chatId ||
        old.threadId !== action.threadId ||
        old.text !== rawText
      )
        throw new LarkUserError("发送幂等 ID 已用于其他内容或目标，禁止重复使用。");
      else return { requestId, receipt: old, error: old.error ?? null };
    }
    const decodedImages = imageInputs.map((image, index) => {
      const bytes = Buffer.from(image.dataBase64, "base64");
      if (!bytes.length) throw new LarkUserError(`第 ${index + 1} 张图片内容为空。`);
      if (bytes.length > MAX_WORKBENCH_RESOURCE_BYTES)
        throw new LarkUserError(`第 ${index + 1} 张图片超过 10MB，无法发送。`);
      const mimeType = image.mimeType?.trim() || imageMimeType(bytes);
      return {
        bytes,
        mimeType,
        fileName: image.fileName?.trim() || `image-${index + 1}.${imageExtension(mimeType)}`,
      };
    });
    if (decodedImages.length && (!client.uploadImage || !client.sendImage))
      throw new LarkUserError("当前个人连接不支持发送图片，请重新连接账号。");
    let outgoingText = rawText;
    const outgoingMentions: Array<{ userId: string; content: string; offset: number }> = [];
    if (mentionIds.length) {
      const resolved = await this.profiles.resolve(action.accountId, mentionIds);
      let cursor = 0;
      for (const userId of mentionIds) {
        if (!/^\d+$/u.test(userId)) throw new LarkUserError("请选择有效的飞书用户作为 @ 对象。");
        const profile = resolved.find((entry) => entry.userId === userId);
        const content = (profile?.name || userId).replace(/^@+/u, "").trim() || userId;
        const token = `@${content}`;
        let offset = outgoingText.indexOf(token, cursor);
        if (offset < 0) {
          outgoingText = `${outgoingText}${outgoingText ? " " : ""}${token}`;
          offset = outgoingText.length - token.length;
        }
        outgoingMentions.push({ userId, content, offset });
        cursor = offset + token.length;
      }
    }
    if (!outgoingText.trim() && !decodedImages.length)
      throw new LarkUserError("请输入消息内容或选择图片。");
    if (old) {
      if (
        old.chatId !== action.chatId ||
        old.threadId !== action.threadId ||
        old.text !== outgoingText
      )
        throw new LarkUserError("发送幂等 ID 已用于其他内容或目标，禁止重复使用。");
      return { requestId, receipt: old, error: old.error ?? null };
    }
    const receipt = {
      accountId: action.accountId,
      chatId: action.chatId,
      threadId: action.threadId,
      clientRequestId: action.clientRequestId,
      state: "sending" as const,
      text: outgoingText,
    };
    await this.store.putReceipt(receipt);
    const sent: Array<{
      messageId: string;
      content: string;
      kind: "text" | "image";
      imageKey?: string;
    }> = [];
    try {
      this.options.identity.runtime.requireConnection(action.accountId, account.version);
      if (outgoingText.trim() || outgoingMentions.length)
        sent.push({
          ...(await client.sendText({
            chatId: action.chatId,
            text: outgoingText,
            mentions: outgoingMentions.length ? outgoingMentions : undefined,
            requestId: action.clientRequestId,
            rootId: action.threadId,
            threadChat: Boolean(action.threadId),
          })),
          content: outgoingText,
          kind: "text",
        });
      for (const image of decodedImages) {
        const uploaded = await client.uploadImage!({
          bytes: image.bytes,
          fileName: image.fileName,
          mimeType: image.mimeType,
        });
        const result = await client.sendImage!({
          chatId: action.chatId,
          imageKey: uploaded.imageKey,
          rootId: action.threadId,
          threadChat: Boolean(action.threadId),
        });
        sent.push({
          messageId: result.messageId,
          content: "[图片]",
          kind: "image",
          imageKey: uploaded.imageKey,
        });
      }
    } catch (error) {
      this.logPersonalError("飞书工作台消息发送失败", error, {
        op: "send",
        accountId: action.accountId,
        chatId: action.chatId,
      });
      const final =
        sent.length > 0
          ? {
              ...receipt,
              state: "sent" as const,
              messageId: sent[0]!.messageId,
              error: `部分消息发送失败：${safePersonalError(error)}`,
            }
          : { ...receipt, state: "unknown" as const, error: safePersonalError(error) };
      await this.store.putReceipt(final);
      if (sent.length > 0) await this.ingestOutboundMessages(account, action, sent);
      return { requestId, receipt: final, error: final.error };
    }
    const final = {
      ...receipt,
      state: "sent" as const,
      messageId: sent[0]?.messageId ?? null,
      error: null,
    };
    // Confirmation is independent of cache import and credential changes after dispatch.
    await this.store.putReceipt(final);
    const sync = await this.ingestOutboundMessages(account, action, sent);
    return sync
      ? { requestId, receipt: final, sync, error: null }
      : { requestId, receipt: final, error: null };
  }
  private async ingestOutboundMessages(
    account: { id: string; version: number; userId: string; name?: string },
    action: Extract<LarkWorkbenchAction, { op: "send" }>,
    sent: Array<{ messageId: string; content: string; kind: "text" | "image"; imageKey?: string }>,
  ): Promise<NonNullable<LarkWorkbenchResponse["sync"]> | undefined> {
    const chatType =
      this.store.conversations(account.id).find((c) => c.chatId === action.chatId)?.chatType ===
      "private"
        ? 1
        : 2;
    for (const message of sent) {
      try {
        await this.store.ingest({
          accountId: account.id,
          accountVersion: account.version,
          userId: account.userId,
          source: "outbound",
          message: {
            messageId: message.messageId,
            chatId: action.chatId,
            fromId: account.userId,
            content: message.content,
            type: message.kind === "image" ? 5 : 2,
            chatType,
            threadId: action.threadId ?? "",
            rootId: action.threadId ?? "",
            parentId: "",
            createTime: Date.now(),
            position: 0,
            cid: action.clientRequestId,
            atUserIds: [],
            atMe: false,
            raw:
              message.kind === "image"
                ? {
                    type: 5,
                    senderChatterType: 1,
                    ...(account.name ? { senderName: account.name } : {}),
                    content: JSON.stringify({ imageKey: message.imageKey }),
                  }
                : {
                    type: 2,
                    senderChatterType: 1,
                    ...(account.name ? { senderName: account.name } : {}),
                    content: { text: message.content },
                  },
          },
        });
      } catch (error) {
        const sync: NonNullable<LarkWorkbenchResponse["sync"]> = {
          accountId: account.id,
          chatId: action.chatId,
          threadId: action.threadId,
          state: "partial",
          coverage: "range",
          updatedAt: new Date().toISOString(),
          error: `消息已发送，本地缓存同步失败，请读取此会话历史补拉。${safePersonalError(error)}`,
        };
        await this.store.setSync(sync).catch(() => undefined);
        return sync;
      }
    }
    return undefined;
  }
  private async sync(
    requestId: string,
    action: Extract<LarkWorkbenchAction, { op: "sync" }>,
  ): Promise<LarkWorkbenchResponse> {
    const key = JSON.stringify([
      action.accountId,
      action.chatId ?? "",
      action.threadId ?? "",
      action.cursor ?? "",
      action.before ?? "",
      action.limit ?? "",
    ]);
    const current = this.syncing.get(key);
    if (current) {
      const result = await current;
      return { ...result, requestId };
    }
    const operation = this.runSync(requestId, action);
    this.syncing.set(key, operation);
    try {
      return await operation;
    } finally {
      if (this.syncing.get(key) === operation) this.syncing.delete(key);
    }
  }
  private async accountDirectory(
    accountId: string,
    version: number,
    client: import("./user-session/protocol/client.js").LarkProtocolClientLike,
    since: number,
  ): Promise<LarkAvailableChat[]> {
    if (!client.listChats) throw new LarkUserError("当前个人连接不支持近期历史同步。");
    const key = JSON.stringify([accountId, version]);
    const cached = this.directories.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;
    const value = await client.listChats(
      { startTime: new Date(since).toISOString() },
      { signal: AbortSignal.timeout(SYNC_DIRECTORY_TIMEOUT_MS) },
    );
    this.directories.set(key, { expires: Date.now() + SYNC_DIRECTORY_CACHE_MS, value });
    return value;
  }
  // oxlint-disable-next-line complexity -- Keep account-scoped pagination, coverage and terminal errors correlated in one request.
  private async runSync(
    requestId: string,
    action: Extract<LarkWorkbenchAction, { op: "sync" }>,
  ): Promise<LarkWorkbenchResponse> {
    const { account, client } = this.enabled(action.accountId);
    const saved = action.cursor
      ? cursorSchema.parse(JSON.parse(Buffer.from(action.cursor, "base64url").toString("utf8")))
      : undefined;
    if (
      saved &&
      (saved.accountId !== account.id ||
        saved.version !== account.version ||
        saved.chatId !== action.chatId ||
        saved.threadId !== action.threadId)
    )
      throw new LarkUserError("历史游标已过期或属于其他账号、会话或话题。");
    const status = {
      accountId: account.id,
      chatId: action.chatId,
      threadId: action.threadId,
      state: "syncing" as const,
      coverage: action.chatId ? ("range" as const) : ("seven_days" as const),
      updatedAt: new Date().toISOString(),
      error: null,
    };
    await this.store.setSync(status);
    try {
      let token: string | null = null;
      const processedChatIds = new Set(saved?.processedChatIds ?? []);
      const messages: LarkWorkbenchMessage[] = [];
      const ingest = async (
        entries: import("./user-session/protocol/proto.js").LarkIncomingMessage[],
        conversation?: LarkWorkbenchConversation,
      ) => {
        this.enabled(account.id);
        this.options.identity.runtime.requireConnection(account.id, account.version);
        const config = this.store.config(account.id);
        const ignoredConversation =
          conversation !== undefined &&
          isIgnoredWorkbenchMessage(config, { chatId: conversation.chatId, fromId: "" });
        const batch: LarkWorkbenchIngestEntry[] =
          conversation && !ignoredConversation ? [{ conversation }] : [];
        for (const message of entries) {
          if (action.chatId && message.chatId !== action.chatId)
            throw new LarkUserError("历史响应不属于当前会话，已拒绝导入。");
          if (action.before && message.createTime > action.before) continue;
          if (isIgnoredWorkbenchMessage(config, message)) continue;
          batch.push(await this.prepareIngest(account.id, account.version, message, "history"));
        }
        if (!batch.length) return;
        const chats = new Set<string>();
        for (const stored of await this.store.ingestBatch(batch))
          if (stored) {
            messages.push(stored);
            chats.add(stored.chatId);
          }
        if (this.started && !this.stopped) {
          for (const chatId of chats) this.scheduleMatterSummary(account.id, chatId);
          if (chats.size && this.assistantDigestStale(account.id))
            this.scheduleAssistantOrganize(account.id);
        }
      };
      if (action.chatId) {
        const page = action.threadId
          ? await client.threadHistoryPage?.({
              chatId: action.chatId,
              threadId: action.threadId,
              limit: Math.min(100, action.limit ?? 100),
              token: saved?.token,
              signal: AbortSignal.timeout(SYNC_REQUEST_TIMEOUT_MS * 2),
            })
          : await client.groupHistoryPage?.({
              chatId: action.chatId,
              limit: Math.min(100, action.limit ?? 100),
              token: saved?.token,
              signal: AbortSignal.timeout(SYNC_REQUEST_TIMEOUT_MS * 2),
            });
        if (!page) throw new LarkUserError("当前个人连接不支持历史分页。");
        await ingest(page.messages);
        token = page.nextToken;
      } else {
        if (!client.listChats || !client.recentHistory)
          throw new LarkUserError("当前个人连接不支持近期历史同步。");
        const since = Date.now() - 7 * 86400000;
        const chats = await this.accountDirectory(account.id, account.version, client, since);
        const config = this.store.config(account.id);
        const remaining = chats.filter((chat) => !processedChatIds.has(chat.id));
        let failedChats = 0;
        for (const chat of remaining.slice(0, SYNC_CHATS_PER_BATCH)) {
          if (isIgnoredWorkbenchMessage(config, { chatId: chat.id, fromId: "" })) {
            processedChatIds.add(chat.id);
            continue;
          }
          const conversation: LarkWorkbenchConversation = {
            accountId: account.id,
            chatId: chat.id,
            chatType: chat.type === 1 ? "private" : "group",
            name: chat.name,
            avatarUrl: chat.avatarUrl || undefined,
            counterpartId: chat.counterpartId,
            memberCount: chat.memberCount > 0 ? chat.memberCount : undefined,
            membersComplete: chat.type === 1,
            directoryError: chat.type === 1 ? null : "群成员尚未完整读取，成员规则未执行。",
          };
          try {
            const history = await client.recentHistory(
              chat.id,
              since,
              AbortSignal.timeout(SYNC_CHAT_TIMEOUT_MS),
            );
            await ingest(history, conversation);
            processedChatIds.add(chat.id);
          } catch (error) {
            failedChats++;
            this.logPersonalError("飞书工作台会话历史同步超时，已跳过并保留进度", error, {
              op: "sync",
              accountId: account.id,
              chatId: chat.id,
            });
          }
        }
        if (remaining.length > SYNC_CHATS_PER_BATCH || failedChats > 0) token = "directory";
      }
      this.options.identity.runtime.requireConnection(account.id, account.version);
      const cursor = token
        ? Buffer.from(
            JSON.stringify({
              accountId: account.id,
              version: account.version,
              chatId: action.chatId,
              threadId: action.threadId,
              token,
              processedChatIds: [...processedChatIds],
            }),
          ).toString("base64url")
        : null;
      const sync = {
        ...status,
        state: token ? ("partial" as const) : ("complete" as const),
        cursor,
        hasMore: Boolean(token),
        since: action.chatId ? undefined : Date.now() - 7 * 86400000,
      };
      await this.store.setSync(sync);
      return {
        requestId,
        messages,
        sync,
        cursor,
        hasMore: Boolean(token),
        conversations: this.store.conversations(account.id),
        error: null,
      };
    } catch (error) {
      this.logPersonalError("飞书工作台同步失败", error, {
        op: "sync",
        accountId: account.id,
        chatId: action.chatId,
        threadId: action.threadId,
      });
      const sync = {
        ...status,
        state: "error" as const,
        error: safePersonalError(error),
        cursor: action.cursor ?? null,
      };
      await this.store.setSync(sync);
      return { requestId, sync, error: sync.error };
    }
  }
}

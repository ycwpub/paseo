import { z } from "zod";
import type {
  LarkWorkbenchAction,
  LarkWorkbenchConversation,
  LarkWorkbenchConversationSettings,
  LarkWorkbenchMessage,
  LarkWorkbenchResponse,
  LarkWorkbenchSourceScope,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { LarkWorkbenchActionSchema } from "@getpaseo/protocol/channel/lark/workbench";
import type { LarkUserIdentityService } from "./user-session/service.js";
import { personalErrorCode, safePersonalError, LarkUserError } from "./user-session/errors.js";
import { LarkWorkbenchStore, type LarkWorkbenchIngestEntry } from "./lark-workbench-store.js";
import { buildWorkbenchContacts } from "./lark-workbench-contacts.js";
import { effectiveWorkbenchModel } from "./lark-workbench-model.js";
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

export interface WorkbenchAIInput extends LarkWorkbenchSourceScope {
  projectId: string;
  provider?: string | null;
  model?: string | null;
  modelScenarioId?: string | null;
  prompt: string;
  kind: "summary" | "reply" | "matter";
  messages: LarkWorkbenchMessage[];
  awaitResult?: boolean;
  agentId?: string;
  onAgent: (agentId: string) => Promise<void>;
}
const cursorSchema = z.object({
  accountId: z.string(),
  version: z.number(),
  chatId: z.string().optional(),
  threadId: z.string().optional(),
  token: z.string().optional(),
  processedChatIds: z.array(z.string().min(1)).optional(),
});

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
  private readonly summaryTimers = new Map<string, NodeJS.Timeout>();
  private readonly summaryForce = new Set<string>();
  private readonly summaryQueued = new Map<string, boolean>();
  private readonly summaryInFlight = new Set<string>();
  private readonly pending = new Map<
    string,
    { fingerprint: string; operation: Promise<LarkWorkbenchResponse> }
  >();
  private readonly warming = new Map<string, Promise<void>>();
  private readonly warmed = new Map<string, number>();
  private readonly warmRevision = new Map<string, number>();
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
      matterSummaryDebounceMs?: number;
      logger?: Pick<import("pino").Logger, "warn">;
    },
  ) {
    this.store = new LarkWorkbenchStore(home);
    this.profiles = new LarkWorkbenchProfiles(this.store, options.identity);
    this.summaryDebounceMs = options.matterSummaryDebounceMs ?? 15_000;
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
    try {
      if (!cachedChat || cachedChat.expires <= Date.now() || !cachedSender)
        lookup = await client.lookup?.(
          cachedChat && cachedChat.expires > Date.now() ? [] : [message.chatId],
          cachedSender ? [] : [message.fromId],
        );
    } catch (error) {
      directoryError = safePersonalError(error);
    }
    this.options.identity.runtime.requireConnection(accountId, version);
    const chat =
      lookup?.chats.get(message.chatId) ??
      (cachedChat && cachedChat.expires > Date.now() ? cachedChat.value : undefined);
    const sender = lookup?.chatters.get(message.fromId);
    const senderChatterType =
      sender?.type ?? this.profiles.cachedChatterType(accountId, version, message.fromId);
    if (chat) this.chats.set(chatKey, { expires: Date.now() + 60000, value: chat });
    if (sender) {
      try {
        await this.profiles.seed(accountId, version, [sender]);
      } catch {
        /* Optional profile cache writes must not discard a source message. */
      }
    }
    const previous = this.store.conversations(accountId).find((c) => c.chatId === message.chatId);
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
    let counterpartId: string | undefined;
    if (message.chatType === 1)
      counterpartId =
        message.fromId && message.fromId !== account.userId
          ? message.fromId
          : previous?.counterpartId;
    return {
      conversation: {
        accountId,
        chatId: message.chatId,
        chatType: message.chatType === 1 ? "private" : "group",
        name: chat?.name || previous?.name || message.chatId,
        avatarUrl: chat?.avatarUrl || previous?.avatarUrl,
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
    const entry = await this.prepareIngest(accountId, version, message, source);
    const stored = (await this.store.ingestBatch([entry]))[0];
    if (stored && this.started && !this.stopped)
      this.scheduleMatterSummary(accountId, stored.chatId);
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
    this.timer = setInterval(warm, 60000);
    this.timer.unref();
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
      let cursor: string | undefined;
      const deadline = Date.now() + 300000;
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
      const projectId = settings?.projectId ?? config.defaultProjectId;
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
      const selection = effectiveWorkbenchModel(config, settings);
      const summaryBindingKey = this.summaryBindingKey(accountId, chatId, projectId, selection);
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
          provider: selection.provider,
          model: selection.model,
          modelScenarioId: selection.modelScenarioId,
          messageIds: context.sourceMessageIds,
          prompt: buildMatterSummaryPrompt({
            matter,
            messages: pendingMessages,
            context,
            round,
            mustFinalize,
          }),
          kind: "matter",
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
            throw new Error("总结模型请求更多上下文，但已达到扩展上限。");
          const expanded = selectMatterSummaryContext(messages, {
            before: nextBefore,
            after: nextAfter,
          });
          pendingMessages = expanded.messages.filter((message) => !sentIds.has(message.messageId));
          if (!pendingMessages.length)
            throw new Error("总结模型需要更多上下文，但没有新增可提供的消息。");
          for (const message of pendingMessages) sentIds.add(message.messageId);
          before = nextBefore;
          after = nextAfter;
          context = expanded;
          continue;
        }
        if (parsed.kind === "need_context")
          throw new Error("总结模型请求更多上下文，但已达到扩展上限。");
        break;
      }
      if (!parsed || parsed.kind !== "final") throw new Error("总结模型未返回最终结果。");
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
        const ids = [
          ...(this.store.config(accountId).watchedUserIds ?? []),
          ...(this.store.config(accountId).watchedBotIds ?? []),
          ...(this.store.config(accountId).blockedBotIds ?? []),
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
        const fingerprint = JSON.stringify([action.chatId, action.threadId ?? "", action.text]);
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
        if (action.accountId) result.sync = this.store.syncStatus(action.accountId);
        return result;
      }
      case "configure": {
        if (!this.options.identity.store.account(action.accountId))
          throw new LarkUserError("个人账号不存在。");
        if (action.config.enabled)
          this.options.identity.runtime.requireConnection(action.accountId);
        await this.store.configure({
          ...action.config,
          accountId: action.accountId,
        });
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
        for (const conversation of this.store.conversations(action.accountId)) {
          if (conversation.settings?.substitute)
            await this.options.bindConversation(
              action.accountId,
              conversation.chatId,
              conversation.settings,
            );
        }
        result.configs = this.store.configs(action.accountId);
        this.schedulePendingMatterSummaries(action.accountId);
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
        await this.store.completeMatter(action.accountId, action.matterIds, action.completed);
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
        this.scheduleMatterSummary(action.accountId, action.chatId, 0);
        return result;
      }
      case "ai": {
        const { account } = this.enabled(action.accountId);
        const config = this.store.config(action.accountId);
        const settings = this.store
          .conversations(action.accountId)
          .find((c) => c.chatId === action.chatId)?.settings;
        const projectId = settings?.projectId ?? config.defaultProjectId;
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
        const { provider, model, modelScenarioId } = effectiveWorkbenchModel(config, settings);
        const key = JSON.stringify([
          action.accountId,
          action.chatId,
          action.threadId ?? "",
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
    }
  }
  private async send(
    requestId: string,
    action: Extract<LarkWorkbenchAction, { op: "send" }>,
  ): Promise<LarkWorkbenchResponse> {
    const { account, client } = this.enabled(action.accountId);
    const old = this.store.receipt(action.accountId, action.clientRequestId);
    if (old) {
      if (
        old.chatId !== action.chatId ||
        old.threadId !== action.threadId ||
        old.text !== action.text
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
      text: action.text,
    };
    await this.store.putReceipt(receipt);
    let sent: { messageId: string };
    try {
      this.options.identity.runtime.requireConnection(action.accountId, account.version);
      sent = await client.sendText({
        chatId: action.chatId,
        text: action.text,
        requestId: action.clientRequestId,
        rootId: action.threadId,
        threadChat: Boolean(action.threadId),
      });
    } catch (error) {
      this.logPersonalError("飞书工作台消息发送失败", error, {
        op: "send",
        accountId: action.accountId,
        chatId: action.chatId,
      });
      const final = { ...receipt, state: "unknown" as const, error: safePersonalError(error) };
      await this.store.putReceipt(final);
      return { requestId, receipt: final, error: final.error };
    }
    const final = { ...receipt, state: "sent" as const, messageId: sent.messageId, error: null };
    // Confirmation is independent of cache import and credential changes after dispatch.
    await this.store.putReceipt(final);
    try {
      await this.store.ingest({
        accountId: account.id,
        accountVersion: account.version,
        userId: account.userId,
        source: "outbound",
        message: {
          messageId: sent.messageId,
          chatId: action.chatId,
          fromId: account.userId,
          content: action.text,
          type: 2,
          chatType:
            this.store.conversations(account.id).find((c) => c.chatId === action.chatId)
              ?.chatType === "private"
              ? 1
              : 2,
          threadId: action.threadId ?? "",
          rootId: action.threadId ?? "",
          parentId: "",
          createTime: Date.now(),
          position: 0,
          cid: action.clientRequestId,
          atUserIds: [],
          atMe: false,
          raw: { type: 2, content: { text: action.text } },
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
      // Even a second local write failure must leave the confirmed receipt and response intact.
      await this.store.setSync(sync).catch(() => undefined);
      return { requestId, receipt: final, sync, error: null };
    }
    return { requestId, receipt: final, error: null };
  }
  // oxlint-disable-next-line complexity -- Keep account-scoped pagination, coverage and terminal errors correlated in one request.
  private async sync(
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
      const signal = AbortSignal.timeout(120000);
      const ingest = async (
        entries: import("./user-session/protocol/proto.js").LarkIncomingMessage[],
        conversation?: LarkWorkbenchConversation,
      ) => {
        this.enabled(account.id);
        this.options.identity.runtime.requireConnection(account.id, account.version);
        const batch: LarkWorkbenchIngestEntry[] = conversation ? [{ conversation }] : [];
        for (const message of entries) {
          if (action.chatId && message.chatId !== action.chatId)
            throw new LarkUserError("历史响应不属于当前会话，已拒绝导入。");
          if (action.before && message.createTime > action.before) continue;
          batch.push(await this.prepareIngest(account.id, account.version, message, "history"));
        }
        if (!batch.length) return;
        const chats = new Set<string>();
        for (const stored of await this.store.ingestBatch(batch))
          if (stored) {
            messages.push(stored);
            chats.add(stored.chatId);
          }
        if (this.started && !this.stopped)
          for (const chatId of chats) this.scheduleMatterSummary(account.id, chatId);
      };
      if (action.chatId) {
        const page = action.threadId
          ? await client.threadHistoryPage?.({
              chatId: action.chatId,
              threadId: action.threadId,
              limit: Math.min(100, action.limit ?? 100),
              token: saved?.token,
              signal,
            })
          : await client.groupHistoryPage?.({
              chatId: action.chatId,
              limit: Math.min(100, action.limit ?? 100),
              token: saved?.token,
              signal,
            });
        if (!page) throw new LarkUserError("当前个人连接不支持历史分页。");
        await ingest(page.messages);
        token = page.nextToken;
      } else {
        if (!client.listChats || !client.recentHistory)
          throw new LarkUserError("当前个人连接不支持近期历史同步。");
        const chats = await client.listChats(undefined, { signal });
        const since = Date.now() - 7 * 86400000;
        const remaining = chats.filter((chat) => !processedChatIds.has(chat.id));
        for (const chat of remaining.slice(0, 5)) {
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
          await ingest(await client.recentHistory(chat.id, since, signal), conversation);
          processedChatIds.add(chat.id);
        }
        if (remaining.length > 5) token = "directory";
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

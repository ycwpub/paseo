import type pino from "pino";
import { readFile, stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { drainTasks } from "../async-storage.js";
import {
  getLarkSubstituteMessageContext,
  type LarkDirectory,
  type LarkSubstituteMode,
  type LarkSubstituteTask,
  type LarkSubstituteTaskFailureStage,
  type LarkSubstituteTaskScanRange,
} from "@getpaseo/protocol/messages";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { LarkChannelStore, StoredLarkChannelConfig } from "./lark-channel-store.js";
import {
  normalizeLarkApiMessage,
  type LarkAttachmentHint,
  type LarkSubstituteTrigger,
  type NormalizedLarkMessageEvent,
} from "./lark-message-format.js";
import { hasPrivateSubstituteAudienceAllowlist } from "./lark-substitute-audience-policy.js";
import {
  LarkSubstitutePrivateRelayStore,
  type LarkPrivateForwardingIdentity,
  type LarkPrivateForwarding,
} from "./lark-substitute-private-relay-store.js";
import { buildLarkSubstituteRelayChatName } from "./lark-substitute-relay-chat-name.js";
import {
  buildLarkSubstitutePrivateRelayMessage,
  buildLarkSubstitutePrivateRelayPost,
} from "./lark-substitute-private-relay-message.js";
import { createLarkSubstituteRetryEvent } from "./lark-substitute-task-retry.js";
import { LarkSubstitutePrivateScanScheduler } from "./lark-substitute-private-scan-scheduler.js";
import {
  matchLarkSubstituteMode,
  type MatchedLarkSubstituteMode,
} from "./lark-substitute-rule-matcher.js";
import { selectLarkSubstituteSupplementalEvents } from "./lark-substitute-message-context.js";
import type { LarkUserOAuthService } from "./lark-user-oauth-service.js";
import { isDefinitiveLarkInvalidChatError, safeLarkTransportError } from "./lark-sdk-logger.js";

const PRIVATE_FORWARDING_UUID_WINDOW_MS = 60 * 60 * 1_000;
const MAX_PRIVATE_RELAY_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_PRIVATE_RELAY_TOTAL_IMAGE_BYTES = 40 * 1024 * 1024;
const MAX_PRIVATE_RELAY_IMAGES = 16;

interface LarkSubstitutePrivatePollerAdapter extends Pick<
  LarkChannelClientAdapter,
  | "createSubstituteRelayChat"
  | "searchPrivateMessagesAsUser"
  | "sendTextWithResult"
  | "sendMessage"
  | "uploadImage"
> {}

export interface LarkPrivateSubstituteReplyPreparationInput {
  botId: string;
  botAppId?: string;
  modeId: string;
  taskId?: string;
  authorizedUserOpenId?: string;
  matchedMode: MatchedLarkSubstituteMode;
  event: NormalizedLarkMessageEvent;
  supplementalEvents: NormalizedLarkMessageEvent[];
}

export type LarkPrivateSubstituteReplyPreparation =
  | { kind: "skip" }
  | {
      kind: "answer";
      taskId: string;
      agentId: string;
      text: string;
      mentionSender?: boolean;
      trigger: LarkSubstituteTrigger;
      /** Hydrated source and cached images supplied by the channel service. */
      source?: NormalizedLarkMessageEvent;
      attachments?: LarkAttachmentHint[];
    };

export interface LarkPrivateSubstituteReplyDeliveryInput {
  botId: string;
  relayChatId: string;
  forwardedMessageId: string;
  source: NormalizedLarkMessageEvent;
  prepared: Extract<LarkPrivateSubstituteReplyPreparation, { kind: "answer" }>;
}

interface LarkSubstitutePrivatePollerOptions {
  paseoHome: string;
  channelStore: Pick<LarkChannelStore, "getBot">;
  adapter: LarkSubstitutePrivatePollerAdapter;
  userOAuthService: Pick<LarkUserOAuthService, "getStatus" | "getValidUserAccessToken">;
  getDirectory?: () => LarkDirectory | null;
  logger: pino.Logger;
  onPrivateMessageObserved?: (
    config: StoredLarkChannelConfig,
    event: NormalizedLarkMessageEvent,
  ) => Promise<void> | void;
  prepareReply: (
    input: LarkPrivateSubstituteReplyPreparationInput,
  ) => Promise<LarkPrivateSubstituteReplyPreparation>;
  deliverReply: (input: LarkPrivateSubstituteReplyDeliveryInput) => Promise<void>;
  onScanFailure?: (input: {
    mode: LarkSubstituteMode;
    taskId?: string;
    event?: NormalizedLarkMessageEvent;
    stage: LarkSubstituteTaskFailureStage;
    error: string;
  }) => Promise<void> | void;
  now?: () => Date;
}

export class LarkPrivateSubstituteStageError extends Error {
  constructor(
    readonly stage: Extract<LarkSubstituteTaskFailureStage, "processing" | "reply">,
    cause: unknown,
    readonly taskId?: string,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

function isHumanMessage(event: NormalizedLarkMessageEvent): boolean {
  const senderType = event.senderType?.toLowerCase();
  return senderType !== "app" && senderType !== "bot";
}

function forwardingIdentity(
  mode: LarkSubstituteMode,
  config: StoredLarkChannelConfig,
  authorizedUserOpenId: string,
  source: NormalizedLarkMessageEvent,
): LarkPrivateForwardingIdentity {
  return {
    botId: mode.botId,
    botAppId: config.appId!,
    authorizedUserOpenId,
    peerOpenId: source.openId!,
    sourceChatId: source.chatId,
    sourceMessageId: source.messageId,
  };
}

function processedKey(identity: LarkPrivateForwardingIdentity): string {
  return JSON.stringify(identity);
}

function privateChatKey(
  mode: LarkSubstituteMode,
  config: StoredLarkChannelConfig,
  authorizedUserOpenId: string,
  source: NormalizedLarkMessageEvent,
): string {
  return JSON.stringify([mode.id, mode.botId, config.appId, authorizedUserOpenId, source.chatId]);
}

function isInvalidRelayChat(error: unknown): boolean {
  return isDefinitiveLarkInvalidChatError(safeLarkTransportError(error));
}

function assertForwardingRetryWindow(forwarding: LarkPrivateForwarding, now: number): void {
  if (
    !forwarding.messageId &&
    forwarding.firstSendAttemptAt !== null &&
    forwarding.sendMethod === "sendTextWithResult"
  ) {
    throw new Error(
      "Uncertain legacy text forwarding cannot carry a retry UUID; reconcile before retrying",
    );
  }
  if (
    !forwarding.messageId &&
    forwarding.firstSendAttemptAt !== null &&
    now - forwarding.firstSendAttemptAt >= PRIVATE_FORWARDING_UUID_WINDOW_MS
  ) {
    throw new Error(
      "Private forwarding is uncertain beyond the one-hour UUID window; reconcile the original send before retrying",
    );
  }
}

async function readPrivateRelayImage(imagePath: string, remainingBytes: number): Promise<Buffer> {
  const info = await stat(imagePath);
  if (!info.isFile() || info.size > MAX_PRIVATE_RELAY_IMAGE_BYTES || info.size > remainingBytes) {
    throw new Error("私聊图片缓存超过读取上限（单个 20 MiB，消息合计 40 MiB）");
  }
  const bytes = await readFile(imagePath);
  if (bytes.length === 0) throw new Error("私聊图片缓存为空，无法转发原始图片");
  if (bytes.length > MAX_PRIVATE_RELAY_IMAGE_BYTES || bytes.length > remainingBytes) {
    throw new Error("私聊图片缓存超过读取上限（单个 20 MiB，消息合计 40 MiB）");
  }
  return bytes;
}

function getLatestUnansweredMessages(
  events: NormalizedLarkMessageEvent[],
  authorizedUserOpenId: string,
): { latest: NormalizedLarkMessageEvent; context: NormalizedLarkMessageEvent[] }[] {
  const byChat = new Map<string, NormalizedLarkMessageEvent[]>();
  for (const event of events) {
    if (!event.chatId || !event.openId || !isHumanMessage(event)) continue;
    const messages = byChat.get(event.chatId) ?? [];
    messages.push(event);
    byChat.set(event.chatId, messages);
  }
  const result: { latest: NormalizedLarkMessageEvent; context: NormalizedLarkMessageEvent[] }[] =
    [];
  for (const messages of byChat.values()) {
    messages.sort((left, right) => (left.createTime ?? 0) - (right.createTime ?? 0));
    const latest = messages.at(-1);
    if (!latest || latest.openId === authorizedUserOpenId) continue;
    const lastAuthorizedReplyAt = messages.reduce(
      (latestTime, message) =>
        message.openId === authorizedUserOpenId
          ? Math.max(latestTime, message.createTime ?? 0)
          : latestTime,
      0,
    );
    if (lastAuthorizedReplyAt > (latest.createTime ?? 0)) continue;
    result.push({ latest, context: messages.filter((message) => message !== latest) });
  }
  return result;
}

function formatPrivateScanFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    message.includes("99991400") ||
    message.includes("request trigger frequency limit") ||
    message.includes("HTTP 429")
  ) {
    return [
      "飞书接口请求过于频繁（code=99991400），已按飞书返回的限流时间自动重试，但仍有消息读取失败。",
      "请稍后点击“立刻执行一次扫描”。",
      `原始错误：${message}`,
    ].join(" ");
  }
  if (message.includes("im:chat:create_by_user") || message.includes("im:chat:create")) {
    return [
      "飞书用户 OAuth 缺少 im:chat:create_by_user 权限，无法创建替身私聊转发群。",
      "请在飞书开发者后台开通该用户身份权限，并在 Paseo 中点击“立即授权”重新授权。",
      `原始错误：${message}`,
    ].join(" ");
  }
  if (message.includes("im:message:readonly") || message.includes("im:message 权限")) {
    return [
      "飞书用户 OAuth 缺少 im:message:readonly 权限。",
      "请在飞书开发者后台开通该用户身份权限，并在 Paseo 中重新授权飞书用户。",
      `原始错误：${message}`,
    ].join(" ");
  }
  if (message.includes("99991679")) {
    return [
      "飞书用户 OAuth 缺少当前操作所需的用户身份权限。",
      "请根据原始错误中的权限名称在飞书开发者后台开通权限，并在 Paseo 中点击“立即授权”重新授权。",
      `原始错误：${message}`,
    ].join(" ");
  }
  return message;
}

export class LarkSubstitutePrivatePoller {
  static async open(
    options: LarkSubstitutePrivatePollerOptions,
  ): Promise<LarkSubstitutePrivatePoller> {
    const service = new LarkSubstitutePrivatePoller(options);
    await service.initialize();
    return service;
  }
  async initialize(): Promise<void> {
    await this.store.initialize();
  }

  private readonly store: LarkSubstitutePrivateRelayStore;
  private readonly timers = new Map<
    string,
    { timer: ReturnType<typeof setInterval>; fingerprint: string }
  >();
  private readonly running = new Map<string, Promise<void>>();
  private readonly relaying = new Map<string, Promise<void>>();
  private readonly relayingChats = new Map<string, Promise<void>>();
  private readonly processing = new Map<string, Promise<void>>();
  private readonly now: () => Date;
  private readonly eligibilityScheduler: LarkSubstitutePrivateScanScheduler;

  constructor(private readonly options: LarkSubstitutePrivatePollerOptions) {
    this.store = new LarkSubstitutePrivateRelayStore(options.paseoHome);
    this.now = options.now ?? (() => new Date());
    this.eligibilityScheduler = new LarkSubstitutePrivateScanScheduler({
      now: () => this.now().getTime(),
      run: async (mode) => {
        if (this.running.has(mode.id)) {
          this.eligibilityScheduler.schedule(mode, this.now().getTime() + 1_000);
          return;
        }
        await this.runMode(mode);
      },
    });
  }

  sync(modes: readonly LarkSubstituteMode[]): void {
    const activeModes = new Map(
      modes
        .filter(
          (mode) =>
            mode.enabled && mode.privateScan.enabled && hasPrivateSubstituteAudienceAllowlist(mode),
        )
        .map((mode) => [mode.id, mode] as const),
    );
    this.eligibilityScheduler.retain(new Set(activeModes.keys()));
    for (const [modeId, scheduled] of this.timers) {
      const mode = activeModes.get(modeId);
      const fingerprint = mode ? JSON.stringify(mode.privateScan) : null;
      if (fingerprint === scheduled.fingerprint) continue;
      clearInterval(scheduled.timer);
      this.timers.delete(modeId);
      this.eligibilityScheduler.cancel(modeId);
    }
    for (const mode of activeModes.values()) {
      if (this.timers.has(mode.id)) continue;
      const fingerprint = JSON.stringify(mode.privateScan);
      const timer = setInterval(
        () => this.launch(mode),
        mode.privateScan.intervalMinutes * 60 * 1_000,
      );
      this.timers.set(mode.id, { timer, fingerprint });
      this.launch(mode);
    }
  }

  async stop(): Promise<void> {
    for (const scheduled of this.timers.values()) clearInterval(scheduled.timer);
    this.timers.clear();
    this.eligibilityScheduler.clear();
    // Scans can dispatch replies while shutdown is waiting for discovery.
    await drainTasks(this.running.values());
    await drainTasks(this.processing.values());
    await drainTasks(this.relaying.values());
    this.eligibilityScheduler.clear();
  }

  async deleteMode(modeId: string): Promise<void> {
    const scheduled = this.timers.get(modeId);
    if (scheduled) clearInterval(scheduled.timer);
    this.timers.delete(modeId);
    this.eligibilityScheduler.cancel(modeId);
    await this.store.deleteMode(modeId);
  }

  private launch(mode: LarkSubstituteMode): void {
    void this.runMode(mode).catch((error) => {
      this.options.logger.error({ err: error, modeId: mode.id }, "Private scan task failed");
    });
  }

  runMode(mode: LarkSubstituteMode, scanRange?: LarkSubstituteTaskScanRange): Promise<void> {
    if (this.running.has(mode.id)) return Promise.resolve();
    const task = this.runModeInternal(mode, scanRange);
    this.running.set(mode.id, task);
    const cleanup = () => this.running.delete(mode.id);
    void task.then(cleanup, cleanup);
    return task;
  }

  private async runModeInternal(
    mode: LarkSubstituteMode,
    scanRange?: LarkSubstituteTaskScanRange,
  ): Promise<void> {
    if (
      !mode.enabled ||
      !mode.privateScan.enabled ||
      !hasPrivateSubstituteAudienceAllowlist(mode)
    ) {
      return;
    }
    try {
      const bot = this.options.channelStore.getBot(mode.botId);
      if (!bot?.config.enabled || !bot.config.appId) return;
      const config = structuredClone(bot.config);
      const oauth = this.options.userOAuthService.getStatus(config.appId!);
      if (!oauth.authorized || !oauth.openId) {
        await this.reportScanFailure(
          mode,
          "飞书用户 OAuth 未授权、已过期或缺少替身私聊扫描、建群所需权限，请点击“立即授权”重新授权。",
        );
        return;
      }
      const search = this.options.adapter.searchPrivateMessagesAsUser;
      if (!search) throw new Error("当前飞书连接不支持扫描授权用户私聊消息");
      const now = this.now().getTime();
      const lookbackMinutes = scanRange?.lookbackMinutes ?? mode.privateScan.lookbackMinutes;
      const token = await this.options.userOAuthService.getValidUserAccessToken(config.appId!);
      this.assertCurrentIdentity(config, mode.botId, oauth.openId);
      const rawMessages = await search.call(
        this.options.adapter,
        config,
        {
          startTime: Math.floor((now - lookbackMinutes * 60 * 1_000) / 1_000),
          // Include recent messages so a recent reply from the authorized user
          // suppresses an older unanswered candidate.
          endTime: Math.floor(now / 1_000),
        },
        token,
      );
      this.assertCurrentIdentity(config, mode.botId, oauth.openId);
      const events = rawMessages
        .map((message) => normalizeLarkApiMessage(message, ""))
        .filter((event): event is NormalizedLarkMessageEvent => Boolean(event))
        .map((event) => Object.assign(event, { chatType: "p2p" as const }));
      await this.observePrivateMessages(config, events, oauth.openId);
      const nextEligibleAt = await this.processPrivateMessageCandidates({
        config,
        mode,
        authorizedUser: {
          openId: oauth.openId,
          name: oauth.displayName,
          email: oauth.email,
        },
        events,
        now,
        excludeRecentMinutes:
          scanRange?.excludeRecentMinutes ?? mode.privateScan.excludeRecentMinutes,
      });
      if (!scanRange) {
        if (nextEligibleAt === null) {
          this.eligibilityScheduler.cancel(mode.id);
        } else {
          this.eligibilityScheduler.schedule(mode, nextEligibleAt);
        }
      }
    } catch (error) {
      const failure = formatPrivateScanFailure(error);
      this.options.logger.warn(
        { err: error, modeId: mode.id, botId: mode.botId },
        "Failed to scan Lark private messages for substitute mode",
      );
      await this.reportScanFailure(mode, failure);
    }
  }

  async retryTask(mode: LarkSubstituteMode, task: LarkSubstituteTask): Promise<void> {
    const bot = this.options.channelStore.getBot(mode.botId);
    if (!bot?.config.enabled || !bot.config.appId) {
      throw new Error("替身绑定的飞书机器人不存在或未启用");
    }
    const config = structuredClone(bot.config);
    const oauth = this.options.userOAuthService.getStatus(config.appId!);
    if (!oauth.authorized || !oauth.openId) {
      throw new Error(
        "飞书用户 OAuth 未授权、已过期或缺少替身私聊扫描、建群所需权限，请点击“立即授权”重新授权。",
      );
    }
    if (!task.senderOpenId) throw new Error("原任务缺少私聊发送者 open_id，无法重试");
    const event = createLarkSubstituteRetryEvent(task);
    const matched = await matchLarkSubstituteMode({
      modes: [mode],
      botId: mode.botId,
      appId: config.appId,
      event,
      directory: this.options.getDirectory?.() ?? null,
      authorizedUser: {
        openId: oauth.openId,
        name: oauth.displayName,
        email: oauth.email,
      },
      now: this.now(),
    });
    if (!matched) throw new Error("原消息不再命中当前替身名单或时间段配置");
    await this.relayPrivateMessage(
      config,
      mode,
      matched,
      oauth.openId,
      oauth.displayName,
      event,
      [],
      task.id,
    );
  }

  private async observePrivateMessages(
    config: StoredLarkChannelConfig,
    events: readonly NormalizedLarkMessageEvent[],
    authorizedUserOpenId: string,
  ): Promise<void> {
    for (const event of events) {
      if (!event.openId || event.openId === authorizedUserOpenId || !isHumanMessage(event)) {
        continue;
      }
      await this.options.onPrivateMessageObserved?.(config, event);
    }
  }

  private async processPrivateMessageCandidates(input: {
    config: StoredLarkChannelConfig;
    mode: LarkSubstituteMode;
    authorizedUser: { openId: string; name: string | null; email: string | null };
    events: NormalizedLarkMessageEvent[];
    now: number;
    excludeRecentMinutes: number;
  }): Promise<number | null> {
    const { config, mode, authorizedUser, events, now, excludeRecentMinutes } = input;
    const eligibleBefore = now - excludeRecentMinutes * 60 * 1_000;
    let nextEligibleAt: number | null = null;
    for (const candidate of getLatestUnansweredMessages(events, authorizedUser.openId)) {
      const candidateTime = candidate.latest.createTime ?? 0;
      if (!candidate.latest.openId) continue;
      const identity = forwardingIdentity(mode, config, authorizedUser.openId, candidate.latest);
      if (
        this.store.hasProcessed(processedKey(identity)) ||
        this.store.hasProcessed(candidate.latest.messageId)
      )
        continue;
      const matched = await matchLarkSubstituteMode({
        modes: [mode],
        botId: mode.botId,
        appId: config.appId,
        event: candidate.latest,
        directory: this.options.getDirectory?.() ?? null,
        authorizedUser,
        now: this.now(),
      });
      if (!matched) continue;
      if (candidateTime <= 0) continue;
      if (candidateTime > eligibleBefore) {
        const eligibleAt = candidateTime + excludeRecentMinutes * 60 * 1_000;
        nextEligibleAt =
          nextEligibleAt === null ? eligibleAt : Math.min(nextEligibleAt, eligibleAt);
        continue;
      }
      // Re-read a busy chat on a later scan; queued snapshots can outlive a human reply.
      const chatKey = privateChatKey(mode, config, authorizedUser.openId, candidate.latest);
      if (this.processing.has(chatKey) || this.relayingChats.has(chatKey)) continue;
      const task = this.relayPrivateMessage(
        config,
        mode,
        matched,
        authorizedUser.openId,
        authorizedUser.name,
        candidate.latest,
        candidate.context,
      )
        .then(() => this.store.markProcessed(processedKey(identity)))
        .catch(async (error) => {
          const failure = formatPrivateScanFailure(error);
          this.options.logger.warn(
            {
              err: error,
              modeId: mode.id,
              botId: mode.botId,
              chatId: candidate.latest.chatId,
              messageId: candidate.latest.messageId,
            },
            "Failed to process scanned Lark private message for substitute mode",
          );
          const stage =
            error instanceof LarkPrivateSubstituteStageError ? error.stage : "processing";
          await this.reportScanFailure(
            mode,
            failure,
            candidate.latest,
            stage,
            error instanceof LarkPrivateSubstituteStageError ? error.taskId : undefined,
          );
        });
      this.processing.set(chatKey, task);
      const cleanup = () => {
        if (this.processing.get(chatKey) === task) this.processing.delete(chatKey);
      };
      void task.then(cleanup, cleanup);
    }
    return nextEligibleAt;
  }

  private async reportScanFailure(
    mode: LarkSubstituteMode,
    error: string,
    event?: NormalizedLarkMessageEvent,
    stage: LarkSubstituteTaskFailureStage = "private_scan",
    taskId?: string,
  ): Promise<void> {
    try {
      await this.options.onScanFailure?.({
        mode,
        event,
        stage,
        error,
        ...(taskId ? { taskId } : {}),
      });
    } catch (recordError) {
      this.options.logger.warn(
        { err: recordError, modeId: mode.id, botId: mode.botId },
        "Failed to record Lark private-message scan failure",
      );
    }
  }

  private relayPrivateMessage(
    config: StoredLarkChannelConfig,
    mode: LarkSubstituteMode,
    matchedMode: MatchedLarkSubstituteMode,
    authorizedUserOpenId: string,
    authorizedName: string | null,
    source: NormalizedLarkMessageEvent,
    context: NormalizedLarkMessageEvent[],
    taskId?: string,
  ): Promise<void> {
    if (!source.openId || !config.appId) return Promise.resolve();
    const key = processedKey(forwardingIdentity(mode, config, authorizedUserOpenId, source));
    const chatKey = privateChatKey(mode, config, authorizedUserOpenId, source);
    if (this.relayingChats.has(chatKey)) {
      return Promise.reject(new Error("同一私聊的替身任务仍在处理，请完成后重试"));
    }
    const previous = this.relaying.get(key) ?? Promise.resolve();
    const task = previous
      .catch(() => {})
      .then(() =>
        this.relayPrivateMessageInternal(
          config,
          mode,
          matchedMode,
          authorizedUserOpenId,
          authorizedName,
          source,
          context,
          taskId,
        ),
      );
    this.relaying.set(key, task);
    this.relayingChats.set(chatKey, task);
    const cleanup = () => {
      if (this.relaying.get(key) === task) this.relaying.delete(key);
      if (this.relayingChats.get(chatKey) === task) this.relayingChats.delete(chatKey);
    };
    void task.then(cleanup, cleanup);
    return task;
  }

  private async relayPrivateMessageInternal(
    config: StoredLarkChannelConfig,
    mode: LarkSubstituteMode,
    matchedMode: MatchedLarkSubstituteMode,
    authorizedUserOpenId: string,
    authorizedName: string | null,
    source: NormalizedLarkMessageEvent,
    context: NormalizedLarkMessageEvent[],
    taskId?: string,
  ): Promise<void> {
    if (!source.openId || !config.appId) return;
    const requireIdentity = () =>
      this.assertCurrentIdentity(config, mode.botId, authorizedUserOpenId, matchedMode);
    let prepared: LarkPrivateSubstituteReplyPreparation;
    if (taskId) {
      // Manual retries bypass scanning, so validate the same user grant before Agent work.
      requireIdentity();
      await this.options.userOAuthService.getValidUserAccessToken(config.appId);
      requireIdentity();
    }
    try {
      requireIdentity();
      prepared = await this.options.prepareReply({
        botId: mode.botId,
        botAppId: config.appId,
        modeId: mode.id,
        ...(taskId ? { taskId } : {}),
        authorizedUserOpenId,
        matchedMode,
        event: {
          ...source,
          eventId: `private-scan:${source.messageId}`,
          chatType: "p2p",
        },
        supplementalEvents: selectLarkSubstituteSupplementalEvents({
          latestEvent: source,
          events: context,
          limits: getLarkSubstituteMessageContext(mode),
        }),
      });
    } catch (error) {
      if (error instanceof LarkPrivateSubstituteStageError) throw error;
      throw new LarkPrivateSubstituteStageError("processing", error, taskId);
    }
    if (prepared.kind === "skip") return;

    try {
      requireIdentity();
      const hydrated = prepared.source ?? source;
      if (
        hydrated.messageId !== source.messageId ||
        hydrated.chatId !== source.chatId ||
        hydrated.openId !== source.openId
      ) {
        throw new Error("Hydrated private source does not match the scanned message identity");
      }
      source = hydrated;
      const identity = forwardingIdentity(mode, config, authorizedUserOpenId, source);
      let forwarding = await this.getOrReserveForwarding(
        config,
        mode,
        authorizedUserOpenId,
        authorizedName,
        source,
        requireIdentity,
      );
      // Persist the bot's source topic before attempting answer delivery.
      if (forwarding.messageId) {
        requireIdentity();
        await this.options.deliverReply({
          botId: mode.botId,
          relayChatId: forwarding.relayChatId,
          forwardedMessageId: forwarding.messageId,
          source,
          prepared,
        });
        await this.store.markForwardingDelivered(identity);
        return;
      }
      assertForwardingRetryWindow(forwarding, this.now().getTime());
      if (!forwarding.payload) {
        forwarding = await this.prepareForwarding(
          config,
          source,
          prepared.attachments ?? [],
          forwarding,
          requireIdentity,
        );
      }
      let messageId: string;
      try {
        messageId = await this.sendForwarding(config, forwarding, requireIdentity);
      } catch (error) {
        if (!isInvalidRelayChat(error)) throw error;
        await this.store.remove(mode.id, identity.peerOpenId);
        await this.store.removeForwarding(identity);
        const relay = await this.createRelay(
          config,
          mode,
          authorizedUserOpenId,
          authorizedName,
          source,
          await this.options.userOAuthService.getValidUserAccessToken(config.appId),
          requireIdentity,
        );
        const payload = forwarding.payload!;
        forwarding = await this.store.reserveForwarding({
          ...identity,
          modeId: mode.id,
          relayChatId: relay.chatId,
        });
        forwarding = await this.store.saveForwardingPayload(identity, payload);
        messageId = await this.sendForwarding(config, forwarding, requireIdentity);
      }
      await this.store.completeForwarding(identity, messageId);
      requireIdentity();
      await this.options.deliverReply({
        botId: mode.botId,
        relayChatId: forwarding.relayChatId,
        forwardedMessageId: messageId,
        source,
        prepared,
      });
      await this.store.markForwardingDelivered(identity);
    } catch (error) {
      throw new LarkPrivateSubstituteStageError("reply", error, prepared.taskId);
    }
  }

  private assertCurrentIdentity(
    config: StoredLarkChannelConfig,
    botId: string,
    authorizedUserOpenId: string,
    matchedMode?: MatchedLarkSubstituteMode,
  ): void {
    const bot = this.options.channelStore.getBot(botId);
    if (!bot?.config.enabled || bot.id !== botId || !isDeepStrictEqual(bot.config, config)) {
      throw new Error("替身飞书机器人配置或凭据已变更，停止私聊转发");
    }
    const oauth = this.options.userOAuthService.getStatus(config.appId!);
    if (!oauth.authorized || oauth.openId !== authorizedUserOpenId) {
      throw new Error("飞书授权用户身份已变更或授权已失效，停止私聊转发");
    }
    if (
      matchedMode &&
      (matchedMode.substituteUser.openId !== authorizedUserOpenId ||
        matchedMode.mode.botId !== botId)
    ) {
      throw new Error("替身匹配的授权用户或机器人身份已变更，停止私聊转发");
    }
  }

  async forwardPersonalSource(input: {
    config: StoredLarkChannelConfig;
    mode: LarkSubstituteMode;
    source: NormalizedLarkMessageEvent;
    relayChatId: string;
    authorizedUserOpenId: string;
    assertCurrent: () => void;
  }): Promise<string> {
    const { config, mode, source, assertCurrent } = input;
    assertCurrent();
    const identity = forwardingIdentity(mode, config, input.authorizedUserOpenId, source);
    let forwarding = await this.store.reserveForwarding({
      ...identity,
      modeId: mode.id,
      relayChatId: input.relayChatId,
    });
    assertCurrent();
    if (forwarding.relayChatId !== input.relayChatId) throw new Error("替身私聊转发群已变化");
    if (forwarding.messageId) return forwarding.messageId;
    // The parent identity delivery admits this operation once; uncertain sends never repeat.
    if (forwarding.firstSendAttemptAt !== null)
      throw new Error("私聊原消息转发结果未知，请人工核对，不能自动重发");
    if (!forwarding.payload)
      forwarding = await this.prepareForwarding(config, source, [], forwarding, assertCurrent);
    assertCurrent();
    const messageId = await this.sendForwarding(config, forwarding, assertCurrent);
    await this.store.completeForwarding(identity, messageId);
    assertCurrent();
    return messageId;
  }

  private async getOrReserveForwarding(
    config: StoredLarkChannelConfig,
    mode: LarkSubstituteMode,
    authorizedUserOpenId: string,
    authorizedName: string | null,
    source: NormalizedLarkMessageEvent,
    requireIdentity: () => void,
  ): Promise<LarkPrivateForwarding> {
    const identity = forwardingIdentity(mode, config, authorizedUserOpenId, source);
    const existing = this.store.getForwarding(identity);
    if (existing) return existing;
    const name = buildLarkSubstituteRelayChatName(authorizedName, source.displayName);
    let relay = this.store.get(mode.id, identity.peerOpenId);
    if (
      relay &&
      (relay.authorizedUserOpenId !== authorizedUserOpenId ||
        relay.botId !== mode.botId ||
        (relay.botAppId !== undefined && relay.botAppId !== config.appId) ||
        relay.name !== name)
    ) {
      await this.store.remove(mode.id, identity.peerOpenId);
      relay = null;
    }
    relay ??= await this.createRelay(
      config,
      mode,
      authorizedUserOpenId,
      authorizedName,
      source,
      await this.options.userOAuthService.getValidUserAccessToken(config.appId!),
      requireIdentity,
    );
    return await this.store.reserveForwarding({
      ...identity,
      modeId: mode.id,
      relayChatId: relay.chatId,
    });
  }

  private async prepareForwarding(
    config: StoredLarkChannelConfig,
    source: NormalizedLarkMessageEvent,
    attachments: LarkAttachmentHint[],
    forwarding: LarkPrivateForwarding,
    requireIdentity: () => void,
  ): Promise<LarkPrivateForwarding> {
    const images = attachments.filter((attachment) => attachment.type === "image");
    const sourceImages = source.resources?.filter((resource) => resource.type === "image") ?? [];
    const requiresImages =
      images.length > 0 ||
      sourceImages.length > 0 ||
      source.messageType === "image" ||
      /\[(?:图片|image)\s*\d*\]/iu.test(source.text);
    if (!requiresImages) {
      return await this.store.saveForwardingPayload(forwarding, {
        msgType: "text",
        content: JSON.stringify({ text: buildLarkSubstitutePrivateRelayMessage(source) }),
      });
    }
    if (!this.options.adapter.sendMessage || !this.options.adapter.uploadImage) {
      throw new Error("当前飞书连接不支持私聊图片上传或富文本消息发送");
    }
    if (
      images.length === 0 ||
      images.length > MAX_PRIVATE_RELAY_IMAGES ||
      (sourceImages.length > 0 && images.length !== sourceImages.length)
    ) {
      throw new Error("私聊图片缓存不完整，无法转发原始图片");
    }
    const imageKeys: string[] = [];
    let totalBytes = 0;
    for (const [index, image] of images.entries()) {
      const sourceKey = sourceImages[index]?.key ?? image.path;
      const uploaded = forwarding.uploadedImages.find((value) => value.sourceKey === sourceKey);
      if (uploaded) {
        totalBytes += uploaded.sizeBytes;
        imageKeys.push(uploaded.imageKey);
        continue;
      }
      requireIdentity();
      const bytes = await readPrivateRelayImage(
        image.path,
        MAX_PRIVATE_RELAY_TOTAL_IMAGE_BYTES - totalBytes,
      );
      totalBytes += bytes.length;
      requireIdentity();
      const key = await this.options.adapter.uploadImage(config, { image: bytes });
      requireIdentity();
      if (!key.trim()) throw new Error("上传私聊图片后未返回 image_key");
      forwarding = await this.store.saveUploadedImage(forwarding, {
        sourceKey,
        imageKey: key,
        sizeBytes: bytes.length,
      });
      imageKeys.push(key);
    }
    return await this.store.saveForwardingPayload(forwarding, {
      msgType: "post",
      content: buildLarkSubstitutePrivateRelayPost(source, imageKeys),
    });
  }

  private async sendForwarding(
    config: StoredLarkChannelConfig,
    forwarding: LarkPrivateForwarding,
    requireIdentity: () => void,
  ): Promise<string> {
    requireIdentity();
    assertForwardingRetryWindow(forwarding, this.now().getTime());
    forwarding = await this.store.markForwardingSubmitted(
      forwarding,
      this.now().getTime(),
      this.options.adapter.sendMessage ? "sendMessage" : "sendTextWithResult",
    );
    requireIdentity();
    if (forwarding.sendMethod === "sendMessage") {
      assertForwardingRetryWindow(forwarding, this.now().getTime());
    }
    const payload = forwarding.payload!;
    let result;
    if (this.options.adapter.sendMessage) {
      result = await this.options.adapter.sendMessage(config, {
        chatId: forwarding.relayChatId,
        uuid: forwarding.uuid,
        ...payload,
      });
    } else {
      const send = this.options.adapter.sendTextWithResult;
      if (payload.msgType !== "text" || !send) {
        throw new Error("当前飞书连接不支持创建替身私聊话题");
      }
      const content = JSON.parse(payload.content) as { text: string };
      result = await send.call(this.options.adapter, config, forwarding.relayChatId, content.text);
    }
    if (!result.messageId) throw new Error("转发私聊消息后未返回 message_id");
    return result.messageId;
  }

  private async createRelay(
    config: StoredLarkChannelConfig,
    mode: LarkSubstituteMode,
    authorizedUserOpenId: string,
    authorizedName: string | null,
    source: NormalizedLarkMessageEvent,
    token: string,
    requireIdentity: () => void,
  ) {
    requireIdentity();
    if (!source.openId || !config.appId || !this.options.adapter.createSubstituteRelayChat) {
      throw new Error("当前飞书连接不支持创建替身私聊转发群");
    }
    const name = buildLarkSubstituteRelayChatName(authorizedName, source.displayName);
    const chatId = await this.options.adapter.createSubstituteRelayChat(
      config,
      {
        name,
        authorizedUserOpenId,
        peerOpenId: source.openId,
        botAppId: config.appId,
      },
      token,
    );
    requireIdentity();
    const now = this.now().toISOString();
    const relay = {
      modeId: mode.id,
      botId: mode.botId,
      botAppId: config.appId,
      authorizedUserOpenId,
      peerOpenId: source.openId,
      chatId,
      name,
      createdAt: now,
      updatedAt: now,
    };
    await this.store.upsert(relay);
    return relay;
  }
}

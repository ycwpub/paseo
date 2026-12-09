import { DEFAULT_LARK_BOT_DIALOGUE_ROUNDS } from "@getpaseo/protocol/messages";
import type { LarkChannelBotInfo } from "./lark-client-adapter.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

export const MAX_LARK_SUBSTITUTE_BOT_REPLIES = DEFAULT_LARK_BOT_DIALOGUE_ROUNDS;

const BOT_REPLY_CHAIN_TTL_MS = 24 * 60 * 60 * 1_000;

interface BotReplyChainState {
  count: number;
  updatedAt: number;
  chatId: string;
  scope: string;
  claims: Set<string>;
  lastEventTime: number;
}

export interface LarkSubstituteBotReplyClaim {
  allowed: boolean;
  count: number;
  maxReplies: number;
}

export function isLarkBotAuthoredMessage(event: NormalizedLarkMessageEvent): boolean {
  const senderType = event.senderType?.trim().toLocaleLowerCase();
  return senderType === "app" || senderType === "bot";
}

export function isLarkMessageFromCurrentBot(
  event: NormalizedLarkMessageEvent,
  bot: Pick<LarkChannelBotInfo, "openId" | "appId"> | null,
  configuredAppId: string | null,
): boolean {
  if (!isLarkBotAuthoredMessage(event)) return false;
  const currentAppId = configuredAppId?.trim() || bot?.appId?.trim() || null;
  if (currentAppId && event.senderAppId) {
    return currentAppId === event.senderAppId;
  }
  return Boolean(bot?.openId && event.openId && bot.openId === event.openId);
}

function getConversationScope(event: NormalizedLarkMessageEvent): string {
  // An independent message starts its own topic; replies carry this ID as their root.
  return event.rootMessageId?.trim() || event.threadId?.trim() || event.messageId;
}

function getBotReplyChainKey(event: NormalizedLarkMessageEvent, botId: string): string {
  return JSON.stringify([
    event.chatId,
    getConversationScope(event),
    botId,
    event.senderAppId?.trim() || event.openId?.trim() || "unknown-bot",
  ]);
}

export class LarkSubstituteBotLoopGuard {
  private readonly chains = new Map<string, BotReplyChainState>();
  private readonly humanMessages = new Map<
    string,
    { messageId: string; createTime: number | null; updatedAt: number }
  >();
  private readonly ttlMs: number;
  private readonly maxChains: number;

  constructor(options: { ttlMs?: number; maxChains?: number } = {}) {
    this.ttlMs = options.ttlMs ?? BOT_REPLY_CHAIN_TTL_MS;
    this.maxChains = options.maxChains ?? 10_000;
  }

  resetForHumanMessage(event: NormalizedLarkMessageEvent, now = Date.now()): void {
    if (isLarkBotAuthoredMessage(event)) return;
    this.deleteExpired(now);
    const scope = getConversationScope(event);
    const key = JSON.stringify([event.chatId, scope]);
    const previous = this.humanMessages.get(key);
    if (
      previous?.messageId === event.messageId ||
      (previous?.createTime != null &&
        event.createTime != null &&
        event.createTime <= previous.createTime)
    )
      return;
    // Do not evict active protection to admit more conversations.
    if (!previous && this.humanMessages.size >= this.maxChains) return;
    this.humanMessages.set(key, {
      messageId: event.messageId,
      createTime: event.createTime,
      updatedAt: now,
    });
    for (const [chainKey, state] of this.chains) {
      if (
        state.chatId === event.chatId &&
        state.scope === scope &&
        (event.createTime == null || event.createTime > state.lastEventTime)
      ) {
        this.chains.delete(chainKey);
      }
    }
  }

  claimBotReply(
    event: NormalizedLarkMessageEvent,
    now: number = Date.now(),
    options: { botId?: string; maxReplies?: number; claimId?: string } = {},
  ): LarkSubstituteBotReplyClaim {
    this.deleteExpired(now);
    const maxReplies = options.maxReplies ?? MAX_LARK_SUBSTITUTE_BOT_REPLIES;
    const key = getBotReplyChainKey(event, options.botId ?? "");
    const state = this.chains.get(key);
    const current = state?.count ?? 0;
    const claimId = options.claimId ?? event.messageId;
    if (state) {
      state.updatedAt = now;
      state.lastEventTime = Math.max(state.lastEventTime, event.createTime ?? now);
    }
    if (state?.claims.has(claimId)) {
      return { allowed: true, count: current, maxReplies };
    }
    if (current >= maxReplies || (!state && this.chains.size >= this.maxChains)) {
      return {
        allowed: false,
        count: current,
        maxReplies,
      };
    }
    const count = current + 1;
    const claims = state?.claims ?? new Set<string>();
    claims.add(claimId);
    this.chains.set(key, {
      count,
      updatedAt: now,
      chatId: event.chatId,
      scope: getConversationScope(event),
      claims,
      lastEventTime: Math.max(state?.lastEventTime ?? 0, event.createTime ?? now),
    });
    return {
      allowed: true,
      count,
      maxReplies,
    };
  }

  private deleteExpired(now: number): void {
    for (const [key, state] of this.chains) {
      if (now - state.updatedAt > this.ttlMs) {
        this.chains.delete(key);
      }
    }
    for (const [key, state] of this.humanMessages) {
      if (now - state.updatedAt > this.ttlMs) this.humanMessages.delete(key);
    }
  }
}

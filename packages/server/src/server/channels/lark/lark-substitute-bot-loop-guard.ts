import { DEFAULT_LARK_BOT_DIALOGUE_ROUNDS } from "@getpaseo/protocol/messages";
import type { LarkChannelBotInfo } from "./lark-client-adapter.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

export const MAX_LARK_SUBSTITUTE_BOT_REPLIES = DEFAULT_LARK_BOT_DIALOGUE_ROUNDS;

const BOT_REPLY_CHAIN_TTL_MS = 24 * 60 * 60 * 1_000;

interface BotReplyChainState {
  count: number;
  updatedAt: number;
  claims: Set<string>;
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
  // Private automation must not get a fresh budget for every new message/root.
  if (event.chatType === "p2p") return "private";
  // A standalone group message starts its own topic; replies reuse its root ID.
  return event.rootMessageId?.trim() || event.threadId?.trim() || event.messageId;
}

function getBotReplyChainKey(event: NormalizedLarkMessageEvent, botId: string): string {
  return JSON.stringify([
    event.chatId,
    getConversationScope(event),
    botId,
    // The same peer can be reported as a user even when automation answers for them.
    event.openId?.trim() || event.senderAppId?.trim() || "unknown-sender",
  ]);
}

export class LarkSubstituteBotLoopGuard {
  private readonly chains = new Map<string, BotReplyChainState>();
  private readonly ttlMs: number;
  private readonly maxChains: number;

  constructor(options: { ttlMs?: number; maxChains?: number } = {}) {
    this.ttlMs = options.ttlMs ?? BOT_REPLY_CHAIN_TTL_MS;
    this.maxChains = options.maxChains ?? 10_000;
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
      claims,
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
  }
}

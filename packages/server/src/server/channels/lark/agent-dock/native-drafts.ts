import { createHash } from "node:crypto";
import { z } from "zod";
import { nativeLarkDraftSchema, type NativeLarkDraft } from "@getpaseo/plugin/server";
import type { StoredLarkChannelConfig } from "../lark-channel-store.js";
import type { LarkSendMessageInput } from "../lark-transport-types.js";
import type { LarkThreadReplyResult } from "../lark-client-adapter.js";
import type { LarkOutputBinding } from "./output.js";

interface NativeDraftBot {
  id: string;
  config: StoredLarkChannelConfig;
  authorizedOpenIds: string[];
}
export interface NativeWorkbenchDraftDependencies {
  bots(): NativeDraftBot[];
  ownerExists(agentId: string): Promise<boolean>;
  binding(agentId: string): Promise<LarkOutputBinding | null>;
  chats(appId: string, query: string): Promise<Array<{ appId: string; chatId: string }>>;
  users(
    appId: string,
    queries: readonly string[],
  ): Promise<Array<{ appId: string; openId: string }>>;
  message(config: StoredLarkChannelConfig, messageId: string): Promise<unknown>;
  send(
    config: StoredLarkChannelConfig,
    input: LarkSendMessageInput,
  ): Promise<LarkThreadReplyResult>;
}
const fingerprint = (bot: NativeDraftBot) =>
  JSON.stringify([
    bot.id,
    bot.config.enabled,
    bot.config.appId,
    bot.config.appSecret,
    bot.config.domain,
    bot.config.credentialRevision,
  ]);

/** Confirmed drafts use the host channel's current bot and directory, never plugin credentials. */
export class NativeWorkbenchDrafts {
  constructor(private readonly host: NativeWorkbenchDraftDependencies) {}

  private selectBot(binding: LarkOutputBinding | null): NativeDraftBot {
    const bots = this.host
      .bots()
      .filter((bot) => bot.config.enabled && bot.config.appId && bot.config.appSecret);
    const candidates = binding
      ? bots.filter(
          (bot) =>
            bot.id === binding.botId &&
            bot.config.appId === binding.appId &&
            Boolean(
              binding.operatorOpenId && bot.authorizedOpenIds.includes(binding.operatorOpenId),
            ),
        )
      : bots;
    if (candidates.length !== 1)
      throw new Error(
        binding ? "Draft bot binding is unavailable" : "Draft bot is missing or ambiguous",
      );
    return candidates[0]!;
  }

  private async mentions(appId: string, queries: readonly string[]): Promise<string[]> {
    const mentions: string[] = [];
    for (const query of new Set(queries)) {
      if (query === "all") {
        mentions.push('<at user_id="all"></at>');
        continue;
      }
      const users = await this.host.users(appId, [query]);
      const ids = [
        ...new Set(users.filter((user) => user.appId === appId).map((user) => user.openId)),
      ];
      if (ids.length !== 1 || !/^ou_[A-Za-z0-9_-]+$/.test(ids[0]!))
        throw new Error("Draft mention is missing or ambiguous");
      mentions.push(`<at user_id="${ids[0]}"></at>`);
    }
    return mentions;
  }

  async send(raw: NativeLarkDraft): Promise<{ messageId: string; chatId: string }> {
    const input = nativeLarkDraftSchema.parse(raw);
    if (!(await this.host.ownerExists(input.ownerAgentId)))
      throw new Error("Draft owner is unavailable");
    const binding = await this.host.binding(input.ownerAgentId);
    const bot = this.selectBot(binding);
    const config = { ...bot.config };
    const originalFingerprint = fingerprint(bot);
    const chats = await this.host.chats(config.appId!, input.chat);
    const chatIds = [
      ...new Set(chats.filter((chat) => chat.appId === config.appId).map((chat) => chat.chatId)),
    ];
    if (chatIds.length !== 1 || !/^oc_[A-Za-z0-9_-]+$/.test(chatIds[0]!))
      throw new Error("Draft chat is missing or ambiguous");
    const chatId = chatIds[0]!;
    if (input.inThread && !input.replyTo) throw new Error("Thread reply requires replyTo");
    if (input.replyTo) {
      const message = z
        .object({ chat_id: z.string() })
        .safeParse(await this.host.message(config, input.replyTo));
      if (!message.success || message.data.chat_id !== chatId)
        throw new Error("Draft reply does not belong to the resolved chat");
    }
    const mentions = await this.mentions(config.appId!, input.at ?? []);
    // Directory resolution may await OAuth refresh; recheck authority before the external mutation.
    const current = this.host.bots().find((entry) => entry.id === bot.id);
    const currentBinding = await this.host.binding(input.ownerAgentId);
    if (
      !current ||
      fingerprint(current) !== originalFingerprint ||
      JSON.stringify(currentBinding) !== JSON.stringify(binding) ||
      (binding?.operatorOpenId && !current.authorizedOpenIds.includes(binding.operatorOpenId)) ||
      !(await this.host.ownerExists(input.ownerAgentId))
    )
      throw new Error("Draft channel authority changed during resolution");
    const result = await this.host.send(config, {
      chatId,
      msgType: "text",
      content: JSON.stringify({ text: [...mentions, input.text].join(" ") }),
      replyMessageId: input.replyTo,
      inThread: input.inThread ?? false,
      uuid: createHash("sha256")
        .update(JSON.stringify([input.ownerAgentId, input.idempotencyKey]))
        .digest("hex")
        .slice(0, 32),
      signal: AbortSignal.timeout(30_000),
    });
    if (!result.messageId) throw new Error("Native draft acknowledgement is missing message ID");
    return { messageId: result.messageId, chatId };
  }
}

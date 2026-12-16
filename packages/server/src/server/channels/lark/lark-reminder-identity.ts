import type { LarkTaskIdentitySnapshot } from "@getpaseo/protocol/channel/lark/task-identity";
import {
  larkReminderIdentity,
  type LarkReminder,
} from "@getpaseo/protocol/channel/lark/reminder-types";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { LarkChannelStore } from "./lark-channel-store.js";
import { larkBotCredentialFingerprint } from "./lark-bot-permission-binding.js";
import { personalTaskEvent } from "./lark-task-identity-adapter.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type { LarkUserRuntime } from "./user-session/runtime.js";

export class LarkReminderIdentityAdapter {
  private runtime: Pick<LarkUserRuntime, "requireConnection"> | null = null;

  constructor(
    private readonly bots: LarkChannelStore,
    private readonly adapter: Pick<
      LarkChannelClientAdapter,
      "sendText" | "sendTextWithResult" | "listChatMessages"
    >,
  ) {}

  setRuntime(runtime: Pick<LarkUserRuntime, "requireConnection">): void {
    this.runtime = runtime;
  }

  capture(
    reminder: Pick<LarkReminder, "botId" | "sender">,
    revision: string,
  ): LarkTaskIdentitySnapshot {
    const read = larkReminderIdentity(reminder);
    const snapshot: LarkTaskIdentitySnapshot = { read, reply: read, configUpdatedAt: revision };
    if (read.type === "user") {
      const { account } = this.connection(read.accountId);
      snapshot.readAccountVersion = snapshot.replyAccountVersion = account.version;
      snapshot.readUserId = snapshot.replyUserId = account.userId;
      snapshot.readRegion = snapshot.replyRegion = account.region;
    } else {
      snapshot.readBotCredentialFingerprint = snapshot.replyBotCredentialFingerprint =
        larkBotCredentialFingerprint(this.bot(read.botId));
    }
    return snapshot;
  }

  assert(snapshot: LarkTaskIdentitySnapshot): void {
    const identity = snapshot.read;
    if (identity.type === "user") {
      const { account } = this.connection(identity.accountId, snapshot.readAccountVersion);
      if (account.userId !== snapshot.readUserId || account.region !== snapshot.readRegion)
        throw new Error("个人账号身份已变化，请重新启用提醒");
    } else if (
      larkBotCredentialFingerprint(this.bot(identity.botId)) !==
      snapshot.readBotCredentialFingerprint
    ) {
      throw new Error("机器人凭证已变化，请重新启用提醒");
    }
  }

  async personalHistory(reminder: LarkReminder): Promise<NormalizedLarkMessageEvent[]> {
    const snapshot = reminder.identity!;
    this.assert(snapshot);
    if (snapshot.read.type !== "user") return [];
    const { client } = this.connection(snapshot.read.accountId, snapshot.readAccountVersion);
    if (!client.recentHistory) throw new Error("个人账号连接不支持提醒历史读取");
    const messages = await client.recentHistory(
      reminder.chatId,
      Date.parse(reminder.startedAt ?? reminder.createdAt),
    );
    this.assert(snapshot);
    return messages.map((message) => personalTaskEvent(message));
  }

  assertCanSend(reminder: LarkReminder): void {
    const snapshot = reminder.identity!;
    this.assert(snapshot);
    if (snapshot.read.type === "user") {
      const { client } = this.connection(snapshot.read.accountId, snapshot.readAccountVersion);
      if (!client.sendText) throw new Error("个人账号连接不支持提醒发送");
    } else if (!this.adapter.sendTextWithResult) {
      throw new Error("机器人连接不支持提醒发送回执");
    }
  }

  async send(reminder: LarkReminder): Promise<string> {
    const snapshot = reminder.identity!;
    this.assertCanSend(reminder);
    let messageId: string | null | undefined;
    if (snapshot.read.type === "user") {
      const { client } = this.connection(snapshot.read.accountId, snapshot.readAccountVersion);
      const mentions = reminder.targetOpenIds.map((userId) => ({ userId, content: userId }));
      const text =
        mentions.map((mention) => "@" + mention.content).join(" ") + " " + reminder.message;
      messageId = (
        await client.sendText({
          chatId: reminder.chatId,
          text,
          mentions,
          requestId: reminder.delivery!.requestId,
        })
      ).messageId;
    } else {
      if (!this.adapter.sendTextWithResult) throw new Error("机器人连接不支持提醒发送回执");
      const escape = (value: string) =>
        value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
      const text =
        reminder.targetOpenIds.map((id) => '<at user_id="' + escape(id) + '"></at>').join(" ") +
        " " +
        reminder.message;
      messageId = (
        await this.adapter.sendTextWithResult(this.bot(snapshot.read.botId), reminder.chatId, text)
      ).messageId;
    }
    if (!messageId?.trim() || messageId.startsWith("-"))
      throw new Error("投递结果未知：未取得有效消息回执，请核对后重新启用");
    return messageId;
  }

  bot(botId: string) {
    const bot = this.bots.getBot(botId);
    if (!bot) throw new Error("Lark bot not found: " + botId);
    if (!bot.config.enabled) throw new Error("Lark bot is disabled: " + botId);
    if (!bot.config.appId || !bot.config.appSecret)
      throw new Error("Lark bot credentials are incomplete: " + botId);
    return bot.config;
  }

  private connection(accountId: string, version?: number) {
    if (!this.runtime) throw new Error("个人账号运行时不可用");
    return this.runtime.requireConnection(accountId, version);
  }
}

import type {
  LarkDirectory,
  LarkDirectoryChat,
  LarkDirectoryGroupUserScanRange,
  LarkDirectoryPrivateUserScanRange,
  LarkDirectoryRecentGroupUser,
  LarkDirectoryRecentPrivateUser,
  LarkDirectoryUser,
} from "@getpaseo/protocol/messages";
import type { LarkChannelClientAdapter, LarkResolvedUser } from "./lark-client-adapter.js";
import type { LarkChannelStore, StoredLarkChannelConfig } from "./lark-channel-store.js";
import {
  PASEO_LARK_CHAT_LOOKUP_USER_SCOPES,
  PASEO_LARK_PRIVATE_MESSAGE_SCAN_USER_SCOPES,
  PASEO_LARK_USER_LOOKUP_USER_SCOPES,
} from "./lark-bot-capability-requirements.js";
import { hasCompleteLarkDirectoryUser } from "./lark-directory-identity.js";
import { collectRecentLarkPrivateUsers } from "./lark-directory-private-user-scan.js";
import { collectLarkGroupDirectoryUsers } from "./lark-directory-group-user-scan.js";
import { normalizeLarkApiMessage } from "./lark-message-format.js";
import { resolveLarkDirectoryPrivateUserScanRange } from "./lark-directory-private-user-scan-range.js";
import type { LarkDirectoryStore } from "./lark-directory-store.js";
import { toLarkDirectoryMessageTime } from "./lark-directory-message.js";
import type { LarkUserOAuthService } from "./lark-user-oauth-service.js";

function uniqueQueries(emails: readonly string[]): string[] {
  const unique = new Map<string, string>();
  for (const value of emails) {
    const query = value.trim();
    if (query) unique.set(query.toLocaleLowerCase(), query);
  }
  return [...unique.values()];
}

const DIRECTORY_CHAT_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

export class LarkDirectoryService {
  constructor(
    private readonly channelStore: LarkChannelStore,
    private readonly store: LarkDirectoryStore,
    private readonly adapter: LarkChannelClientAdapter,
    private readonly userOAuthService: LarkUserOAuthService,
  ) {}

  getState(): LarkDirectory {
    return this.store.getState();
  }

  async resolveUsers(appId: string, emails: readonly string[]): Promise<LarkDirectoryUser[]> {
    const queries = uniqueQueries(emails);
    if (queries.length === 0) {
      throw new Error("At least one user name, email, or Open ID is required");
    }
    const config = this.requireConfig(appId);
    const resolved: LarkResolvedUser[] = [];
    const emailQueries = queries
      .filter((query) => query.includes("@"))
      .map((query) => query.toLocaleLowerCase());
    const openIdQueries = queries.filter((query) => /^ou_[A-Za-z0-9_-]+$/u.test(query));
    const nameQueries = queries.filter(
      (query) => !query.includes("@") && !/^ou_[A-Za-z0-9_-]+$/u.test(query),
    );
    if (emailQueries.length > 0) {
      if (!this.adapter.resolveUsersByEmails) {
        throw new Error("This Paseo daemon does not support Lark email lookup");
      }
      resolved.push(...(await this.adapter.resolveUsersByEmails(config, emailQueries)));
    }
    if (openIdQueries.length > 0) {
      if (!this.adapter.resolveUserByOpenId) {
        throw new Error("This Paseo daemon does not support Lark Open ID lookup");
      }
      resolved.push(
        ...(
          await Promise.all(
            openIdQueries.map(async (openId) => this.adapter.resolveUserByOpenId!(config, openId)),
          )
        ).filter((user): user is LarkResolvedUser => Boolean(user)),
      );
    }
    if (nameQueries.length > 0) {
      if (!this.adapter.searchUsers) {
        throw new Error("This Paseo daemon does not support Lark user-name search");
      }
      const userAccessToken = await this.userOAuthService.getValidUserAccessToken(
        appId,
        PASEO_LARK_USER_LOOKUP_USER_SCOPES,
      );
      for (const query of nameQueries) {
        resolved.push(...(await this.adapter.searchUsers(config, query, userAccessToken)));
      }
    }
    const byEmail = new Map(
      resolved.flatMap((entry) =>
        entry.email ? [[entry.email.toLocaleLowerCase(), entry] as const] : [],
      ),
    );
    const missing = emailQueries.filter((email) => !byEmail.has(email));
    if (missing.length > 0) {
      throw new Error(`No visible Lark user found for: ${missing.join(", ")}`);
    }
    const uniqueResolved = Array.from(
      new Map(resolved.map((user) => [user.openId, user] as const)).values(),
    );
    const enriched = this.adapter.resolveUserByOpenId
      ? await Promise.all(
          uniqueResolved.map(async (user) => {
            if (hasCompleteLarkDirectoryUser(user)) return user;
            try {
              const details = await this.adapter.resolveUserByOpenId!(config, user.openId);
              return details
                ? {
                    email: details.email || user.email,
                    openId: details.openId || user.openId,
                    displayName: details.displayName ?? user.displayName,
                  }
                : user;
            } catch {
              return user;
            }
          }),
        )
      : uniqueResolved;
    if (enriched.length === 0) {
      throw new Error(`No visible Lark user found for: ${queries.join(", ")}`);
    }
    return await this.store.upsertResolvedUsers(appId, enriched, new Date().toISOString());
  }

  async resolveUserByOpenId(appId: string, openId: string): Promise<LarkDirectoryUser> {
    const normalizedOpenId = openId.trim();
    if (!normalizedOpenId) {
      throw new Error("A Lark user Open ID is required");
    }
    const config = this.requireConfig(appId);
    const existing = this.store.findUser(appId, normalizedOpenId);
    if (existing && hasCompleteLarkDirectoryUser(existing)) {
      return existing;
    }
    if (!this.adapter.resolveUserByOpenId) {
      if (existing) return existing;
      throw new Error("This Paseo daemon does not support Lark Open ID lookup");
    }
    const resolved = await this.adapter.resolveUserByOpenId(config, normalizedOpenId);
    if (!resolved) {
      if (existing) return existing;
      throw new Error(
        `飞书未返回用户 ${normalizedOpenId} 的可见资料，请检查应用通讯录权限范围以及 contact:user.base:readonly、contact:user.id:readonly 权限`,
      );
    }
    const user = (
      await this.store.upsertResolvedUsers(appId, [resolved], new Date().toISOString())
    )[0];
    if (!user) {
      throw new Error(`无法保存飞书联系人：${normalizedOpenId}`);
    }
    return user;
  }

  async refreshUserByOpenId(appId: string, openId: string): Promise<LarkDirectoryUser | null> {
    const normalizedOpenId = openId.trim();
    if (!normalizedOpenId) {
      return null;
    }
    const existing = this.store.findUser(appId, normalizedOpenId);
    if (existing && hasCompleteLarkDirectoryUser(existing)) {
      return existing;
    }
    if (!this.adapter.resolveUserByOpenId) {
      return existing;
    }
    try {
      return await this.resolveUserByOpenId(appId, normalizedOpenId);
    } catch {
      return existing;
    }
  }

  async resolveChats(appId: string, query: string): Promise<LarkDirectoryChat[]> {
    const normalizedQuery = query.trim();
    if (!normalizedQuery) {
      throw new Error("A Lark group name or group ID is required");
    }
    const config = this.requireConfig(appId);
    if (!this.adapter.resolveChats) {
      throw new Error("This Paseo daemon does not support Lark group lookup");
    }
    const userAccessToken = await this.userOAuthService.getValidUserAccessToken(
      appId,
      PASEO_LARK_CHAT_LOOKUP_USER_SCOPES,
    );
    const resolved = await this.adapter.resolveChats(config, normalizedQuery, userAccessToken);
    if (resolved.length === 0) {
      throw new Error(`No visible Lark group found for: ${normalizedQuery}`);
    }
    return await this.store.upsertChats(appId, resolved, new Date().toISOString());
  }

  async scanRecentPrivateUsers(
    appId: string,
    range: LarkDirectoryPrivateUserScanRange,
  ): Promise<LarkDirectoryRecentPrivateUser[]> {
    const config = this.requireConfig(appId);
    if (!this.adapter.searchPrivateMessagesAsUser) {
      throw new Error("当前飞书连接不支持扫描最近私聊用户");
    }
    const oauth = this.userOAuthService.getStatus(appId);
    const userAccessToken = await this.userOAuthService.getValidUserAccessToken(
      appId,
      PASEO_LARK_PRIVATE_MESSAGE_SCAN_USER_SCOPES,
    );
    const now = new Date();
    const scanRange = resolveLarkDirectoryPrivateUserScanRange(range, now.getTime());
    const rawMessages = await this.adapter.searchPrivateMessagesAsUser(
      config,
      scanRange,
      userAccessToken,
    );
    return collectRecentLarkPrivateUsers({
      appId,
      rawMessages,
      currentUserOpenId: oauth.openId,
      directory: this.store.getState(),
      now: now.toISOString(),
    });
  }

  async scanGroupUsers(
    appId: string,
    chatId: string,
    range: LarkDirectoryGroupUserScanRange,
  ): Promise<{
    users: LarkDirectoryUser[];
    candidates: LarkDirectoryRecentGroupUser[];
    scannedMessageCount: number;
  }> {
    const config = this.requireConfig(appId);
    const normalizedChatId = chatId.trim();
    if (!normalizedChatId) {
      throw new Error("请选择要扫描的飞书群");
    }
    if (
      !Number.isSafeInteger(range.lookbackMinutes) ||
      range.lookbackMinutes < 1 ||
      range.lookbackMinutes > 10_080
    ) {
      throw new Error("群用户扫描时间范围必须在 1 分钟到 7 天之间");
    }
    const hasStartTime = range.startTime != null;
    const hasEndTime = range.endTime != null;
    if (hasStartTime !== hasEndTime) {
      throw new Error("群用户扫描开始时间和结束时间必须同时提供");
    }
    const now = new Date();
    const endTime = hasEndTime ? range.endTime! : Math.floor(now.getTime() / 1_000);
    const startTime = hasStartTime ? range.startTime! : endTime - range.lookbackMinutes * 60;
    if (
      !Number.isSafeInteger(startTime) ||
      !Number.isSafeInteger(endTime) ||
      endTime <= startTime
    ) {
      throw new Error("群用户扫描结束时间必须晚于开始时间");
    }
    if (endTime - startTime > 10_080 * 60) {
      throw new Error("群用户扫描时间范围不能超过 7 天");
    }
    if (!this.adapter.listChatMessages) {
      throw new Error("当前飞书连接不支持使用机器人身份读取群历史消息");
    }
    const rawMessages = await this.adapter.listChatMessages(config, normalizedChatId, {
      startTime,
      endTime,
      pageSize: 0,
    });
    const messagesById = new Map<string, unknown>();
    const threadIds = new Set<string>();
    const collectMessage = (rawMessage: unknown) => {
      const event = normalizeLarkApiMessage(rawMessage, normalizedChatId);
      if (!event) return;
      if (
        event.createTime != null &&
        (event.createTime < startTime * 1_000 || event.createTime > endTime * 1_000)
      ) {
        return;
      }
      messagesById.set(event.messageId, rawMessage);
      if (event.threadId) threadIds.add(event.threadId);
    };
    for (const rawMessage of rawMessages) collectMessage(rawMessage);
    if (this.adapter.listThreadMessages) {
      for (const threadId of threadIds) {
        const threadMessages = await this.adapter.listThreadMessages(config, threadId, {
          pageSize: 0,
        });
        for (const rawMessage of threadMessages) collectMessage(rawMessage);
      }
    }
    const collected = collectLarkGroupDirectoryUsers({
      appId,
      rawMessages: [...messagesById.values()],
    });
    const candidates = collected.candidates.map((candidate) => ({
      appId,
      ...candidate,
      inDirectory: this.store.findUser(appId, candidate.openId) !== null,
    }));
    return { users: [], candidates, scannedMessageCount: collected.scannedMessageCount };
  }

  async addRecentPrivateUser(
    appId: string,
    input: {
      openId: string;
      displayName: string | null;
      firstMessageContent: string;
      firstMessageAt: string;
    },
  ): Promise<LarkDirectoryUser> {
    this.requireConfig(appId);
    const observed = await this.store.observeUser(
      appId,
      {
        openId: input.openId.trim(),
        displayName: input.displayName,
        firstMessageContent: input.firstMessageContent,
        firstMessageAt: input.firstMessageAt,
      },
      new Date().toISOString(),
    );
    return (await this.refreshUserByOpenId(appId, observed.openId)) ?? observed;
  }

  async refreshChatById(
    appId: string,
    chatId: string,
    options: { force?: boolean } = {},
  ): Promise<LarkDirectoryChat | null> {
    const normalizedChatId = chatId.trim();
    if (!normalizedChatId) {
      return null;
    }
    const existing = this.store.findChat(appId, normalizedChatId);
    const updatedAt = existing ? Date.parse(existing.updatedAt) : Number.NaN;
    if (
      existing &&
      !options.force &&
      Number.isFinite(updatedAt) &&
      Date.now() - updatedAt < DIRECTORY_CHAT_REFRESH_INTERVAL_MS
    ) {
      return existing;
    }
    const config = this.requireConfig(appId);
    if (!this.adapter.resolveChats) {
      return existing;
    }
    const userAccessToken = await this.userOAuthService.getValidUserAccessToken(
      appId,
      PASEO_LARK_CHAT_LOOKUP_USER_SCOPES,
    );
    const resolved = await this.adapter.resolveChats(config, normalizedChatId, userAccessToken);
    const chat =
      resolved.find((entry) => entry.chatId.trim() === normalizedChatId) ?? resolved[0] ?? null;
    if (!chat) {
      return existing;
    }
    return (await this.store.upsertChats(appId, [chat], new Date().toISOString()))[0] ?? existing;
  }

  async observeChats(
    appId: string,
    chats: readonly { groupId: string; chatId: string; name: string }[],
  ): Promise<LarkDirectoryChat[]> {
    return await this.store.upsertChats(appId, chats, new Date().toISOString());
  }

  async observeUser(
    appId: string,
    openId: string,
    displayName?: string | null,
    email?: string | null,
    firstMessage?: { content: string; createTime: number | null },
  ): Promise<LarkDirectoryUser> {
    const now = new Date().toISOString();
    return await this.store.observeUser(
      appId,
      {
        openId,
        displayName,
        email,
        firstMessageContent: firstMessage?.content ?? null,
        firstMessageAt: firstMessage
          ? toLarkDirectoryMessageTime(firstMessage.createTime, now)
          : null,
      },
      now,
    );
  }

  async updateUser(
    appId: string,
    openId: string,
    input: { displayName: string | null; email: string | null },
  ): Promise<LarkDirectoryUser> {
    if (!this.channelStore.getBots().some((entry) => entry.config.appId === appId)) {
      throw new Error(`Lark bot App ID is not configured: ${appId}`);
    }
    const user = await this.store.updateUser(appId, openId, input, new Date().toISOString());
    if (!user) {
      throw new Error(`Lark contact not found: ${openId}`);
    }
    return user;
  }

  async createUser(
    appId: string,
    openId: string,
    input: { displayName: string | null; email: string | null },
  ): Promise<LarkDirectoryUser> {
    this.requireConfiguredBot(appId);
    return await this.store.createUser(appId, openId, input, new Date().toISOString());
  }

  async deleteUsers(appId: string, openIds: readonly string[]): Promise<string[]> {
    this.requireConfiguredBot(appId);
    return await this.store.deleteUsers(appId, openIds);
  }

  async clearFirstMessageContents(appId: string): Promise<number> {
    this.requireConfiguredBot(appId);
    return await this.store.clearFirstMessageContents(appId, new Date().toISOString());
  }

  private requireConfiguredBot(appId: string): void {
    if (!this.channelStore.getBots().some((entry) => entry.config.appId === appId)) {
      throw new Error(`Lark bot App ID is not configured: ${appId}`);
    }
  }

  private requireConfig(appId: string): StoredLarkChannelConfig {
    const bot = this.channelStore.getBots().find((entry) => entry.config.appId === appId);
    if (!bot) {
      throw new Error(`Lark bot App ID is not configured: ${appId}`);
    }
    if (!bot.config.appSecret) {
      throw new Error(`Lark bot App Secret is missing for App ID: ${appId}`);
    }
    return bot.config;
  }
}

import * as lark from "@larksuiteoapi/node-sdk";
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import type pino from "pino";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import {
  normalizeLarkMessageEvent,
  type LarkChatBot,
  type NormalizedLarkMessageEvent,
} from "./lark-message-format.js";
import {
  mapLarkChatSearchResults,
  mapLegacyLarkChatSearchResults,
} from "./lark-chat-search-results.js";
import {
  larkApiResultError,
  mapLarkRequestsWithConcurrency,
  withLarkRateLimitRetry,
  withLarkReadRetry,
} from "./lark-api-request.js";
import { resolveLarkDirectoryUserIdentity } from "./lark-directory-user-resolution.js";
import { collectLarkPrivateMessageIds } from "./lark-private-message-search-windows.js";
import { searchLarkUserMentions } from "./lark-user-mention-search.js";
import { LarkSubstituteRelayChats } from "./lark-substitute-relay-chat.js";
import { createLarkSdkLogger, safeLarkTransportError } from "./lark-sdk-logger.js";
import { createLarkSdkHttp } from "./lark-sdk-http.js";
import { normalizeReactionEvent } from "./agent-dock/reactions.js";
import {
  LarkSdkTransport,
  normalizeLarkCardAction,
  normalizeLarkMessageDeleted,
  LARK_CARD_UNAVAILABLE,
} from "./lark-sdk-transport.js";
import type {
  LarkTransportClientFeatures,
  LarkCardEventHandlers,
  LarkSendMessageInput,
  LarkUploadFileInput,
} from "./lark-transport-types.js";

export interface LarkChannelBotInfo {
  openId: string;
  appId: string;
  name?: string;
  avatarUrl?: string;
}

export interface LarkChannelEventSubscription {
  close(): void;
}

export interface LarkThreadReplyResult {
  threadId: string | null;
  messageId: string | null;
}

export interface LarkMessageListOptions {
  pageSize?: number;
  sortType?: "ByCreateTimeAsc" | "ByCreateTimeDesc";
}

export interface LarkChatMessageListOptions extends LarkMessageListOptions {
  startTime?: number;
  endTime?: number;
}

export interface LarkUserMessageSearchOptions {
  startTime: number;
  endTime: number;
}

export interface LarkMessageGetOptions {
  userCardContent?: boolean;
}

export interface LarkResolvedUser {
  email: string | null;
  openId: string;
  displayName?: string | null;
}

export interface LarkResolvedChat {
  groupId: string;
  chatId: string;
  name: string;
}

export interface LarkChannelClientAdapter extends LarkTransportClientFeatures {
  testConnection(config: StoredLarkChannelConfig): Promise<LarkChannelBotInfo>;
  startEvents(
    config: StoredLarkChannelConfig,
    handler: (event: NormalizedLarkMessageEvent) => Promise<void>,
    cardHandlers?: LarkCardEventHandlers,
  ): Promise<LarkChannelEventSubscription>;
  sendText(config: StoredLarkChannelConfig, chatId: string, text: string): Promise<void>;
  sendTextWithResult?(
    config: StoredLarkChannelConfig,
    chatId: string,
    text: string,
  ): Promise<LarkThreadReplyResult>;
  replyToMessageInThread(
    config: StoredLarkChannelConfig,
    messageId: string,
    text: string,
  ): Promise<LarkThreadReplyResult>;
  replyInThread(
    config: StoredLarkChannelConfig,
    messageId: string,
    text: string,
  ): Promise<LarkThreadReplyResult>;
  listChatBots(config: StoredLarkChannelConfig, chatId: string): Promise<LarkChatBot[]>;
  listChatMembers?(
    config: StoredLarkChannelConfig,
    chatId: string,
  ): Promise<{ id: string; kind: "user"; name?: string }[]>;
  listBotChats?(config: StoredLarkChannelConfig): Promise<LarkResolvedChat[]>;
  addBotToChat?(
    config: StoredLarkChannelConfig,
    chatId: string,
    appId: string,
    userAccessToken: string,
  ): Promise<void>;
  createSubstituteRelayChat?(
    config: StoredLarkChannelConfig,
    input: {
      name: string;
      authorizedUserOpenId: string;
      peerOpenId: string;
      botAppId: string;
    },
    userAccessToken: string,
  ): Promise<string>;
  searchPrivateMessagesAsUser?(
    config: StoredLarkChannelConfig,
    options: LarkUserMessageSearchOptions,
    userAccessToken: string,
  ): Promise<unknown[]>;
  searchGroupMentionsAsUser?(
    config: StoredLarkChannelConfig,
    options: LarkUserMessageSearchOptions,
    authorizedUserOpenId: string,
    userAccessToken: string,
  ): Promise<unknown[]>;
  getMessage(
    config: StoredLarkChannelConfig,
    messageId: string,
    options?: LarkMessageGetOptions,
  ): Promise<unknown | null>;
  getMessageAsUser?(
    config: StoredLarkChannelConfig,
    messageId: string,
    userAccessToken: string,
  ): Promise<unknown | null>;
  getMessageItems?(
    config: StoredLarkChannelConfig,
    messageId: string,
    options?: LarkMessageGetOptions,
  ): Promise<unknown[]>;
  downloadResource?(
    config: StoredLarkChannelConfig,
    messageId: string,
    key: string,
    type: "file" | "image",
  ): Promise<Readable>;
  downloadResourceAsUser?(
    config: StoredLarkChannelConfig,
    messageId: string,
    key: string,
    type: "file" | "image",
    userAccessToken: string,
  ): Promise<Readable>;
  listThreadMessages(
    config: StoredLarkChannelConfig,
    threadId: string,
    options?: LarkMessageListOptions,
  ): Promise<unknown[]>;
  listChatMessages?(
    config: StoredLarkChannelConfig,
    chatId: string,
    options?: LarkChatMessageListOptions,
  ): Promise<unknown[]>;
  listChatMessagesAsUser?(
    config: StoredLarkChannelConfig,
    chatId: string,
    options: LarkChatMessageListOptions | undefined,
    userAccessToken: string,
  ): Promise<unknown[]>;
  resolveUsersByEmails?(
    config: StoredLarkChannelConfig,
    emails: readonly string[],
  ): Promise<LarkResolvedUser[]>;
  resolveUserByOpenId?(
    config: StoredLarkChannelConfig,
    openId: string,
  ): Promise<LarkResolvedUser | null>;
  searchUsers?(
    config: StoredLarkChannelConfig,
    query: string,
    userAccessToken: string,
  ): Promise<LarkResolvedUser[]>;
  resolveChats?(
    config: StoredLarkChannelConfig,
    query: string,
    userAccessToken: string,
  ): Promise<LarkResolvedChat[]>;
}

function requireCredentials(config: StoredLarkChannelConfig): { appId: string; appSecret: string } {
  if (!config.appId || !config.appSecret) {
    throw new Error("Lark App ID and App Secret are required");
  }
  return { appId: config.appId, appSecret: config.appSecret };
}

function resolveDomain(domain: StoredLarkChannelConfig["domain"]): lark.Domain {
  return domain === "lark" ? lark.Domain.Lark : lark.Domain.Feishu;
}

function createClient(config: StoredLarkChannelConfig, requestTimeoutMs?: number): lark.Client {
  const credentials = requireCredentials(config);
  return new lark.Client({
    ...credentials,
    appType: lark.AppType.SelfBuild,
    domain: resolveDomain(config.domain),
    logger: createLarkSdkLogger(),
    httpInstance: createLarkSdkHttp(
      requestTimeoutMs === undefined
        ? lark.defaultHttpInstance
        : {
            request: (options) =>
              lark.defaultHttpInstance.request({ ...options, timeout: requestTimeoutMs }),
          },
    ),
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function recordString(
  record: Record<string, unknown> | null | undefined,
  key: string,
): string | null {
  const value = record?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function describeLarkError(error: unknown): Error {
  return safeLarkTransportError(error);
}

function assertSuccess(result: { code?: number; msg?: string }): void {
  const error = larkApiResultError(result);
  if (error) throw safeLarkTransportError(error);
}

const LARK_MESSAGE_LIST_MAX_PAGE_SIZE = 50;
const LARK_PRIVATE_MESSAGE_DETAIL_CONCURRENCY = 8;
const LARK_CARD_DETAIL_CONCURRENCY = 4;

function wantsAllMessages(pageSize: number): boolean {
  return pageSize <= 0 || !Number.isFinite(pageSize);
}

type LarkGetParams = Record<string, string | number | boolean | undefined>;
interface LarkGetResult {
  code?: number;
  msg?: string;
  data?: { items?: unknown[]; page_token?: string } & Record<string, unknown>;
}

async function larkGet(
  client: lark.Client,
  url: string,
  params: LarkGetParams,
  requestOptions?: unknown,
): Promise<LarkGetResult> {
  // The generated SDK message.list helper can attach an empty GET body. Some
  // Feishu gateways reject that before the OpenAPI handler runs. Use the SDK's
  // generic request path, matching botmux, so GETs are sent without a body while
  // still using the SDK token/cache/auth plumbing.
  return withLarkReadRetry(async () => {
    try {
      return (await (
        client as unknown as {
          request(input: unknown, options?: unknown): Promise<unknown>;
        }
      ).request(
        {
          method: "GET",
          url,
          params,
        },
        requestOptions,
      )) as LarkGetResult;
    } catch (error) {
      throw describeLarkError(error);
    }
  });
}

function getPageSize(pageSize: number, unlimited: boolean): number {
  return unlimited
    ? LARK_MESSAGE_LIST_MAX_PAGE_SIZE
    : Math.min(Math.max(Math.floor(pageSize), 1), LARK_MESSAGE_LIST_MAX_PAGE_SIZE);
}

function messageListItems(result: { data?: { items?: unknown[] } }): unknown[] {
  return Array.isArray(result.data?.items) ? result.data.items : [];
}

export class OfficialLarkChannelClientAdapter implements LarkChannelClientAdapter {
  private readonly substituteRelayChats = new LarkSubstituteRelayChats();

  private readonly logger: pino.Logger;

  constructor(options: { logger: pino.Logger }) {
    this.logger = options.logger.child({ module: "lark-client-adapter" });
  }

  async testConnection(config: StoredLarkChannelConfig): Promise<LarkChannelBotInfo> {
    const credentials = requireCredentials(config);
    const client = createClient(config);
    try {
      const result = await client.request<{
        code?: number;
        msg?: string;
        bot?: {
          open_id?: string;
          app_name?: string;
          avatar_url?: string;
        };
      }>({
        method: "GET",
        url: "/open-apis/bot/v3/info",
      });
      assertSuccess(result);
      const openId = result.bot?.open_id;
      if (!openId) {
        throw new Error("Lark bot info response is missing open_id");
      }
      return {
        openId,
        appId: credentials.appId,
        ...(result.bot?.app_name ? { name: result.bot.app_name } : {}),
        ...(result.bot?.avatar_url ? { avatarUrl: result.bot.avatar_url } : {}),
      };
    } catch (error) {
      throw describeLarkError(error);
    }
  }

  async startEvents(
    config: StoredLarkChannelConfig,
    handler: (event: NormalizedLarkMessageEvent) => Promise<void>,
    cardHandlers?: LarkCardEventHandlers,
  ): Promise<LarkChannelEventSubscription> {
    const credentials = requireCredentials(config);
    const wsClient = new lark.WSClient({
      ...credentials,
      domain: resolveDomain(config.domain),
      loggerLevel: lark.LoggerLevel.info,
      logger: createLarkSdkLogger(this.logger),
      httpInstance: createLarkSdkHttp(lark.defaultHttpInstance),
      onError: (err) => {
        createLarkSdkLogger(this.logger).error(err);
      },
      onReady: () => {
        this.logger.info({ appId: credentials.appId }, "Lark WebSocket client ready");
      },
    });
    const dispatcher = new lark.EventDispatcher({
      encryptKey: config.encryptKey ?? undefined,
      verificationToken: config.verificationToken ?? undefined,
      logger: createLarkSdkLogger(this.logger),
    }).register({
      "im.message.receive_v1": async (event: unknown) => {
        const normalized = normalizeLarkMessageEvent(event);
        if (!normalized) {
          this.logger.debug("Ignoring unsupported Lark event");
          return;
        }
        await handler(normalized);
      },
      "card.action.trigger": async (event: unknown) => {
        const action = normalizeLarkCardAction(event, credentials.appId);
        if (!action || !cardHandlers) return LARK_CARD_UNAVAILABLE;
        try {
          return await cardHandlers.onCardAction(action);
        } catch {
          return LARK_CARD_UNAVAILABLE;
        }
      },
      "im.message.recalled_v1": async (event: unknown) => {
        const normalized = normalizeLarkMessageDeleted(event, credentials.appId);
        if (normalized) await cardHandlers?.onMessageDeleted?.(normalized);
      },
      "im.message.reaction.created_v1": async (event: unknown) => {
        const normalized = normalizeReactionEvent({ event });
        if (normalized)
          await cardHandlers?.onReaction?.({ ...normalized, appId: credentials.appId });
      },
    });
    await wsClient.start({ eventDispatcher: dispatcher });
    this.logger.info(
      { appId: credentials.appId, domain: config.domain },
      "Lark WebSocket event subscription started",
    );
    return {
      close: () => {
        wsClient.close({ force: true });
      },
    };
  }

  async sendText(config: StoredLarkChannelConfig, chatId: string, text: string): Promise<void> {
    await this.sendTextWithResult(config, chatId, text);
  }

  async sendTextWithResult(
    config: StoredLarkChannelConfig,
    chatId: string,
    text: string,
  ): Promise<LarkThreadReplyResult> {
    return this.sendMessage(config, {
      chatId,
      msgType: "text",
      content: JSON.stringify({ text }),
      uuid: randomUUID(),
    });
  }

  async replyToMessageInThread(
    config: StoredLarkChannelConfig,
    messageId: string,
    text: string,
  ): Promise<LarkThreadReplyResult> {
    return this.sendMessage(config, {
      chatId: "",
      replyMessageId: messageId,
      msgType: "text",
      content: JSON.stringify({ text }),
      uuid: randomUUID(),
    });
  }

  async replyInThread(
    config: StoredLarkChannelConfig,
    messageId: string,
    text: string,
  ): Promise<LarkThreadReplyResult> {
    return this.replyToMessageInThread(config, messageId, text);
  }

  async sendMessage(
    config: StoredLarkChannelConfig,
    input: LarkSendMessageInput,
  ): Promise<LarkThreadReplyResult> {
    return new LarkSdkTransport(createClient(config)).send(input);
  }
  async deleteMessage(config: StoredLarkChannelConfig, messageId: string): Promise<void> {
    return new LarkSdkTransport(createClient(config)).delete(messageId);
  }
  async uploadFile(config: StoredLarkChannelConfig, input: LarkUploadFileInput): Promise<string> {
    return new LarkSdkTransport(createClient(config)).uploadFile(input);
  }
  async uploadImage(config: StoredLarkChannelConfig, input: { image: Buffer }): Promise<string> {
    const client = createClient(config);
    let imageKey: string | undefined;
    try {
      const result = await client.im.v1.image.create({
        data: { image_type: "message", image: input.image },
      });
      imageKey = result?.image_key;
    } catch (error) {
      throw describeLarkError(error);
    }
    if (!imageKey) throw new Error("Lark image upload response is missing image_key");
    return imageKey;
  }
  async patchCard(
    config: StoredLarkChannelConfig,
    messageId: string,
    card: unknown,
    signal?: AbortSignal,
  ): Promise<void> {
    return new LarkSdkTransport(createClient(config)).patch(messageId, card, signal);
  }
  async createCard(
    config: StoredLarkChannelConfig,
    card: unknown,
    signal?: AbortSignal,
  ): Promise<string> {
    return new LarkSdkTransport(createClient(config)).create(card, signal);
  }
  async streamCardContent(
    config: StoredLarkChannelConfig,
    cardId: string,
    text: string,
    sequence: number,
    uuid: string,
    signal?: AbortSignal,
  ): Promise<void> {
    return new LarkSdkTransport(createClient(config)).content(cardId, text, sequence, uuid, signal);
  }
  async finalizeCard(
    config: StoredLarkChannelConfig,
    cardId: string,
    sequence: number,
    uuid: string,
    summary: string,
    signal?: AbortSignal,
  ): Promise<void> {
    return new LarkSdkTransport(createClient(config)).finalize(
      cardId,
      sequence,
      uuid,
      summary,
      signal,
    );
  }

  async listChatMembers(
    config: StoredLarkChannelConfig,
    chatId: string,
  ): Promise<{ id: string; kind: "user"; name?: string }[]> {
    const client = createClient(config);
    const members: { id: string; kind: "user"; name?: string }[] = [];
    let pageToken: string | undefined;
    const seen = new Set<string>();
    do {
      const result = await larkGet(
        client,
        `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}/members`,
        {
          member_id_type: "open_id",
          page_size: 100,
          ...(pageToken ? { page_token: pageToken } : {}),
        },
      );
      assertSuccess(result);
      for (const item of messageListItems(result)) {
        const raw = asRecord(item);
        const id = recordString(raw, "member_id");
        const name = recordString(raw, "name");
        if (id) members.push({ id, kind: "user", ...(name ? { name } : {}) });
      }
      if (members.length > 500) throw new Error("Lark group member listing exceeds 500 members");
      pageToken = result.data?.page_token;
      if (pageToken && seen.has(pageToken))
        throw new Error("Lark group member pagination did not advance");
      if (pageToken) seen.add(pageToken);
    } while (pageToken);
    return members;
  }

  async listChatBots(config: StoredLarkChannelConfig, chatId: string): Promise<LarkChatBot[]> {
    const client = createClient(config);
    const result = await larkGet(
      client,
      `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}/members/bots`,
      {},
    );
    assertSuccess(result);
    return messageListItems(result).flatMap((item) => {
      const record = asRecord(item);
      const openId = recordString(record, "bot_id");
      const name = recordString(record, "bot_name");
      return openId && name ? [{ openId, name }] : [];
    });
  }

  async listBotChats(config: StoredLarkChannelConfig): Promise<LarkResolvedChat[]> {
    const client = createClient(config);
    const chats: LarkResolvedChat[] = [];
    let pageToken: string | undefined;
    do {
      const result = await larkGet(client, "/open-apis/im/v1/chats", {
        page_size: 100,
        user_id_type: "open_id",
        ...(pageToken ? { page_token: pageToken } : {}),
      });
      assertSuccess(result);
      chats.push(
        ...messageListItems(result).flatMap((item) => {
          const record = asRecord(item);
          const chatId = recordString(record, "chat_id");
          if (!chatId) return [];
          return [
            {
              groupId: chatId,
              chatId,
              name: recordString(record, "name") ?? chatId,
            },
          ];
        }),
      );
      pageToken = result.data?.page_token;
    } while (pageToken);
    return chats;
  }

  async addBotToChat(
    config: StoredLarkChannelConfig,
    chatId: string,
    appId: string,
    userAccessToken: string,
  ): Promise<void> {
    const client = createClient(config);
    try {
      const result = await client.im.v1.chatMembers.create(
        {
          path: { chat_id: chatId },
          params: {
            member_id_type: "app_id",
            succeed_type: 1,
          },
          data: {
            id_list: [appId],
          },
        },
        lark.withUserAccessToken(userAccessToken),
      );
      assertSuccess(result);
    } catch (error) {
      throw describeLarkError(error);
    }
  }

  async createSubstituteRelayChat(
    config: StoredLarkChannelConfig,
    input: {
      name: string;
      authorizedUserOpenId: string;
      peerOpenId: string;
      botAppId: string;
    },
    userAccessToken: string,
  ): Promise<string> {
    return this.substituteRelayChats.resolve(
      createClient(config),
      input,
      userAccessToken,
      config.domain,
    );
  }

  async searchGroupMentionsAsUser(
    config: StoredLarkChannelConfig,
    options: LarkUserMessageSearchOptions,
    authorizedUserOpenId: string,
    userAccessToken: string,
  ): Promise<unknown[]> {
    const client = createClient(config);
    try {
      return await searchLarkUserMentions(
        (input) => client.request(input, lark.withUserAccessToken(userAccessToken)),
        options,
        authorizedUserOpenId,
      );
    } catch (error) {
      throw describeLarkError(error);
    }
  }

  async searchPrivateMessagesAsUser(
    config: StoredLarkChannelConfig,
    options: LarkUserMessageSearchOptions,
    userAccessToken: string,
  ): Promise<unknown[]> {
    const client = createClient(config);
    const retryOptions = {
      onRetry: (
        error: ReturnType<typeof safeLarkTransportError>,
        delayMs: number,
        attempt: number,
      ) => {
        this.logger.warn(
          {
            code: error.code,
            logId: error.logId,
            delayMs,
            attempt,
          },
          "Lark API rate limited private-message scan; waiting before retry",
        );
      },
    };
    try {
      const { messageIds, searchWindowCount } = await collectLarkPrivateMessageIds(
        options,
        async (searchOptions) => {
          const result = await withLarkRateLimitRetry(async () => {
            const response = await client.search.message.create(
              {
                data: {
                  query: "",
                  chat_type: "p2p_chat",
                  start_time: String(searchOptions.startTime),
                  end_time: String(searchOptions.endTime),
                },
                params: {
                  user_id_type: "open_id",
                  page_size: 50,
                  ...(searchOptions.pageToken ? { page_token: searchOptions.pageToken } : {}),
                },
              },
              lark.withUserAccessToken(userAccessToken),
            );
            assertSuccess(response);
            return response;
          }, retryOptions);
          return {
            items: result.data?.items,
            pageToken: result.data?.page_token,
            hasMore: result.data?.has_more,
          };
        },
        (searchWindow) => {
          this.logger.warn(
            {
              startTime: searchWindow.startTime,
              endTime: searchWindow.endTime,
            },
            "Lark private-message search returned a repeated page token",
          );
        },
      );
      const batch = await mapLarkRequestsWithConcurrency(
        messageIds,
        LARK_PRIVATE_MESSAGE_DETAIL_CONCURRENCY,
        async (messageId) =>
          withLarkRateLimitRetry(async () => {
            const result = await client.im.v1.message.get(
              {
                path: { message_id: messageId },
                params: { user_id_type: "open_id", with_sender_name: true },
              },
              lark.withUserAccessToken(userAccessToken),
            );
            assertSuccess(result);
            return result.data?.items?.[0] ?? null;
          }, retryOptions),
      );
      if (batch.errors.length > 0) {
        const messages = batch.values.filter((message): message is NonNullable<typeof message> =>
          Boolean(message),
        );
        this.logger.warn(
          {
            failedCount: batch.errors.length,
            succeededCount: messages.length,
            errors: batch.errors.slice(0, 3).map((error) => ({
              code: error.code,
              logId: error.logId,
              message: error.message,
            })),
          },
          "Some Lark private-message details could not be loaded",
        );
        if (messages.length === 0) throw batch.errors[0];
        this.logger.info(
          {
            searchWindowCount,
            messageIdCount: messageIds.length,
            loadedMessageCount: messages.length,
          },
          "Completed Lark private-message scan with partial message details",
        );
        return messages;
      }
      const messages = batch.values.filter((message): message is NonNullable<typeof message> =>
        Boolean(message),
      );
      this.logger.info(
        {
          searchWindowCount,
          messageIdCount: messageIds.length,
          loadedMessageCount: messages.length,
        },
        "Completed Lark private-message scan",
      );
      return messages;
    } catch (error) {
      throw describeLarkError(error);
    }
  }

  async resolveUsersByEmails(
    config: StoredLarkChannelConfig,
    emails: readonly string[],
  ): Promise<LarkResolvedUser[]> {
    const client = createClient(config);
    try {
      const result = await client.contact.v3.user.batchGetId({
        data: { emails: [...emails] },
        params: { user_id_type: "open_id" },
      });
      assertSuccess(result);
      return (result.data?.user_list ?? []).flatMap((user) =>
        user.email && user.user_id ? [{ email: user.email, openId: user.user_id }] : [],
      );
    } catch (error) {
      throw describeLarkError(error);
    }
  }

  async resolveUserByOpenId(
    config: StoredLarkChannelConfig,
    openId: string,
  ): Promise<LarkResolvedUser | null> {
    const client = createClient(config);
    try {
      const result = await client.contact.v3.user.get({
        path: { user_id: openId },
        params: { user_id_type: "open_id" },
      });
      assertSuccess(result);
      return resolveLarkDirectoryUserIdentity({
        requestedOpenId: openId,
        user: result.data?.user,
      });
    } catch (error) {
      throw describeLarkError(error);
    }
  }

  async searchUsers(
    config: StoredLarkChannelConfig,
    query: string,
    userAccessToken: string,
  ): Promise<LarkResolvedUser[]> {
    const client = createClient(config);
    try {
      const result = (await (
        client as unknown as { request(input: unknown, options?: unknown): Promise<unknown> }
      ).request(
        {
          method: "POST",
          url: `${client.domain}/open-apis/search/v1/user`,
          data: { query, page_size: "20" },
        },
        lark.withUserAccessToken(userAccessToken),
      )) as {
        code?: number;
        msg?: string;
        data?: {
          users?: Array<{
            open_id?: string;
            user_id?: string;
            name?: string;
            email?: string;
          }>;
          items?: Array<{
            open_id?: string;
            user_id?: string;
            name?: string;
            email?: string;
          }>;
        };
      };
      assertSuccess(result);
      return [...(result.data?.users ?? result.data?.items ?? [])].flatMap((user) => {
        const openId = user.open_id ?? user.user_id;
        return openId
          ? [
              {
                openId,
                displayName: user.name?.trim() || null,
                email: user.email?.trim() || null,
              },
            ]
          : [];
      });
    } catch (error) {
      throw describeLarkError(error);
    }
  }

  async resolveChats(
    config: StoredLarkChannelConfig,
    query: string,
    userAccessToken: string,
  ): Promise<LarkResolvedChat[]> {
    const client = createClient(config);
    try {
      if (/^oc_[A-Za-z0-9_-]+$/u.test(query)) {
        const result = await client.im.v1.chat.get(
          { path: { chat_id: query } },
          lark.withUserAccessToken(userAccessToken),
        );
        assertSuccess(result);
        const name = result.data?.name?.trim() || query;
        return [
          {
            groupId: query,
            chatId: query,
            name,
          },
        ];
      }
      let chats: LarkResolvedChat[];
      try {
        const result = await client.im.v2.chat.search(
          {
            data: { query },
            params: { page_size: 100, user_id_type: "open_id" },
          },
          lark.withUserAccessToken(userAccessToken),
        );
        assertSuccess(result);
        chats = mapLarkChatSearchResults(result.data?.items ?? []);
      } catch (error) {
        this.logger.debug(
          { error: describeLarkError(error).message },
          "Falling back to legacy Lark group search for an existing user grant",
        );
        const legacyResult = await client.im.v1.chat.search(
          {
            params: { query, page_size: 100, user_id_type: "open_id" },
          },
          lark.withUserAccessToken(userAccessToken),
        );
        assertSuccess(legacyResult);
        chats = mapLegacyLarkChatSearchResults(legacyResult.data?.items ?? []);
      }
      const exact = chats.filter((chat) => chat.name.trim() === query);
      return exact.length > 0 ? exact : chats;
    } catch (error) {
      throw describeLarkError(error);
    }
  }

  async getMessage(
    config: StoredLarkChannelConfig,
    messageId: string,
    options: LarkMessageGetOptions = {},
  ): Promise<unknown | null> {
    return (await this.getMessageItems(config, messageId, options))[0] ?? null;
  }

  async getMessageAsUser(
    config: StoredLarkChannelConfig,
    messageId: string,
    userAccessToken: string,
  ): Promise<unknown | null> {
    const client = createClient(config);
    try {
      return await withLarkRateLimitRetry(async () => {
        const result = await larkGet(
          client,
          `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`,
          { user_id_type: "open_id", with_sender_name: true },
          lark.withUserAccessToken(userAccessToken),
        );
        assertSuccess(result);
        return messageListItems(result)[0] ?? null;
      });
    } catch (error) {
      throw describeLarkError(error);
    }
  }
  async getMessageItems(
    config: StoredLarkChannelConfig,
    messageId: string,
    options: LarkMessageGetOptions = {},
  ): Promise<unknown[]> {
    const client = createClient(config);
    const result = await larkGet(
      client,
      `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`,
      options.userCardContent ? { card_msg_content_type: "user_card_content" } : {},
    );
    assertSuccess(result);
    return messageListItems(result);
  }

  async downloadResource(
    config: StoredLarkChannelConfig,
    messageId: string,
    key: string,
    type: "file" | "image",
  ): Promise<Readable> {
    const client = createClient(config);
    const result = await client.im.v1.messageResource.get({
      path: { message_id: messageId, file_key: key },
      params: { type },
    });
    return result.getReadableStream();
  }

  async downloadResourceAsUser(
    config: StoredLarkChannelConfig,
    messageId: string,
    key: string,
    type: "file" | "image",
    userAccessToken: string,
  ): Promise<Readable> {
    if (!userAccessToken?.trim()) throw new Error("Lark user access token is required");
    const client = createClient(config, 15_000);
    try {
      const result = await client.im.v1.messageResource.get(
        {
          path: { message_id: messageId, file_key: key },
          params: { type },
        },
        lark.withUserAccessToken(userAccessToken),
      );
      return result.getReadableStream();
    } catch (error) {
      throw describeLarkError(error);
    }
  }

  async listThreadMessages(
    config: StoredLarkChannelConfig,
    threadId: string,
    options: LarkMessageListOptions = {},
  ): Promise<unknown[]> {
    const client = createClient(config);
    const pageSize = options.pageSize ?? 0;
    const unlimited = wantsAllMessages(pageSize);
    const items: unknown[] = [];
    let pageToken: string | undefined;
    do {
      const result = await larkGet(client, "/open-apis/im/v1/messages", {
        container_id_type: "thread",
        container_id: threadId,
        page_size: getPageSize(pageSize, unlimited),
        sort_type: options.sortType ?? "ByCreateTimeAsc",
        with_sender_name: "true",
        ...(pageToken ? { page_token: pageToken } : {}),
      });
      assertSuccess(result);
      items.push(...messageListItems(result));
      pageToken = result.data?.page_token;
      if (!unlimited && items.length >= pageSize) {
        break;
      }
    } while (pageToken);
    return unlimited ? items : items.slice(0, pageSize);
  }

  async listChatMessages(
    config: StoredLarkChannelConfig,
    chatId: string,
    options: LarkChatMessageListOptions = {},
  ): Promise<unknown[]> {
    const client = createClient(config);
    return this.listChatMessagesWithClient(client, chatId, options);
  }

  async listChatMessagesAsUser(
    config: StoredLarkChannelConfig,
    chatId: string,
    options: LarkChatMessageListOptions = {},
    userAccessToken: string,
  ): Promise<unknown[]> {
    const client = createClient(config);
    return this.listChatMessagesWithClient(
      client,
      chatId,
      options,
      lark.withUserAccessToken(userAccessToken),
    );
  }

  private async listChatMessagesWithClient(
    client: lark.Client,
    chatId: string,
    options: LarkChatMessageListOptions,
    requestOptions?: unknown,
  ): Promise<unknown[]> {
    const pageSize = options.pageSize ?? 0;
    const unlimited = wantsAllMessages(pageSize);
    const items: unknown[] = [];
    let pageToken: string | undefined;
    do {
      const result = await larkGet(
        client,
        "/open-apis/im/v1/messages",
        {
          container_id_type: "chat",
          container_id: chatId,
          page_size: getPageSize(pageSize, unlimited),
          sort_type: options.sortType ?? "ByCreateTimeAsc",
          with_sender_name: "true",
          ...(options.startTime !== undefined ? { start_time: options.startTime } : {}),
          ...(options.endTime !== undefined ? { end_time: options.endTime } : {}),
          ...(pageToken ? { page_token: pageToken } : {}),
        },
        requestOptions,
      );
      assertSuccess(result);
      const page = await mapLarkRequestsWithConcurrency(
        messageListItems(result).map((message, index) => ({ message, index })),
        LARK_CARD_DETAIL_CONCURRENCY,
        async ({ message, index }) => ({
          index,
          message: await this.readFullCardMessage(client, message, requestOptions),
        }),
      );
      items.push(
        ...page.values.sort((left, right) => left.index - right.index).map((item) => item.message),
      );
      pageToken = result.data?.page_token;
      if (!unlimited && items.length >= pageSize) break;
    } while (pageToken);
    return unlimited ? items : items.slice(0, pageSize);
  }

  private async readFullCardMessage(
    client: lark.Client,
    value: unknown,
    requestOptions?: unknown,
  ): Promise<unknown> {
    const message = asRecord(value);
    const messageId = recordString(message, "message_id");
    if (recordString(message, "msg_type") !== "interactive" || !messageId) return value;
    try {
      // List responses can contain only a client-upgrade placeholder. Keep the
      // listing's sender metadata and use the same bot/user authority for details.
      const result = await larkGet(
        client,
        `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`,
        { card_msg_content_type: "user_card_content" },
        requestOptions,
      );
      assertSuccess(result);
      const full = messageListItems(result)
        .map(asRecord)
        .find((item) => recordString(item, "message_id") === messageId);
      const body = asRecord(full?.body);
      if (!recordString(body, "content")) return value;
      return { ...message, body: { ...asRecord(message?.body), ...body } };
    } catch (error) {
      this.logger.warn(
        { err: describeLarkError(error), messageId },
        "Failed to read full Lark card content",
      );
      return value;
    }
  }
}

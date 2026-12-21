import { crc32 } from "node:zlib";
import { isLarkProtocolAuthorizationFailure } from "./authorization-error.js";
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { WebSocket } from "ws";
import type { LarkAvatarCredentials } from "../types.js";
import type {
  LarkUserChat,
  LarkUserChatProgress,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { CookieJar } from "./auth.js";
import { generateAccessKey, generateLongRequestId, generateRequestId } from "./ids.js";
import {
  decodeChatMembersResponse,
  encodePullChatMembersRequest,
  decodeBatchCopyMessages,
  decodeChatOpenIdsResponse,
  decodeChatsResponse,
  decodePutP2PChatsResponse,
  decodeChattersResponse,
  decodeUserProfileResponse,
  encodeUserProfileRequest,
  decodeContactSearchResponse,
  decodeCompleteFileUploadResponse,
  decodeCreateFileUploadResponse,
  decodeFeedCardsResponse,
  decodeFeedCardsCursor,
  decodeFrame,
  decodePacket,
  decodePullMessagesByIdsResponse,
  decodePullMessagesByPositionsResponse,
  decodePullSidsResponse,
  decodePushMessages,
  decodePutFileResponse,
  decodePutMessageResponse,
  decodePutReadMessagesResponse,
  decodePutReactionResponse,
  decodePutTransmitMessageResponse,
  decodeThreadMessagesResponse,
  decodeThreadsResponse,
  decodeUploadFilePartResponse,
  encodeAckPacket,
  encodeCompleteFileUploadRequest,
  encodeCreateFileUploadRequest,
  encodeHeartbeatPacket,
  encodePacket,
  encodePullChatOpenIdsRequest,
  encodePullChatsRequest,
  encodePutP2PChatsRequest,
  encodePullChattersRequest,
  encodeContactSearchRequest,
  encodePullFeedCardsRequest,
  encodePullMessagesByIdsRequest,
  encodePullMessagesByPositionsRequest,
  encodePullSidsRequest,
  encodePullThreadMessagesRequest,
  encodePullThreadsByIdsRequest,
  encodePutFileMessageRequest,
  encodePutImageMessageRequest,
  encodePutMessageRequest,
  encodePutReadMessagesRequest,
  encodePutReactionRequest,
  encodePutTransmitMessageRequest,
  LarkSearchEntityType,
  type LarkMention,
  type LarkChatInfo,
  type LarkChatterInfo,
  type LarkContactInfo,
  type LarkUserProfileInfo,
  type LarkIncomingMessage,
  type LarkMarkReadInput,
  type LarkMarkReadResult,
} from "./proto.js";
import { getRegion } from "./region.js";
import { LarkThreadBackfill } from "./thread-backfill.js";
import { readGroupHistoryPage, type GroupHistoryPageInput } from "./group-history-page.js";
import {
  readTopicHistoryPage,
  type TopicHistoryPageInput,
  type TopicHistoryPage,
} from "./topic-history-page.js";
import type { ThreadBackfillStateStore } from "./thread-backfill-store.js";
import { LarkCardBackfill } from "./card-backfill.js";
import { LarkStreamingCardMessages } from "./streaming-card-messages.js";
import { LarkPrivateChatNames } from "./private-chat-names.js";
import { readPrivateScanHistory, type PrivateScanHistory } from "./private-scan-history.js";
import {
  downloadPersonalResource,
  type PersonalResourceRequest,
} from "./personal-resource-download.js";

type Fetch = typeof globalThis.fetch;

export interface LarkProtocolStatus {
  state: "connected" | "reconnecting" | "expired";
  error?: string;
}

export interface LarkProtocolLookup {
  chats: Map<string, LarkChatInfo>;
  chatters: Map<string, LarkChatterInfo>;
}

export interface LarkAvailableChat extends LarkChatInfo {
  updateTime: number;
  counterpartId?: string;
}
export interface LarkChatRange {
  startTime?: string;
  endTime?: string;
  groupsOnly?: boolean;
}
export interface LarkChatDirectoryOptions {
  signal?: AbortSignal;
  onProgress?: (progress: LarkUserChatProgress) => void;
}

export interface LarkGroupSearchResult {
  chats: LarkUserChat[];
  complete: boolean;
}

export interface LarkProtocolClientHandlers {
  onMessage(
    message: LarkIncomingMessage,
    meta?: { backfill?: boolean },
  ): boolean | void | Promise<boolean | void>;
  onStatus(status: LarkProtocolStatus): void;
}

export interface LarkUploadedImage {
  imageKey: string;
}

export interface LarkUploadedFile {
  fileKey: string;
  fileName: string;
  fileSize: number;
  fileMime: string;
}

export interface LarkProtocolClientLike {
  listChatMembers?(
    chatId: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ memberIds: string[]; memberCount: number; complete: boolean }>;
  downloadResource?(input: PersonalResourceRequest): Promise<Readable>;
  start(handlers: LarkProtocolClientHandlers): void;
  stop(): void | Promise<void>;
  reconnect(): void;
  sendText(input: {
    chatId: string;
    text: string;
    requestId?: string;
    mentions?: LarkMention[];
    rootId?: string;
    quote?: boolean;
    threadChat?: boolean;
  }): Promise<{ messageId: string }>;
  uploadImage?(input: {
    bytes: Uint8Array;
    fileName: string;
    mimeType: string;
  }): Promise<LarkUploadedImage>;
  uploadFile?(input: {
    bytes: Uint8Array;
    fileName: string;
    mimeType: string;
    partSize?: number;
  }): Promise<LarkUploadedFile>;
  sendImage?(input: {
    chatId: string;
    imageKey: string;
    rootId?: string;
    quote?: boolean;
    threadChat?: boolean;
  }): Promise<{ messageId: string }>;
  sendFile?(input: {
    chatId: string;
    fileKey: string;
    fileName: string;
    fileSize: number;
    fileMime?: string;
    rootId?: string;
    quote?: boolean;
    threadChat?: boolean;
  }): Promise<{ messageId: string }>;
  forwardMessage?(input: {
    chatId: string;
    messageId: string;
    threadId?: string;
    cid?: string;
  }): Promise<{ messageId: string; threadId?: string }>;
  react?(messageId: string, type: string): Promise<{ count: number } | void>;
  /** 将当前账号在指定会话或话题中的未读消息标为已读。 */
  markRead?(input: LarkMarkReadInput): Promise<LarkMarkReadResult>;
  lookup?(chatIds: string[], userIds: string[], signal?: AbortSignal): Promise<LarkProtocolLookup>;
  resolveChatOpenId?(chatId: string, signal?: AbortSignal): Promise<string>;
  resolveUsers?(userIds: string[]): Promise<LarkChatterInfo[]>;
  getUserProfile?(userId: string): Promise<LarkUserProfileInfo>;
  searchUsers?(query: string): Promise<LarkContactInfo[]>;
  searchGroups?(query: string): Promise<LarkGroupSearchResult>;
  createP2PChat?(userId: string): Promise<LarkChatInfo>;
  messagesByIds?(messageIds: string[]): Promise<LarkIncomingMessage[]>;
  listChats?(
    range?: LarkChatRange,
    options?: LarkChatDirectoryOptions,
  ): Promise<LarkAvailableChat[]>;
  syncRecent?(
    sinceMs: number,
    options?: {
      backfill?: boolean;
      chatIds?: string[];
      onMessage?: (message: LarkIncomingMessage) => Promise<boolean>;
    },
  ): Promise<number>;
  history?(
    chatId: string,
    beforePosition: number,
    limit: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]>;
  historyAfter?(
    chatId: string,
    afterPosition: number,
    limit: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]>;
  /** Read main messages and topic replies without invoking the live observer. */
  recentHistory?(
    chatId: string,
    sinceMs: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]>;
  groupHistoryPage?(input: {
    chatId: string;
    limit: number;
    token?: string;
    signal?: AbortSignal;
  }): Promise<{ messages: LarkIncomingMessage[]; nextToken: string | null }>;
  threadHistoryPage?(input: TopicHistoryPageInput): Promise<TopicHistoryPage>;
  privateScanHistory?(
    chatId: string,
    startMs: number,
    endMs: number,
    nowMs: number,
    signal?: AbortSignal,
  ): Promise<PrivateScanHistory>;
  threadHistory?(
    chatId: string,
    threadId: string,
    beforePosition: number,
    limit: number,
    signal?: AbortSignal,
    verifyOwnership?: boolean,
  ): Promise<LarkIncomingMessage[]>;
  threadHistoryAfter?(
    chatId: string,
    threadId: string,
    afterPosition: number,
    limit: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]>;
}

export class LarkProtocolError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "LarkProtocolError";
  }
}

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";
const CMD_PUT_MESSAGE = 5;
const CMD_PUSH_MESSAGES = 6;
const CMD_PULL_MESSAGES = 8;
/** 飞书网页端 PUT_READ_MESSAGES：推进当前账号在指定会话/话题的已读位置。 */
const CMD_PUT_READ_MESSAGES = 40;
const CMD_PULL_MESSAGES_BY_POSITIONS = 43;
const CMD_PULL_CHATS = 64;
/** 飞书 Web 端 chats.PutP2PChatsRequest：按用户 ID 打开或创建私聊（含自己）。 */
const CMD_PUT_P2P_CHATS = 50;
const CMD_PULL_CHATTERS = 46;
/** 飞书 Web 端 messages.PutTransmitMessageRequest 的真实 command（原样转发消息，含卡片）。 */
const CMD_PUT_TRANSMIT_MESSAGE = 51;
const CMD_PULL_FEED = 1000;
const CMD_PUSH_BATCH_COPY = 134;
const CMD_PUSH_SID = 6000;
const CMD_PULL_SIDS = 12001;
/** 飞书 Web 端 reactions.PutReactionRequest 的真实 command（不是 1011）。 */
const CMD_PUT_REACTION = 25;
const HEARTBEAT_MS = 30_000;
const GATEWAY_REQUEST_TIMEOUT_MS = 15_000;
const GATEWAY_SIGNAL_TIMEOUT_MS = 120_000;
const FILE_UPLOAD_PART_SIZE = 4 * 1024 * 1024;
const FILE_UPLOAD_TIMEOUT_MS = 120_000;
const MEDIA_KEY_PATTERN = /^[\w\-.]{1,200}$/;
const FILE_UPLOAD_COMPLETE_CODES: Record<number, string> = {
  0: "SUCCESS",
  1: "MISSING_PART",
  2: "CRC32_FAIL",
  3: "FAIL",
};

const asBuffer = (data: WebSocket.RawData): Buffer => {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
};

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const toMillis = (value: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value < 1_000_000_000_000 ? value * 1000 : value;
};

export class LarkProtocolClient implements LarkProtocolClientLike {
  private readonly credentials: LarkAvatarCredentials;
  private readonly fetcher: Fetch;
  private readonly jar: CookieJar;
  private readonly region;
  private readonly privateNames: LarkPrivateChatNames;
  private handlers?: LarkProtocolClientHandlers;
  private ws?: WebSocket;
  private heartbeat?: NodeJS.Timeout;
  private running = false;
  private downloadLifetime = new AbortController();
  private retryDelay = 2_000;
  private lastStatus?: string;
  private readonly threadBackfill: LarkThreadBackfill;
  private readonly cardBackfill = new LarkCardBackfill(
    (command, payload, signal) => this.gatewayRequest(command, payload, undefined, signal),
    () => {
      throw new LarkProtocolError("LARK_BACKFILL_GAP", "卡片正文读取失败，将从原游标重试");
    },
  );

  private readonly streamingCards = new LarkStreamingCardMessages((messages) =>
    this.cardBackfill.enrich(messages),
  );

  constructor(input: {
    credentials: LarkAvatarCredentials;
    fetcher?: Fetch;
    threadBackfillStore?: ThreadBackfillStateStore;
  }) {
    this.credentials = input.credentials;
    this.fetcher = input.fetcher ?? fetch;
    this.jar = new CookieJar(input.credentials.cookies);
    this.region = getRegion(input.credentials.region);
    this.threadBackfill = new LarkThreadBackfill(
      (command, payload, signal) => this.gatewayRequest(command, payload, undefined, signal),
      () => {
        throw new LarkProtocolError("LARK_BACKFILL_GAP", "话题补拉返回空页，将从原游标重试");
      },
      input.threadBackfillStore,
    );
    this.privateNames = new LarkPrivateChatNames(
      this.credentials.userId,
      (chat, position, signal) => this.historyMetadata(chat.id, position, 100, signal),
      (payload, signal) => this.gatewayRequest(CMD_PULL_CHATTERS, payload, undefined, signal),
    );
  }

  start(handlers: LarkProtocolClientHandlers): void {
    if (this.running) return;
    if (this.downloadLifetime.signal.aborted) this.downloadLifetime = new AbortController();
    this.handlers = handlers;
    this.streamingCards.start();
    this.running = true;
    void this.runLoop();
  }

  stop(): void {
    this.running = false;
    this.downloadLifetime.abort(new Error("个人账号连接已停止，附件下载已取消"));
    this.streamingCards.stop();
    this.clearHeartbeat();
    const ws = this.ws;
    this.ws = undefined;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      try {
        ws.terminate();
      } catch {
        /* already terminated */
      }
    }
  }

  reconnect(): void {
    this.retryDelay = 2_000;
    const ws = this.ws;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    }
  }

  private status(state: LarkProtocolStatus["state"], error?: string): void {
    const signature = `${state}:${error ?? ""}`;
    if (signature === this.lastStatus) return;
    this.lastStatus = signature;
    this.handlers?.onStatus({ state, ...(error ? { error } : {}) });
  }

  private async runLoop(): Promise<void> {
    while (this.running) {
      try {
        const ws = await this.connectOnce();
        if (!this.running) {
          ws.close();
          break;
        }
        await this.waitForClose(ws);
        if (!this.running) break;
        this.status("reconnecting", "WebSocket 已断开");
        this.retryDelay = 10_000;
      } catch (error) {
        if (!this.running) break;
        const message = errorMessage(error);
        if (error instanceof LarkProtocolError && error.code === "LARK_TICKET_FAILED") {
          this.running = false;
          this.status("expired", message);
          break;
        }
        this.status("reconnecting", message);
      }
      await this.sleep(this.retryDelay);
      this.retryDelay = 10_000;
    }
  }

  private async connectOnce(): Promise<WebSocket> {
    const url = await this.buildWsUrl();
    if (!this.running) throw new LarkProtocolError("LARK_STOPPED", "个人账号连接已停止");
    return new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(url, {
        headers: { "user-agent": USER_AGENT },
        handshakeTimeout: 15_000,
      });
      this.ws = ws;
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      ws.once("open", () => {
        if (settled) return;
        if (!this.running) {
          ws.close();
          fail(new Error("Connection stopped"));
          return;
        }
        settled = true;
        this.ws = ws;
        this.retryDelay = 10_000;
        this.status("connected");
        ws.on("message", (data) => {
          void this.handleRawFrame(asBuffer(data));
        });
        ws.on("error", (error) => {
          if (this.ws === ws) this.status("reconnecting", error.message);
        });
        ws.on("close", () => {
          if (this.ws === ws) this.ws = undefined;
          this.clearHeartbeat();
        });
        this.startHeartbeat(ws);
        resolve(ws);
      });
      ws.once("error", (error) => fail(error));
      ws.once("close", () => fail(new Error("WebSocket closed before open")));
    });
  }

  private waitForClose(ws: WebSocket): Promise<void> {
    if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((resolve) => {
      ws.once("close", () => resolve());
    });
  }

  private async sleep(ms: number): Promise<void> {
    const deadline = Date.now() + ms;
    while (this.running && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(250, deadline - Date.now())));
    }
  }

  private startHeartbeat(ws: WebSocket): void {
    this.clearHeartbeat();
    this.heartbeat = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(encodeHeartbeatPacket());
      } catch {
        /* reconnect loop will handle it */
      }
    }, HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  private clearHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }

  private async handleRawFrame(raw: Buffer): Promise<void> {
    let decoded;
    try {
      decoded = decodeFrame(raw);
    } catch {
      return;
    }
    if (!decoded.packet) return;
    const packet = decoded.packet;
    if (packet.sid) {
      const ws = this.ws;
      if (ws?.readyState === WebSocket.OPEN) {
        try {
          ws.send(encodeAckPacket(packet.sid));
        } catch {
          /* ignore */
        }
      }
    }
    const cmd = Number(packet.cmd ?? 0);
    try {
      if (cmd === CMD_PUSH_MESSAGES) {
        const messages = decodePushMessages(packet.payload ?? Buffer.alloc(0));
        await this.cardBackfill.enrich(messages);
        for (const message of messages) {
          await this.streamingCards.accept(message, (final) => this.publishMessage(final));
        }
      } else if (cmd === CMD_PUSH_SID) {
        const sids = [packet.sid, ...(packet.compactedSids ?? []).map(String)].filter(
          (sid): sid is string => Boolean(sid),
        );
        if (sids.length) await this.pullSids([...new Set(sids)]);
      } else if (cmd === CMD_PUSH_BATCH_COPY) {
        await this.handleBatchCopy(packet.payload ?? Buffer.alloc(0));
      }
    } catch {
      // 单条推送解析失败不能打断长连接；下一条消息继续处理。
    }
  }

  private async handleBatchCopy(payload: Buffer): Promise<void> {
    const batch = decodeBatchCopyMessages(payload);
    const have = new Set(batch.messages.map((message) => message.messageId));
    const missing = batch.ids.filter((id) => !have.has(id));
    const pulled = missing.length ? await this.pullMessagesByIds(missing) : [];
    const messages = [...batch.messages, ...pulled]
      .filter((message) => message.fromId)
      .sort((left, right) => left.position - right.position);
    await this.cardBackfill.enrich(messages);
    for (const message of messages)
      await this.streamingCards.accept(message, (final) => this.publishMessage(final));
  }

  private async pullSids(sids: string[]): Promise<void> {
    const payload = await this.gatewayRequest(CMD_PULL_SIDS, encodePullSidsRequest(sids));
    for (const packet of decodePullSidsResponse(payload)) {
      if (Number(packet.cmd ?? 0) !== CMD_PUSH_MESSAGES || !packet.payload?.length) continue;
      const messages = decodePushMessages(packet.payload);
      await this.cardBackfill.enrich(messages);
      for (const message of messages) {
        await this.streamingCards.accept(message, (final) => this.publishMessage(final));
      }
    }
  }

  private async publishMessage(message: LarkIncomingMessage): Promise<boolean | void> {
    return this.handlers?.onMessage(message);
  }

  private async pullMessagesByIds(
    messageIds: string[],
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]> {
    const payload = await this.gatewayRequest(
      CMD_PULL_MESSAGES,
      encodePullMessagesByIdsRequest(messageIds),
      undefined,
      signal,
    );
    return decodePullMessagesByIdsResponse(payload);
  }

  /** 只读：按消息 ID 批量取消息，用于把外部传入的 om_* / 消息 ID 解析成会话内的 root。 */
  async messagesByIds(messageIds: string[], signal?: AbortSignal): Promise<LarkIncomingMessage[]> {
    const ids = messageIds.map((id) => id.trim()).filter(Boolean);
    if (!ids.length) return [];
    const messages = await this.pullMessagesByIds(ids, signal);
    await this.cardBackfill.enrich(messages);
    return messages;
  }

  async resolveUsers(userIds: string[]): Promise<LarkChatterInfo[]> {
    const payload = await this.gatewayRequest(
      CMD_PULL_CHATTERS,
      encodePullChattersRequest(userIds),
    );
    return decodeChattersResponse(payload).filter((user) => userIds.includes(user.id));
  }

  async getUserProfile(userId: string): Promise<LarkUserProfileInfo> {
    if (!/^\d{1,20}$/u.test(userId))
      throw new LarkProtocolError("LARK_PROFILE_QUERY", "用户 ID 无效。");
    const payload = await this.gatewayRequest(
      5031,
      encodeUserProfileRequest(userId),
      undefined,
      AbortSignal.timeout(30000),
    );
    return decodeUserProfileResponse(payload, userId);
  }

  /** Read-only contact search; independent of private message history and chat directories. */
  async listChatMembers(chatId: string, options: { signal?: AbortSignal } = {}) {
    if (!/^\d{1,20}$/u.test(chatId))
      throw new LarkProtocolError("LARK_MEMBERS_QUERY", "群聊 ID 无效。");
    const signal = AbortSignal.any([
      AbortSignal.timeout(120000),
      ...(options.signal ? [options.signal] : []),
    ]);
    const members = new Set<string>();
    const seen = new Set<string>();
    let cursor = "0",
      offset = "",
      orderCursor = "0";
    for (let page = 0; page < 1000; page++) {
      signal.throwIfAborted();
      const payload = await this.gatewayRequest(
        44,
        encodePullChatMembersRequest(chatId, cursor, offset, orderCursor),
        undefined,
        signal,
      );
      if (!payload.length)
        throw new LarkProtocolError(
          "LARK_MEMBERS_INCOMPLETE",
          "群成员返回空响应，不能确认完整名单。",
        );
      const result = decodeChatMembersResponse(payload);
      if (result.degraded)
        throw new LarkProtocolError(
          "LARK_MEMBERS_INCOMPLETE",
          "群成员响应已降级，不能确认完整名单。",
        );
      for (const id of result.memberIds) {
        if (!/^\d{1,20}$/u.test(id))
          throw new LarkProtocolError("LARK_MEMBERS_INCOMPLETE", "群成员包含无效身份 ID。");
        members.add(id);
      }
      const key = JSON.stringify([result.cursor, result.offset, result.orderCursor]);
      if (result.cursor === "0" && !result.offset && result.orderCursor === "0") {
        if (!members.size)
          throw new LarkProtocolError("LARK_MEMBERS_INCOMPLETE", "无法确认当前群成员，请重试。");
        return { memberIds: [...members], memberCount: members.size, complete: true };
      }
      if (seen.has(key))
        throw new LarkProtocolError("LARK_MEMBERS_INCOMPLETE", "群成员分页游标未推进，请重试。");
      seen.add(key);
      cursor = result.cursor;
      offset = result.offset;
      orderCursor = result.orderCursor;
    }
    throw new LarkProtocolError("LARK_MEMBERS_INCOMPLETE", "群成员分页超出安全读取范围，请重试。");
  }

  /** Read-only contact search; independent of private message history and chat directories. */
  async searchUsers(query: string): Promise<LarkContactInfo[]> {
    return (await this.searchDirectory(query, LarkSearchEntityType.USER)).users;
  }

  /** Group names use the search index; numeric IDs read only the specified chat. */
  async searchGroups(query: string): Promise<LarkGroupSearchResult> {
    const trimmed = query.trim();
    if (!trimmed || trimmed.length > 256)
      throw new LarkProtocolError("LARK_GROUP_QUERY", "请输入有效的群名称或群聊 ID。");
    if (!/^\d+$/u.test(trimmed)) {
      const result = await this.searchDirectory(query, LarkSearchEntityType.GROUP_CHAT);
      return { chats: result.groups, complete: result.complete };
    }
    const chats = await this.withDirectoryDeadline(async (signal) => {
      const payload = await this.gatewayRequest(
        CMD_PULL_CHATS,
        encodePullChatsRequest([trimmed]),
        undefined,
        signal,
      );
      if (!payload.length)
        throw new LarkProtocolError("LARK_GROUP_LOOKUP", "群聊 ID 查询未返回有效数据。");
      return decodeChatsResponse(payload)
        .filter((chat) => chat.id === trimmed && (chat.type === 2 || chat.type === 3))
        .map((chat) => ({
          id: chat.id,
          name: chat.name || chat.id,
          type: "group" as const,
          memberCount: chat.memberCount || chat.userCount,
          nameResolved: Boolean(chat.name),
        }));
    });
    return { chats, complete: true };
  }

  /** Open or create a P2P chat with a numeric user ID; also works for the current account. */
  async createP2PChat(userId: string): Promise<LarkChatInfo> {
    const id = userId.trim();
    if (!/^\d+$/u.test(id)) throw new LarkProtocolError("LARK_P2P_CHAT", "请选择有效的飞书用户。");
    return this.withDirectoryDeadline(async (signal) => {
      const payload = await this.gatewayRequest(
        CMD_PUT_P2P_CHATS,
        encodePutP2PChatsRequest([id]),
        undefined,
        signal,
      );
      const chat = decodePutP2PChatsResponse(payload).find(
        (item) => item.id && (item.type === 0 || item.type === 1),
      );
      if (!chat?.id) throw new LarkProtocolError("LARK_P2P_CHAT", "飞书未返回与该用户的私聊会话。");
      return chat;
    });
  }

  private async withDirectoryDeadline<T>(read: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = AbortSignal.timeout(15_000);
    try {
      return await read(signal);
    } catch (error) {
      if (signal.aborted)
        throw new LarkProtocolError("LARK_DIRECTORY_TIMEOUT", "群聊或用户搜索超时，请重试。");
      throw error;
    }
  }

  private async searchDirectory(query: string, entityType: 1 | 3) {
    const trimmed = query.trim();
    if (!trimmed || trimmed.length > 256)
      throw new LarkProtocolError(
        entityType === LarkSearchEntityType.USER ? "LARK_CONTACT_QUERY" : "LARK_GROUP_QUERY",
        "请输入有效的搜索内容。",
      );
    const session = randomUUID();
    const users = new Map<string, LarkContactInfo>();
    const groups = new Map<string, LarkUserChat>();
    const tokens = new Set<string>();
    let token = "";
    const prefix = entityType === LarkSearchEntityType.USER ? "LARK_CONTACT" : "LARK_GROUP";
    // Broad queries such as a colleague's name match hundreds of group chats; paginating all of
    // them exceeds the interactive budget and floods the picker. Keep the first page(s) and mark
    // the result incomplete instead.
    const maxPages = entityType === LarkSearchEntityType.USER ? 10 : 2;
    return this.withDirectoryDeadline(async (signal) => {
      for (let page = 1; page <= maxPages; page++) {
        const payload = await this.gatewayRequest(
          11021,
          encodeContactSearchRequest(trimmed, session, page, token, entityType),
          undefined,
          signal,
        );
        const response = decodeContactSearchResponse(payload);
        if (!response.valid) throw new LarkProtocolError(`${prefix}_SEARCH`, "搜索失败。");
        for (const user of response.users) users.set(user.id, user);
        for (const group of response.groups) groups.set(group.id, group);
        if (!response.hasMore)
          return {
            users: [...users.values()],
            groups: [...groups.values()],
            complete: true,
          };
        if (!response.token || tokens.has(response.token))
          throw new LarkProtocolError(`${prefix}_PAGINATION`, "搜索分页失败。");
        tokens.add(response.token);
        token = response.token;
      }
      if (entityType === LarkSearchEntityType.GROUP_CHAT)
        return { users: [...users.values()], groups: [...groups.values()], complete: false };
      throw new LarkProtocolError(`${prefix}_LIMIT`, "请缩小搜索范围。");
    });
  }

  async lookup(
    chatIds: string[],
    userIds: string[],
    signal?: AbortSignal,
  ): Promise<LarkProtocolLookup> {
    signal?.throwIfAborted();
    const [chats, chatters] = await Promise.all([
      chatIds.length
        ? this.gatewayRequest(CMD_PULL_CHATS, encodePullChatsRequest(chatIds), undefined, signal)
            .then(decodeChatsResponse)
            .catch((error) => {
              if (isLarkProtocolAuthorizationFailure(error)) throw error;
              return [];
            })
        : Promise.resolve([]),
      userIds.length
        ? this.gatewayRequest(
            CMD_PULL_CHATTERS,
            encodePullChattersRequest(userIds),
            undefined,
            signal,
          )
            .then(decodeChattersResponse)
            .catch((error) => {
              if (isLarkProtocolAuthorizationFailure(error)) throw error;
              return [];
            })
        : Promise.resolve([]),
    ]);
    signal?.throwIfAborted();
    return {
      chats: new Map(chats.map((chat) => [chat.id, chat])),
      chatters: new Map(chatters.map((chatter) => [chatter.id, chatter])),
    };
  }

  async resolveChatOpenId(chatId: string, signal?: AbortSignal): Promise<string> {
    if (!/^\d+$/u.test(chatId) || BigInt(chatId) > 9223372036854775807n)
      throw new LarkProtocolError("LARK_CHAT_OPEN_ID", "原群会话 ID 无效");
    // PULL_CHAT_OPEN_ID_BY_IDS in Lark 147.0.7727.149 pb_server.desc.
    const payload = await this.gatewayRequest(
      5922,
      encodePullChatOpenIdsRequest([chatId]),
      undefined,
      signal,
    );
    const ids = new Set(
      decodeChatOpenIdsResponse(payload)
        .filter((entry) => entry.key === chatId && /^oc_[A-Za-z0-9_-]+$/u.test(entry.value))
        .map((entry) => entry.value),
    );
    if (ids.size !== 1)
      throw new LarkProtocolError("LARK_CHAT_OPEN_ID", "无法唯一确认原群的机器人会话 ID");
    return [...ids][0]!;
  }

  async syncRecent(
    sinceMs: number,
    options: {
      backfill?: boolean;
      chatIds?: string[];
      onMessage?: (message: LarkIncomingMessage) => Promise<boolean>;
    } = {},
  ): Promise<number> {
    const cardsPayload = options.chatIds
      ? undefined
      : await this.gatewayRequest(CMD_PULL_FEED, encodePullFeedCardsRequest());
    const cards = cardsPayload ? decodeFeedCardsResponse(cardsPayload) : [];
    const updated = new Map(cards.map((card) => [card.id, toMillis(card.updateTime)]));
    const chatIds = options.chatIds ?? [
      ...new Set(cards.filter((card) => card.type === 1 && card.id).map((card) => card.id)),
    ];
    if (!chatIds.length) return 0;

    const chatsPayload = await this.gatewayRequest(CMD_PULL_CHATS, encodePullChatsRequest(chatIds));
    const chats = decodeChatsResponse(chatsPayload).filter(
      (chat) => chat.lastMessagePosition > 0 || (chat.lastThreadPosition ?? 0) > 0,
    );
    let delivered = 0;
    const failures: unknown[] = [];
    for (const chat of chats) {
      try {
        let pending: LarkIncomingMessage[];
        let commit: (() => Promise<void>) | undefined;
        if (chat.type !== 1) {
          if (options.onMessage) pending = await this.threadBackfill.collect(chat, sinceMs);
          else {
            const result = await this.threadBackfill.collectIncremental(
              chat,
              sinceMs,
              this.downloadLifetime.signal,
            );
            pending = result.messages;
            commit = result.commit;
          }
        } else {
          const updateTime = updated.get(chat.id);
          if (!options.chatIds && sinceMs && updateTime && updateTime < sinceMs) continue;
          pending = await this.collectMainMessages(chat, sinceMs);
        }
        await this.cardBackfill.enrich(pending);
        if (!options.onMessage && pending.some((message) => message.raw.cardStreaming === true))
          throw new LarkProtocolError("LARK_BACKFILL_GAP", "流式卡片尚未完成，将从原游标重试");
        for (const message of pending) {
          const created = await this.streamingCards.accept(message, async (final) =>
            options.onMessage
              ? options.onMessage(final)
              : this.handlers?.onMessage(final, { backfill: options.backfill ?? true }),
          );
          if (created !== false) delivered++;
        }
        await commit?.();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw failures[0];
    return delivered;
  }

  private async collectMainMessages(
    chat: LarkChatInfo,
    sinceMs: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]> {
    const pending: LarkIncomingMessage[] = [];
    // Page to the overlap boundary; a busy chat cannot silently lose messages.
    for (let end = chat.lastMessagePosition; end > 0; ) {
      const start = Math.max(1, end - 99);
      const positions = Array.from({ length: end - start + 1 }, (_, index) => start + index);
      const payload = await this.gatewayRequest(
        CMD_PULL_MESSAGES_BY_POSITIONS,
        encodePullMessagesByPositionsRequest(chat.id, positions),
        undefined,
        signal,
      );
      const messages = decodePullMessagesByPositionsResponse(payload).sort(
        (a, b) => a.position - b.position,
      );
      if (!messages.length)
        throw new LarkProtocolError("LARK_BACKFILL_GAP", "补拉返回空页，将从原游标重试");
      for (const message of messages) {
        const createdAt = toMillis(message.createTime);
        if (sinceMs > 0 && createdAt > 0 && createdAt < sinceMs) continue;
        pending.push(message);
      }
      if (
        sinceMs > 0 &&
        messages.some(
          (message) => toMillis(message.createTime) > 0 && toMillis(message.createTime) < sinceMs,
        )
      )
        break;
      end = start - 1;
    }
    return pending.sort((a, b) => a.position - b.position);
  }

  async listChats(
    range: LarkChatRange = {},
    options: LarkChatDirectoryOptions = {},
  ): Promise<LarkAvailableChat[]> {
    const updateTimes = new Map<string, number>();
    const cursors = new Set<number>();
    let cursor = 0;
    let pages = 0;
    const report = (stage: LarkUserChatProgress["stage"], processed: number, total: number) =>
      options.onProgress?.({ stage, pages, discovered: updateTimes.size, processed, total });
    report("feed", 0, 0);
    for (let page = 0; ; page++) {
      if (page >= 200 || cursors.has(cursor))
        throw new LarkProtocolError("LARK_CHAT_PAGINATION", "会话分页读取未完成，请稍后重试。");
      cursors.add(cursor);
      const payload = await this.gatewayRequest(
        CMD_PULL_FEED,
        encodePullFeedCardsRequest(cursor),
        undefined,
        options.signal,
      );
      for (const card of decodeFeedCardsResponse(payload)) {
        if (card.type !== 1 || !card.id) continue;
        updateTimes.set(
          card.id,
          Math.max(updateTimes.get(card.id) ?? 0, toMillis(card.updateTime)),
        );
      }
      cursor = decodeFeedCardsCursor(payload);
      pages++;
      report("feed", pages, 0);
      if (!cursor) break;
    }
    const start = range.startTime ? Date.parse(range.startTime) : -Infinity;
    const end = range.endTime ? Date.parse(range.endTime) : Infinity;
    // Keep unknown timestamps so the runtime can explicitly report their exclusion.
    const ids = [...updateTimes]
      .filter(([, time]) => !time || (time >= start && time <= end))
      .map(([id]) => id);
    const result: LarkAvailableChat[] = [];
    report("details", 0, ids.length);
    for (let offset = 0; offset < ids.length; offset += 200) {
      await Promise.all(
        Array.from({ length: 4 }, async (_, index) => {
          const batch = ids.slice(offset + index * 50, offset + (index + 1) * 50);
          if (!batch.length) return;
          const payload = await this.gatewayRequest(
            CMD_PULL_CHATS,
            encodePullChatsRequest(batch),
            undefined,
            options.signal,
          );
          const chats = new Map(decodeChatsResponse(payload).map((chat) => [chat.id, chat]));
          for (const id of batch) {
            const chat = chats.get(id);
            if (!chat)
              throw new LarkProtocolError(
                "LARK_CHAT_INCOMPLETE",
                "部分会话详情未读取成功，请重试。",
              );
            result.push({ ...chat, updateTime: updateTimes.get(id) ?? 0 });
          }
          report("details", result.length, ids.length);
        }),
      );
    }
    result.sort(
      (left, right) => right.updateTime - left.updateTime || left.id.localeCompare(right.id),
    );
    if (range.groupsOnly) {
      options.signal?.throwIfAborted();
      report("complete", ids.length, ids.length);
      return result.filter((chat) => chat.type !== 1);
    }
    await this.privateNames.resolve(result, {
      signal: options.signal,
      onProgress: (processed, total) => report("names", processed, total),
    });
    options.signal?.throwIfAborted();
    for (const chat of result) {
      if (chat.type === 1) chat.counterpartId = this.privateNames.counterpartId(chat.id);
    }
    report("complete", result.length, result.length);
    return result;
  }

  async history(
    chatId: string,
    beforePosition: number,
    limit: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]> {
    const messages = await this.historyMetadata(chatId, beforePosition, limit, signal);
    await this.cardBackfill.enrich(messages, signal);
    return messages;
  }

  private async historyMetadata(
    chatId: string,
    beforePosition: number,
    limit: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]> {
    const end = Math.max(0, Math.floor(beforePosition));
    const count = Math.min(100, Math.max(1, Math.floor(limit)));
    if (!chatId || end <= 0) return [];
    const start = Math.max(1, end - count + 1);
    const positions = Array.from({ length: end - start + 1 }, (_, index) => start + index);
    const payload = await this.gatewayRequest(
      CMD_PULL_MESSAGES_BY_POSITIONS,
      encodePullMessagesByPositionsRequest(chatId, positions),
      undefined,
      signal,
    );
    const messages = decodePullMessagesByPositionsResponse(payload).sort(
      (left, right) => left.position - right.position,
    );
    return messages;
  }

  async historyAfter(
    chatId: string,
    afterPosition: number,
    limit: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]> {
    if (!chatId) return [];
    const start = Math.max(0, Math.floor(afterPosition)) + 1;
    const count = Math.min(100, Math.max(1, Math.floor(limit)));
    const positions = Array.from({ length: count }, (_, index) => start + index);
    const payload = await this.gatewayRequest(
      CMD_PULL_MESSAGES_BY_POSITIONS,
      encodePullMessagesByPositionsRequest(chatId, positions),
      undefined,
      signal,
    );
    const messages = decodePullMessagesByPositionsResponse(payload).sort(
      (left, right) => left.position - right.position,
    );
    await this.cardBackfill.enrich(messages, signal);
    return messages;
  }

  async threadHistory(
    chatId: string,
    threadId: string,
    beforePosition: number,
    limit: number,
    signal?: AbortSignal,
    verifyOwnership = false,
  ): Promise<LarkIncomingMessage[]> {
    if (!chatId || !threadId || beforePosition < 0) return [];
    let cursor = beforePosition;
    // The initial request must resolve this topic's message cursor, not the
    // group's unrelated topic-index position or an overflowing int32 sentinel.
    if (cursor === Number.MAX_SAFE_INTEGER || verifyOwnership) {
      const payload = await this.gatewayRequest(
        8111,
        encodePullThreadsByIdsRequest([threadId]),
        undefined,
        signal,
      );
      const thread = decodeThreadsResponse(payload).find((entry) => entry.id === threadId);
      if (
        !thread ||
        (verifyOwnership
          ? thread.channelId !== chatId
          : thread.channelId && thread.channelId !== chatId) ||
        thread.lastMessagePosition === undefined
      )
        throw new LarkProtocolError("LARK_THREAD_INCOMPLETE", "话题详情未读取成功，请重试。");
      if (cursor === Number.MAX_SAFE_INTEGER) cursor = Number(thread.lastMessagePosition);
    }
    const messages = await this.threadBackfill.history(chatId, threadId, cursor, limit, signal);
    await this.cardBackfill.enrich(messages, signal);
    return messages;
  }

  async threadHistoryAfter(
    chatId: string,
    threadId: string,
    afterPosition: number,
    limit: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]> {
    if (!chatId || !threadId) return [];
    const start = Math.max(0, Math.floor(afterPosition)) + 1;
    const count = Math.min(100, Math.max(1, Math.floor(limit)));
    const positions = Array.from({ length: count }, (_, index) => start + index);
    const payload = await this.gatewayRequest(
      8109,
      encodePullThreadMessagesRequest(chatId, threadId, positions),
      undefined,
      signal,
    );
    const messages = decodeThreadMessagesResponse(payload).sort(
      (left, right) => left.position - right.position,
    );
    await this.cardBackfill.enrich(messages, signal);
    return messages;
  }

  async threadHistoryPage(input: TopicHistoryPageInput): Promise<TopicHistoryPage> {
    const page = await readTopicHistoryPage(input, {
      request: (command, payload, signal) =>
        this.gatewayRequest(command, payload, undefined, signal),
      error: (code, message) => new LarkProtocolError(code, message),
    });
    await this.cardBackfill.enrich(page.messages, input.signal);
    return page;
  }

  async groupHistoryPage(input: GroupHistoryPageInput) {
    const page = await readGroupHistoryPage(input, {
      lookupChat: async (chatId, signal) =>
        (await this.lookup([chatId], [], signal)).chats.get(chatId),
      request: (command, payload, signal) =>
        this.gatewayRequest(command, payload, undefined, signal),
      error: (code, message) => new LarkProtocolError(code, message),
    });
    await this.cardBackfill.enrich(page.messages, input.signal);
    return page;
  }

  async recentHistory(
    chatId: string,
    sinceMs: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]> {
    const chat = (await this.lookup([chatId], [], signal)).chats.get(chatId);
    if (!chat) throw new LarkProtocolError("LARK_CHAT_INCOMPLETE", "会话详情未读取成功，请重试。");
    const messages =
      chat.type === 1
        ? await this.collectMainMessages(chat, sinceMs, signal)
        : await this.threadBackfill.collect(chat, sinceMs, signal);
    await this.cardBackfill.enrich(messages, signal);
    return messages;
  }

  async privateScanHistory(
    chatId: string,
    startMs: number,
    endMs: number,
    nowMs: number,
    signal?: AbortSignal,
  ): Promise<PrivateScanHistory> {
    const chat = (await this.lookup([chatId], [], signal)).chats.get(chatId);
    if (!chat || chat.type !== 1)
      throw new LarkProtocolError("LARK_CHAT_INCOMPLETE", "指定私聊详情未读取成功，请重试。");
    const result = await readPrivateScanHistory({
      lastPosition: chat.lastMessagePosition,
      startMs,
      endMs,
      nowMs,
      ownerId: this.credentials.userId,
      signal,
      read: async (start, end) => {
        const positions = Array.from({ length: end - start + 1 }, (_, index) => start + index);
        const payload = await this.gatewayRequest(
          CMD_PULL_MESSAGES_BY_POSITIONS,
          encodePullMessagesByPositionsRequest(chatId, positions),
          undefined,
          signal,
        );
        return decodePullMessagesByPositionsResponse(payload);
      },
    });
    await this.cardBackfill.enrich(result.messages, signal);
    return result;
  }

  async sendText(input: {
    chatId: string;
    text: string;
    requestId?: string;
    mentions?: LarkMention[];
    rootId?: string;
    quote?: boolean;
    threadChat?: boolean;
  }): Promise<{ messageId: string }> {
    const payload = encodePutMessageRequest(input);
    const content = await this.gatewayRequest(CMD_PUT_MESSAGE, payload, input.requestId);
    const messageId = decodePutMessageResponse(content);
    if (!messageId || messageId.startsWith("-")) {
      throw new LarkProtocolError(
        "LARK_SEND_REJECTED",
        "飞书网关没有返回有效消息 ID，消息可能未发出",
      );
    }
    return { messageId };
  }

  async uploadImage(input: {
    bytes: Uint8Array;
    fileName: string;
    mimeType: string;
  }): Promise<LarkUploadedImage> {
    if (!input.bytes.byteLength) {
      throw new LarkProtocolError("LARK_MEDIA_UPLOAD_INVALID_INPUT", "不能上传空图片");
    }
    const form = new FormData();
    form.append(
      "image",
      new Blob([new Uint8Array(input.bytes)], {
        type: input.mimeType || "application/octet-stream",
      }),
      input.fileName || "image.png",
    );
    const raw = await this.fileHostPost("/api/image", "上传图片", { body: form });
    let key = "";
    try {
      key = decodePutFileResponse(raw).key;
    } catch (error) {
      throw new LarkProtocolError(
        "LARK_MEDIA_UPLOAD_INVALID_RESPONSE",
        `上传图片响应解析失败：${errorMessage(error)}`,
      );
    }
    if (!MEDIA_KEY_PATTERN.test(key)) {
      throw new LarkProtocolError(
        "LARK_MEDIA_UPLOAD_INVALID_RESPONSE",
        "上传图片失败：飞书响应中缺少有效的 imageKey",
      );
    }
    return { imageKey: key };
  }

  async uploadFile(input: {
    bytes: Uint8Array;
    fileName: string;
    mimeType: string;
    partSize?: number;
  }): Promise<LarkUploadedFile> {
    const totalSize = input.bytes.byteLength;
    if (totalSize <= 0) {
      throw new LarkProtocolError("LARK_MEDIA_UPLOAD_INVALID_INPUT", "不能上传空文件");
    }
    const fileName = input.fileName.trim() || "file";
    const fileMime = input.mimeType.trim();
    const partSize = Math.max(1, Math.floor(input.partSize ?? FILE_UPLOAD_PART_SIZE));

    const createdRaw = await this.fileHostPost("/upload/create", "创建文件上传", {
      contentType: "application/x-protobuf",
      body: new Uint8Array(
        encodeCreateFileUploadRequest({ fileName, fileSize: totalSize, fileType: 1 }),
      ),
    });
    let created: { uploadId: string; isSwifted: boolean };
    try {
      created = decodeCreateFileUploadResponse(createdRaw);
    } catch (error) {
      throw new LarkProtocolError(
        "LARK_MEDIA_UPLOAD_INVALID_RESPONSE",
        `创建文件上传响应解析失败：${errorMessage(error)}`,
      );
    }
    if (!MEDIA_KEY_PATTERN.test(created.uploadId)) {
      throw new LarkProtocolError(
        "LARK_MEDIA_UPLOAD_INVALID_RESPONSE",
        "创建文件上传失败：飞书响应中缺少有效的 uploadId",
      );
    }

    const partToCrc32: Record<number, number> = {};
    if (!created.isSwifted) {
      let partId = 0;
      for (let offset = 0; offset < totalSize; offset += partSize) {
        partId += 1;
        const chunk = input.bytes.subarray(offset, Math.min(totalSize, offset + partSize));
        const partRaw = await this.fileHostPost(
          `/upload/part?upload_id=${encodeURIComponent(created.uploadId)}&part_id=${partId}`,
          `上传文件第 ${partId} 块`,
          {
            contentType: "application/octet-stream",
            body: new Uint8Array(chunk),
          },
        );
        let part: { partId: number; crc32: number };
        try {
          part = decodeUploadFilePartResponse(partRaw);
        } catch (error) {
          throw new LarkProtocolError(
            "LARK_MEDIA_UPLOAD_INVALID_RESPONSE",
            `上传文件第 ${partId} 块响应解析失败：${errorMessage(error)}`,
          );
        }
        const expectedCrc = crc32(chunk) >>> 0;
        if (part.partId !== partId || part.crc32 !== expectedCrc) {
          throw new LarkProtocolError(
            "LARK_MEDIA_UPLOAD_CHECKSUM_MISMATCH",
            `上传文件第 ${partId} 块校验失败（期望 partId=${partId}, crc32=${expectedCrc}，收到 partId=${part.partId}, crc32=${part.crc32}）`,
          );
        }
        partToCrc32[partId] = expectedCrc;
      }
    }

    const completedRaw = await this.fileHostPost("/upload/complete", "完成文件上传", {
      contentType: "application/x-protobuf",
      body: new Uint8Array(
        encodeCompleteFileUploadRequest({
          uploadId: created.uploadId,
          fileType: 1,
          partToCrc32,
          fileName,
          ...(fileMime ? { mime: fileMime } : {}),
        }),
      ),
    });
    let completed: { code: number; cryptoToken: string };
    try {
      completed = decodeCompleteFileUploadResponse(completedRaw);
    } catch (error) {
      throw new LarkProtocolError(
        "LARK_MEDIA_UPLOAD_INVALID_RESPONSE",
        `完成文件上传响应解析失败：${errorMessage(error)}`,
      );
    }
    if (completed.code !== 0) {
      const codeName = FILE_UPLOAD_COMPLETE_CODES[completed.code] ?? String(completed.code);
      throw new LarkProtocolError(
        "LARK_MEDIA_UPLOAD_COMPLETE_FAILED",
        `完成文件上传失败：飞书返回 ${codeName}（code=${completed.code}）`,
      );
    }

    return {
      fileKey: created.uploadId,
      fileName,
      fileSize: totalSize,
      fileMime,
    };
  }

  async sendImage(input: {
    chatId: string;
    imageKey: string;
    rootId?: string;
    quote?: boolean;
    threadChat?: boolean;
  }): Promise<{ messageId: string }> {
    const payload = encodePutImageMessageRequest(input);
    const content = await this.gatewayRequest(CMD_PUT_MESSAGE, payload);
    const messageId = decodePutMessageResponse(content);
    if (!messageId || messageId.startsWith("-")) {
      throw new LarkProtocolError(
        "LARK_SEND_REJECTED",
        "飞书网关没有返回有效图片消息 ID，图片可能未发出",
      );
    }
    return { messageId };
  }

  async sendFile(input: {
    chatId: string;
    fileKey: string;
    fileName: string;
    fileSize: number;
    fileMime?: string;
    rootId?: string;
    quote?: boolean;
    threadChat?: boolean;
  }): Promise<{ messageId: string }> {
    const payload = encodePutFileMessageRequest(input);
    const content = await this.gatewayRequest(CMD_PUT_MESSAGE, payload);
    const messageId = decodePutMessageResponse(content);
    if (!messageId || messageId.startsWith("-")) {
      throw new LarkProtocolError(
        "LARK_SEND_REJECTED",
        "飞书网关没有返回有效文件消息 ID，文件可能未发出",
      );
    }
    return { messageId };
  }

  // oxlint-disable-next-line complexity -- Preserve the attributed gateway's chat/thread fallback decoding.
  async forwardMessage(input: {
    chatId: string;
    messageId: string;
    threadId?: string;
    cid?: string;
  }): Promise<{ messageId: string; threadId?: string }> {
    const chatId = input.chatId.trim();
    const sourceMessageId = input.messageId.trim();
    const threadId = input.threadId?.trim();
    if (!chatId || !sourceMessageId) {
      throw new LarkProtocolError(
        "LARK_FORWARD_INVALID_INPUT",
        "转发消息需要有效的目标 chatId 和源 messageId",
      );
    }
    const payload = encodePutTransmitMessageRequest({
      chatId,
      messageId: sourceMessageId,
      ...(threadId ? { threadId } : {}),
      ...(input.cid?.trim() ? { cid: input.cid.trim() } : {}),
    });
    const content = await this.gatewayRequest(CMD_PUT_TRANSMIT_MESSAGE, payload);
    const decoded = decodePutTransmitMessageResponse(content);

    if (threadId) {
      const directThread =
        decoded.threadMessages[threadId] ??
        Object.values(decoded.threadMessages).find(
          (info) => !info.chatId || info.chatId === chatId,
        ) ??
        Object.values(decoded.threadMessages)[0];
      if (directThread) {
        if (directThread.failed) {
          throw new LarkProtocolError(
            "LARK_FORWARD_REJECTED",
            "飞书网关拒绝将卡片转发到目标话题，卡片未发出",
          );
        }
        if (directThread.messageId && !directThread.messageId.startsWith("-")) {
          return { messageId: directThread.messageId, threadId };
        }
      }
      const fallbackMsg = decoded.messages[chatId] ?? Object.values(decoded.messages)[0];
      if (fallbackMsg?.id && !fallbackMsg.id.startsWith("-") && fallbackMsg.threadId === threadId) {
        return { messageId: fallbackMsg.id, threadId };
      }
      throw new LarkProtocolError(
        "LARK_FORWARD_REJECTED",
        "飞书网关没有返回有效的话题转发消息 ID，卡片可能未发出",
      );
    }

    const direct = decoded.messages[chatId] ?? Object.values(decoded.messages)[0];
    if (direct?.id && !direct.id.startsWith("-")) {
      return { messageId: direct.id };
    }
    const threadFallback = Object.values(decoded.threadMessages).find(
      (info) => !info.failed && info.messageId && !info.messageId.startsWith("-"),
    );
    if (threadFallback) {
      return { messageId: threadFallback.messageId };
    }
    throw new LarkProtocolError(
      "LARK_FORWARD_REJECTED",
      "飞书网关没有返回有效的转发消息 ID，卡片可能未发出",
    );
  }

  async downloadResource(input: PersonalResourceRequest): Promise<Readable> {
    return downloadPersonalResource(input, {
      messagesByIds: (ids, signal) => this.messagesByIds(ids, signal),
      fetcher: this.fetcher,
      jar: this.jar,
      region: this.region,
      userAgent: USER_AGENT,
      lifetime: this.downloadLifetime.signal,
    });
  }

  private async fileHostPost(
    path: string,
    action: string,
    input: { contentType?: string; body: BodyInit },
  ): Promise<Buffer> {
    const headers: Record<string, string> = {
      origin: this.region.webOrigin,
      referer: `${this.region.webOrigin}/`,
      "user-agent": USER_AGENT,
      cookie: this.jar.header(),
    };
    if (input.contentType) headers["content-type"] = input.contentType;
    let response: Response;
    try {
      response = await this.fetcher(`${this.region.fileHost}${path}`, {
        method: "POST",
        headers,
        body: input.body,
        signal: AbortSignal.timeout(FILE_UPLOAD_TIMEOUT_MS),
      });
    } catch (error) {
      throw new LarkProtocolError(
        "LARK_MEDIA_UPLOAD_NETWORK",
        `${action}请求失败：${errorMessage(error)}`,
      );
    }
    this.jar.absorb(response.headers);
    const raw = Buffer.from(await response.arrayBuffer());
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new LarkProtocolError(
          "LARK_MEDIA_UPLOAD_AUTH",
          `${action}鉴权失败（HTTP ${response.status}），飞书登录态可能已失效，请重新登录`,
        );
      }
      const detail = Array.from(raw.toString("utf8"))
        .filter((character) => {
          const code = character.charCodeAt(0);
          return code > 31 || code === 9 || code === 10;
        })
        .join("")
        .trim()
        .slice(0, 200);
      throw new LarkProtocolError(
        "LARK_MEDIA_UPLOAD_HTTP",
        `${action}失败：HTTP ${response.status}${detail ? `：${detail}` : ""}`,
      );
    }
    return raw;
  }

  async markRead(input: LarkMarkReadInput): Promise<LarkMarkReadResult> {
    if (!input.chatId)
      throw new LarkProtocolError("LARK_READ_TARGET", "会话 ID 为空，无法标记飞书消息已读。");
    const payload = await this.gatewayRequest(
      CMD_PUT_READ_MESSAGES,
      encodePutReadMessagesRequest(input),
    );
    return decodePutReadMessagesResponse(payload);
  }

  async react(messageId: string, type: string): Promise<{ count: number }> {
    if (!messageId || !type) return { count: 0 };
    const payload = await this.gatewayRequest(
      CMD_PUT_REACTION,
      encodePutReactionRequest(messageId, type),
    );
    const response = payload.length ? decodePutReactionResponse(payload) : undefined;
    const count = Number(response?.count ?? 0);
    // 网关可能 HTTP 200 但实际没加上表情（旧实现 1011 命令就是这样静默失败）。
    // 只有明确返回 count > 0 才算成功，否则让调用方把这条记进失败诊断。
    if (!(count > 0)) {
      throw new LarkProtocolError(
        "LARK_REACTION_NOT_APPLIED",
        "飞书网关未返回表情数量（count=0），表情可能没有加上",
      );
    }
    return { count };
  }

  private async gatewayRequest(
    cmd: number,
    payload: Buffer,
    requestId = generateLongRequestId(),
    signal?: AbortSignal,
  ): Promise<Buffer> {
    signal?.throwIfAborted();
    const packet = {
      payloadType: 1,
      cmd,
      cid: requestId,
      payload,
    };
    const response = await this.fetcher(this.region.gatewayUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-protobuf",
        accept: "*/*",
        origin: this.region.webOrigin,
        referer: `${this.region.webOrigin}/`,
        "user-agent": USER_AGENT,
        "x-appid": this.credentials.webAppId || this.region.webAppId,
        "x-command": String(cmd),
        "x-command-version": "5.7.0",
        "x-lgw-os-type": "1",
        "x-lgw-terminal-type": "2",
        "x-source": "web",
        "x-web-version": "3.9.32",
        "x-request-id": requestId,
        cookie: this.jar.header(),
      },
      body: new Uint8Array(encodePacket(packet)),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(GATEWAY_SIGNAL_TIMEOUT_MS)])
        : AbortSignal.timeout(GATEWAY_REQUEST_TIMEOUT_MS),
    });
    this.jar.absorb(response.headers);
    if (!response.ok) {
      // 飞书网关把业务错误放在 HTTP 4xx 的 Packet.sid 里（例如 "message not found"）；
      // 不解析就会只剩一个 HTTP 状态码，用户看到的排障原因会丢失。
      const raw = Buffer.from(await response.arrayBuffer());
      let detail = "";
      try {
        const errorPacket = decodePacket(raw);
        detail = errorPacket.sid?.trim() || errorPacket.payload?.toString("utf8").trim() || "";
      } catch {
        detail = raw.toString("utf8").trim().slice(0, 200);
      }
      throw new LarkProtocolError(
        "LARK_GATEWAY_HTTP",
        `飞书网关请求失败：HTTP ${response.status}${detail ? `：${detail}` : ""}`,
      );
    }
    const raw = Buffer.from(await response.arrayBuffer());
    const decoded = decodePacket(raw);
    // HTTP 200 也可能带业务错误（status 非 0），不检查就会把失败当成功。
    if (typeof decoded.status === "number" && decoded.status !== 0) {
      throw new LarkProtocolError(
        "LARK_GATEWAY_STATUS",
        `飞书网关返回错误（status ${decoded.status}）${decoded.sid?.trim() ? `：${decoded.sid.trim()}` : ""}`,
      );
    }
    return decoded.payload ?? Buffer.alloc(0);
  }

  private async buildWsUrl(): Promise<string> {
    const { ticket, deviceId } = await this.getTicket();
    // ticket 接口会返回服务端分配的 device_id；它和本地保存的 deviceId 可能不同。
    // WS 网关要求 device_id 参数与 access_key 使用同一个（服务端）ID，否则 401。
    const accessKey = generateAccessKey(`2${this.credentials.appKey}${deviceId}f8a69f1719916z`);
    const params = new URLSearchParams({
      accept_encoding: "gzip",
      sdk_version: "7.72.8",
      version_code: "7.72.8",
      type: "sdk_main",
      platform: "",
      terminal_type: "2",
      device_model: "",
      lark_version: "7.72.0",
      net_status: "5",
      lark_env: "online",
      request_id: generateRequestId(),
      aid: "1",
      fpid: "2",
      device_id: deviceId,
      access_key: accessKey,
      ticket,
    });
    return `${this.region.wsUrl}?${params.toString()}`;
  }

  private async getTicket(): Promise<{ ticket: string; deviceId: string }> {
    const response = await this.fetcher(
      `${this.region.ticketUrl}?local_device_id=${encodeURIComponent(this.credentials.deviceId)}`,
      {
        headers: {
          "user-agent": USER_AGENT,
          cookie: this.jar.header(),
        },
        signal: AbortSignal.timeout(10_000),
      },
    );
    this.jar.absorb(response.headers);
    let payload: Record<string, unknown> = {};
    try {
      payload = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new LarkProtocolError(
        "LARK_TICKET_FAILED",
        `获取 WebSocket ticket 失败：HTTP ${response.status}`,
      );
    }
    const ticket = typeof payload.ticket === "string" ? payload.ticket : "";
    if (!ticket) {
      const message =
        typeof payload.message === "string" ? payload.message : `HTTP ${response.status}`;
      throw new LarkProtocolError("LARK_TICKET_FAILED", `飞书会话已失效：${message}`);
    }
    const deviceId =
      typeof payload.device_id === "string" && payload.device_id
        ? payload.device_id
        : this.credentials.deviceId;
    return { ticket, deviceId };
  }
}

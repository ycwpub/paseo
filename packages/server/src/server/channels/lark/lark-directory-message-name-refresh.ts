import { createHash } from "node:crypto";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkUserOAuthService } from "./lark-user-oauth-service.js";
import { normalizeLarkApiMessage } from "./lark-message-format.js";
import { normalizeLarkDirectoryDisplayName } from "./lark-directory-identity.js";

export interface LarkDirectoryMessageContext {
  chatId: string;
  chatType?: string | null;
  threadId?: string | null;
}

const HISTORY_CACHE_MS = 10 * 60 * 1000;
const HISTORY_CACHE_LIMIT = 128;
const HISTORY_LOOKBACK_SECONDS = 7 * 24 * 60 * 60;
const PRIVATE_HISTORY_USER_SCOPES = [
  "offline_access",
  "im:message.p2p_msg:get_as_user",
  "im:message:readonly",
] as const;

type HistoryResult =
  | { names: Map<string, string>; error?: never }
  | { error: unknown; names?: never };

export class LarkDirectoryMessageNameRefresh {
  private readonly histories = new Map<
    string,
    { expiresAt: number; result: Promise<HistoryResult> }
  >();

  constructor(
    private readonly adapter: LarkChannelClientAdapter,
    private readonly userOAuthService: LarkUserOAuthService,
  ) {}

  async findName(
    config: StoredLarkChannelConfig,
    openId: string,
    context: LarkDirectoryMessageContext,
  ): Promise<string | null> {
    const chatId = context.chatId.trim();
    if (!chatId) return null;
    const appId = config.appId!;
    const appKey = [appId, config.credentialRevision ?? ""];
    const errors: unknown[] = [];
    const readName = async (key: string[], read: () => Promise<unknown[]>) => {
      const result = await this.readHistory(JSON.stringify(key), { ...context, chatId }, read);
      if ("error" in result) {
        errors.push(result.error);
        return null;
      }
      return result.names.get(openId) ?? null;
    };
    const options = { pageSize: 50, sortType: "ByCreateTimeDesc" as const };
    const endTime = Math.floor(Date.now() / 1000);
    const chatOptions = { ...options, startTime: endTime - HISTORY_LOOKBACK_SECONDS, endTime };
    const threadId = context.threadId?.trim();
    if (threadId) {
      const name = await readName([...appKey, "bot", chatId, "thread", threadId], async () =>
        this.adapter.listThreadMessages(config, threadId, options),
      );
      if (name) return name;
    }
    if (this.adapter.listChatMessages) {
      const name = await readName([...appKey, "bot", "chat", chatId], async () =>
        this.adapter.listChatMessages!(config, chatId, chatOptions),
      );
      if (name) return name;
    }
    const privateChat = ["p2p", "p2p_chat"].includes(context.chatType?.toLowerCase() ?? "");
    if (privateChat && this.adapter.listChatMessagesAsUser) {
      // Check current authorization even when a history result is cached. Never widen to other chats.
      const token = await this.userOAuthService.getValidUserAccessToken(
        appId,
        PRIVATE_HISTORY_USER_SCOPES,
      );
      const identity = createHash("sha256").update(token).digest("hex");
      const name = await readName([...appKey, "user", identity, "chat", chatId], async () =>
        this.adapter.listChatMessagesAsUser!(config, chatId, chatOptions, token),
      );
      const currentToken = await this.userOAuthService.getValidUserAccessToken(
        appId,
        PRIVATE_HISTORY_USER_SCOPES,
      );
      if (currentToken !== token) throw new Error("飞书用户授权已变更，请重新补查联系人姓名");
      if (name) return name;
    }
    // A failed read must not be reported as an empty history.
    if (errors.length > 0) throw errors[0];
    return null;
  }

  private async readHistory(
    key: string,
    context: LarkDirectoryMessageContext,
    read: () => Promise<unknown[]>,
  ): Promise<HistoryResult> {
    const now = Date.now();
    for (const [entryKey, entry] of this.histories) {
      if (entry.expiresAt <= now) this.histories.delete(entryKey);
    }
    const cached = this.histories.get(key);
    if (cached) return await cached.result;
    if (this.histories.size >= HISTORY_CACHE_LIMIT) {
      const settledKey = [...this.histories].find(([, entry]) => entry.expiresAt !== Infinity)?.[0];
      if (!settledKey) throw new Error("飞书联系人历史补查繁忙，请稍后重试");
      this.histories.delete(settledKey);
    }
    const entry = {
      expiresAt: Infinity,
      result: Promise.resolve().then(async (): Promise<HistoryResult> => {
        try {
          const names = new Map<string, { name: string; time: number }>();
          for (const raw of await read()) {
            const event = normalizeLarkApiMessage(raw, "");
            if (
              !event?.openId ||
              !/^ou_[A-Za-z0-9_-]+$/u.test(event.openId) ||
              event.senderType !== "user" ||
              (event.chatId && event.chatId !== context.chatId)
            )
              continue;
            const name = normalizeLarkDirectoryDisplayName(event.displayName);
            const time = event.createTime ?? 0;
            if (name && time >= (names.get(event.openId)?.time ?? -1)) {
              names.set(event.openId, { name, time });
            }
          }
          return { names: new Map([...names].map(([id, value]) => [id, value.name])) };
        } catch (error) {
          return { error };
        } finally {
          entry.expiresAt = Date.now() + HISTORY_CACHE_MS;
        }
      }),
    };
    this.histories.set(key, entry);
    return await entry.result;
  }
}

import * as lark from "@larksuiteoapi/node-sdk";
import { larkApiResultError, withLarkRateLimitRetry } from "./lark-api-request.js";
import { safeLarkTransportError } from "./lark-sdk-logger.js";

interface RelayChatInput {
  name: string;
  authorizedUserOpenId: string;
  peerOpenId: string;
  botAppId: string;
}

interface ChatPage {
  code?: number;
  msg?: string;
  data?: {
    items?: { chat_id?: string; name?: string; member_id?: string; chat_status?: string }[];
    has_more?: boolean;
    page_token?: string;
  };
}

function assertSuccess(result: { code?: number; msg?: string }): void {
  const error = larkApiResultError(result);
  if (error) throw error;
}

function nextPage(result: ChatPage): string | undefined {
  if (!result.data?.has_more) return undefined;
  const token = result.data.page_token?.trim();
  if (!token) throw new Error("飞书群查询分页响应缺少 page_token");
  return token;
}

type ChatGet = (
  url: string,
  params: Record<string, string | number | undefined>,
) => Promise<ChatPage>;

async function containsRelayUsers(
  get: ChatGet,
  chatId: string,
  input: RelayChatInput,
): Promise<boolean> {
  const memberIds = new Set<string>();
  let pageToken: string | undefined;
  do {
    const members = await get(`/open-apis/im/v1/chats/${encodeURIComponent(chatId)}/members`, {
      member_id_type: "open_id",
      page_size: 100,
      ...(pageToken ? { page_token: pageToken } : {}),
    });
    for (const member of members.data?.items ?? []) {
      if (member.member_id) memberIds.add(member.member_id);
    }
    pageToken = nextPage(members);
  } while (pageToken);
  return memberIds.has(input.authorizedUserOpenId) && memberIds.has(input.peerOpenId);
}

export class LarkSubstituteRelayChats {
  private readonly pending = new Map<string, Promise<string>>();

  async resolve(
    client: lark.Client,
    input: RelayChatInput,
    token: string,
    domain: string,
  ): Promise<string> {
    const key = JSON.stringify([
      domain,
      input.botAppId,
      input.authorizedUserOpenId,
      input.peerOpenId,
    ]);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const operation = this.findOrCreate(client, input, token).catch((error) => {
      throw safeLarkTransportError(error);
    });
    this.pending.set(key, operation);
    try {
      return await operation;
    } finally {
      this.pending.delete(key);
    }
  }

  private async findOrCreate(
    client: lark.Client,
    input: RelayChatInput,
    token: string,
  ): Promise<string> {
    const requestOptions = lark.withUserAccessToken(token);
    const get = (url: string, params: Record<string, string | number | undefined>) =>
      withLarkRateLimitRetry(async () => {
        const result = await client.request<ChatPage>(
          { method: "GET", url, params },
          requestOptions,
        );
        assertSuccess(result);
        return result;
      });
    let pageToken: string | undefined;
    do {
      const chats = await get("/open-apis/im/v1/chats/search", {
        query: input.name,
        user_id_type: "open_id",
        page_size: 100,
        ...(pageToken ? { page_token: pageToken } : {}),
      });
      for (const chat of chats.data?.items ?? []) {
        const chatId = chat.chat_id?.trim();
        if (!chatId || chat.name !== input.name || chat.chat_status?.startsWith("dissolved")) {
          continue;
        }
        // 姓名可能重复，复用前必须核对双方在当前应用下的真实用户 ID。
        if (!(await containsRelayUsers(get, chatId, input))) continue;
        const added = await client.im.v1.chatMembers.create(
          {
            path: { chat_id: chatId },
            params: { member_id_type: "app_id", succeed_type: 1 },
            data: { id_list: [input.botAppId] },
          },
          requestOptions,
        );
        assertSuccess(added);
        return chatId;
      }
      pageToken = nextPage(chats);
    } while (pageToken);
    const created = await client.im.v1.chat.create(
      {
        params: { user_id_type: "open_id" },
        data: {
          name: input.name,
          owner_id: input.authorizedUserOpenId,
          user_id_list: [input.authorizedUserOpenId, input.peerOpenId],
          bot_id_list: [input.botAppId],
          group_message_type: "thread",
        },
      },
      requestOptions,
    );
    assertSuccess(created);
    const chatId = created.data?.chat_id?.trim();
    if (!chatId) throw new Error("飞书创建替身私聊转发群未返回 chat_id");
    return chatId;
  }
}

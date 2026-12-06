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
  return (
    memberIds.size === 2 &&
    memberIds.has(input.authorizedUserOpenId) &&
    memberIds.has(input.peerOpenId)
  );
}

async function isBotInChat(client: lark.Client, chatId: string): Promise<boolean> {
  return withLarkRateLimitRetry(async () => {
    // 使用当前应用的机器人身份确认，用户身份只能证明授权用户在群内。
    const result = await client.request<{
      code?: number;
      msg?: string;
      data?: { is_in_chat?: boolean };
    }>({
      method: "GET",
      url: `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}/members/is_in_chat`,
    });
    assertSuccess(result);
    return result.data?.is_in_chat === true;
  });
}

async function ensureRelayBot(
  client: lark.Client,
  chatId: string,
  botAppId: string,
  token: string,
): Promise<void> {
  if (await isBotInChat(client, chatId)) return;
  const added = await client.im.v1.chatMembers.create(
    {
      path: { chat_id: chatId },
      params: { member_id_type: "app_id", succeed_type: 1 },
      data: { id_list: [botAppId] },
    },
    lark.withUserAccessToken(token),
  );
  assertSuccess(added);
  const failures = [
    added.data?.invalid_id_list,
    added.data?.not_existed_id_list,
    added.data?.pending_approval_id_list,
  ];
  if (failures.some((ids) => ids?.includes(botAppId))) {
    throw new Error("飞书机器人未能加入已有替身群，可能不可用或需要审批");
  }
  if (!(await isBotInChat(client, chatId))) {
    throw new Error("飞书入群请求成功，但尚未确认机器人在已有替身群内");
  }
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
      input.name,
      ...[input.authorizedUserOpenId, input.peerOpenId].sort(),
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
    const get = async (url: string, params: Record<string, string | number | undefined>) =>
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
        query: Array.from(input.name).slice(0, 64).join(""),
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
        await ensureRelayBot(client, chatId, input.botAppId, token);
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

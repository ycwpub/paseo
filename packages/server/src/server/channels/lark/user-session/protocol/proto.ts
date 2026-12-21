import { readFile } from "node:fs/promises";
import { gunzipSync, inflateSync } from "node:zlib";
import protobuf from "protobufjs";
import { parseLarkInteractiveCardText } from "../../lark-interactive-card-text.js";
import { generateRequestCid, generateRequestId } from "./ids.js";
import { decodeBinaryContent, preprocessPersonalContent } from "./content-preprocessing.js";

const schema = await readFile(new URL("./lark.proto", import.meta.url), "utf8");
const root = protobuf.parse(schema, { keepCase: true }).root;

const type = (name: string) => root.lookupType(`lark.${name}`);
const toObjectOptions = {
  longs: String,
  enums: Number,
  bytes: Buffer,
  defaults: false,
  arrays: true,
  objects: true,
  oneofs: true,
} as const;

const decodeObject = <T>(name: string, bytes: Uint8Array): T => {
  const messageType = type(name);
  return messageType.toObject(messageType.decode(bytes), toObjectOptions) as T;
};

const encodeObject = (name: string, value: Record<string, unknown>): Buffer =>
  // int64 由 protobufjs 的 Long 处理；string 输入不会被转成 JS Number。
  Buffer.from(type(name).encode(type(name).fromObject(value)).finish());

export interface LarkFrame {
  seqid?: string;
  logid?: string;
  service?: number;
  method?: number;
  headers?: Array<{ key?: string; value?: string }>;
  payloadEncoding?: string;
  payloadType?: string;
  payload?: Buffer;
}

export interface LarkPacket {
  sid?: string;
  payloadType?: number;
  cmd?: number;
  status?: number;
  payload?: Buffer;
  cid?: string;
  command?: number;
  cursor?: string;
  compactedSids?: number[];
}

export interface DecodedFrame {
  frame: LarkFrame;
  packet?: LarkPacket;
  json?: unknown;
}

export interface LarkIncomingMessage {
  messageId: string;
  type: number;
  fromId: string;
  chatId: string;
  chatType: number;
  createTime: number;
  content: string;
  rootId: string;
  parentId: string;
  threadId: string;
  position: number;
  cid: string;
  atUserIds: string[];
  atMe: boolean;
  raw: Record<string, unknown>;
}

export interface LarkChatInfo {
  id: string;
  /** OpenAPI 的 oc_* chat_id；Web 端群列表不保证返回。 */
  openChatId?: string;
  /** 会话最新一条消息的 Web 内部 ID；部分拉群响应会附带。 */
  lastMessageId?: string;
  name: string;
  type: number;
  chatMode: number;
  userCount: number;
  memberCount: number;
  lastMessagePosition: number;
  lastThreadPosition?: number;
  threadStartPosition?: number;
  avatarUrl: string;
}

export interface LarkChatterInfo {
  id: string;
  name: string;
  avatarUrl: string;
  email: string;
  /** Gateway Chatter.type: 1 = user, 2 = bot; absent in older responses. */
  type?: number;
}

export interface LarkContactInfo {
  id: string;
  name: string;
  email: string;
}
export interface LarkUserProfileInfo extends LarkChatterInfo {
  departmentNames?: string[];
  departmentError?: string | null;
}
// usearch.SearchEntityType; Chat.type and legacy searches.EntityType use different values.
export const LarkSearchEntityType = { USER: 1, BOT: 2, GROUP_CHAT: 3 } as const;
export const encodeContactSearchRequest = (
  query: string,
  session: string,
  sequence: number,
  token: string,
  entityType: 1 | 3 = LarkSearchEntityType.USER,
): Buffer =>
  encodeObject("usearch.UniversalSearchRequest", {
    header: {
      search_session: session,
      session_seq_id: sequence,
      query,
      pagination_token: token,
      search_context: { entity_items: [{ type: entityType }] },
      locale: "zh_CN",
      page_size: 50,
    },
  });
export const decodeContactSearchResponse = (payload: Buffer) => {
  const response = decodeObject<{
    header?: { error_code?: number; has_more?: boolean; pagination_token?: string };
    failed_entity_infos?: unknown[];
    partial_failure_entities?: unknown[];
    results?: Array<{
      id?: string;
      type?: number;
      title_highlighted?: string;
      result_meta?: {
        user_meta?: {
          mail_address?: string;
          enterprise_mail_address?: string;
          i18n_names?: Record<string, string>;
        };
      };
    }>;
  }>("usearch.UniversalSearchResponse", payload);
  return {
    valid:
      !!response.header &&
      !response.header.error_code &&
      !response.failed_entity_infos?.length &&
      !response.partial_failure_entities?.length,
    hasMore: response.header?.has_more === true,
    token: response.header?.pagination_token ?? "",
    groups: (response.results ?? [])
      .filter(
        (group) => group.type === LarkSearchEntityType.GROUP_CHAT && /^\d+$/u.test(group.id ?? ""),
      )
      .map((group) => ({
        id: group.id!,
        name: (group.title_highlighted ?? "")
          .replace(/<[^>]*>/gu, "")
          .replace(/\p{Cc}/gu, "")
          .trim(),
        type: "group" as const,
        // The search response does not expose membership counts.
        memberCount: 0,
        nameResolved: Boolean(group.title_highlighted),
      })),
    users: (response.results ?? [])
      .filter((user) => user.type === LarkSearchEntityType.USER && /^\d+$/u.test(user.id ?? ""))
      .map((user) => {
        const meta = user.result_meta?.user_meta;
        const names = meta?.i18n_names;
        return {
          id: user.id!,
          name: (names?.zh_cn || names?.zh_CN || user.title_highlighted || names?.en_us || "")
            .replace(/<[^>]*>/gu, "")
            .replace(/\p{Cc}/gu, "")
            .trim(),
          email: (meta?.mail_address || meta?.enterprise_mail_address || "").trim(),
        };
      }),
  };
};

export interface LarkFeedCard {
  id: string;
  type: number;
  updateTime: number;
  parentCardId: string;
}

const asBuffer = (value: unknown): Buffer => {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === "string") return Buffer.from(value, "binary");
  return Buffer.alloc(0);
};

const feishuCdnImageQuery =
  "~?image_size=noop&cut_type=&quality=&format=image&sticker_format=.webp";

/**
 * 群头像只会下发 pstatp.com 的 origin 地址，这个域在部分网络（如新加坡）无法解析，
 * 而飞书 CDN 用同一个资源 key 提供等价图片。统一换到 CDN，历史数据也走这里。
 */
export const normalizeAvatarUrl = (url: string): string => {
  const secure = url.startsWith("http://") ? `https://${url.slice(7)}` : url;
  const origin = /^https:\/\/p\d+\.pstatp\.com\/origin\/([^?#]+)(?:\?.*)?$/.exec(secure);
  return origin
    ? `https://s1-imfile.feishucdn.com/static-resource/v1/${origin[1]}${feishuCdnImageQuery}`
    : secure;
};

const imageUrl = (value: unknown): string => {
  if (!value || typeof value !== "object") return "";
  const image = value as Record<string, unknown>;
  for (const key of ["secureUrls", "urls"]) {
    const urls = image[key];
    if (Array.isArray(urls) && urls.length) return normalizeAvatarUrl(String(urls[0] ?? ""));
    if (typeof urls === "string" && urls) return normalizeAvatarUrl(urls);
  }
  return "";
};

const framePayload = (frame: LarkFrame): Buffer => {
  const payload = asBuffer(frame.payload);
  const encoding = (frame.payloadEncoding ?? "").toLowerCase();
  if (encoding === "gzip" || (!encoding && payload[0] === 0x1f && payload[1] === 0x8b)) {
    return gunzipSync(payload);
  }
  if (encoding === "deflate" || encoding === "zlib") return inflateSync(payload);
  return payload;
};

export const decodeFrame = (raw: Buffer): DecodedFrame => {
  const frame = decodeObject<LarkFrame>("Frame", raw);
  const encoding = (frame.payloadEncoding ?? "").toLowerCase();
  if (encoding === "json") {
    try {
      return { frame, json: JSON.parse(asBuffer(frame.payload).toString("utf8")) };
    } catch {
      return { frame, json: undefined };
    }
  }
  const packet = decodeObject<LarkPacket>("improto.Packet", framePayload(frame));
  return { frame, packet };
};

export const decodePacket = (raw: Uint8Array): LarkPacket =>
  decodeObject<LarkPacket>("improto.Packet", raw);

export const encodePacket = (packet: LarkPacket): Buffer =>
  encodeObject("improto.Packet", packet as Record<string, unknown>);

export const encodeFrame = (packet: LarkPacket): Buffer => {
  const packetBytes = encodePacket(packet);
  const seconds = Math.floor(Date.now() / 1000);
  return encodeObject("Frame", {
    seqid: seconds,
    logid: seconds,
    service: 1,
    method: 1,
    headers: [{ key: "x-request-time", value: String(Date.now()) }],
    payloadType: "pb",
    payload: packetBytes,
  });
};

export const encodeAckPacket = (sid: string): Buffer =>
  encodeFrame({ sid, payloadType: 1, cmd: 1, payload: Buffer.from([0x08, 0x00]) });

export const encodeHeartbeatPacket = (): Buffer => encodeFrame({ payloadType: 1, cmd: 4 });

export const encodePullSidsRequest = (sids: string[]): Buffer =>
  encodeObject("improto.PullPacketsBySidsRequest", { sids });

export const decodePullSidsResponse = (payload: Buffer): LarkPacket[] => {
  const response = decodeObject<{ packets?: Record<string, LarkPacket> }>(
    "improto.PullPacketsBySidsResponse",
    payload,
  );
  return Object.values(response.packets ?? {});
};

export const encodePullChatsRequest = (chatIds: string[]): Buffer =>
  encodeObject("chats.PullChatsByIdsRequest", { chatIds });

export const encodePutP2PChatsRequest = (chatterIds: string[]): Buffer =>
  encodeObject("chats.PutP2PChatsRequest", { chatterIds });

export const decodePutP2PChatsResponse = (payload: Buffer): LarkChatInfo[] => {
  const response = decodeObject<{ chats?: Record<string, Record<string, unknown>> }>(
    "chats.PutP2PChatsResponse",
    payload,
  );
  return Object.entries(response.chats ?? {}).map(([key, chat]) =>
    chatInfo({ id: chat.id || key, ...chat }),
  );
};

export const encodePullChatMembersRequest = (
  chatId: string,
  cursor: string,
  offset: string,
  orderCursor: string,
): Buffer =>
  encodeObject("chats.PullChatChattersRequest", {
    chat_id: chatId,
    need_chatters: true,
    cursor,
    offset,
    limit: 100,
    order_cursor: orderCursor,
    allow_chatter_degrade: false,
  });

export const decodeChatMembersResponse = (payload: Buffer) => {
  const response = decodeObject<{
    chatters?: Record<string, { id?: string }>;
    next_cursor?: string;
    next_offset?: string;
    next_order_cursor?: string;
    chatter_pack_degraded?: boolean;
  }>("chats.PullChatChattersResponse", payload);
  return {
    memberIds: Object.entries(response.chatters ?? {}).map(([key, value]) => value.id ?? key),
    cursor: response.next_cursor ?? "0",
    offset: response.next_offset ?? "",
    orderCursor: response.next_order_cursor ?? "0",
    degraded: response.chatter_pack_degraded === true,
  };
};

export const encodePullChatOpenIdsRequest = (chatIds: string[]): Buffer =>
  encodeObject("chats.PullChatOpenIDByIdsRequest", { chatIdList: chatIds });

export const decodeChatOpenIdsResponse = (payload: Buffer): Array<{ key: string; value: string }> =>
  decodeObject<{ chatOpenIdInfo: Array<{ key: string; value: string }> }>(
    "chats.PullChatOpenIDByIdsResponse",
    payload,
  ).chatOpenIdInfo;

export const decodeChatsResponse = (payload: Buffer): LarkChatInfo[] => {
  const response = decodeObject<{ chats?: Record<string, Record<string, unknown>> }>(
    "chats.PullChatsByIdsResponse",
    payload,
  );
  return Object.values(response.chats ?? {}).map(chatInfo);
};

function chatInfo(chat: Record<string, unknown>): LarkChatInfo {
  return {
    id: String(chat.id ?? ""),
    openChatId: chat.openChatId ? String(chat.openChatId) : undefined,
    lastMessageId: chat.lastMessageId ? String(chat.lastMessageId) : undefined,
    name: String(chat.name ?? ""),
    type: Number(chat.type ?? 0),
    chatMode: Number(chat.chatMode ?? 0),
    userCount: Number(chat.userCount ?? 0),
    memberCount: Number(chat.memberCount ?? 0),
    lastMessagePosition: Number(chat.lastMessagePosition ?? 0),
    lastThreadPosition: Number(chat.lastThreadPosition ?? 0),
    threadStartPosition: Number(chat.threadStartPosition ?? 0),
    avatarUrl: imageUrl(chat.avatar) || imageUrl(chat.miniAvatar),
  };
}

export const encodePullChattersRequest = (chatterIds: string[]): Buffer =>
  encodeObject("chatters.PullChattersByIdsRequest", { chatterIds, needBotInfo: true });

export const decodeChattersResponse = (payload: Buffer): LarkChatterInfo[] => {
  const response = decodeObject<{ chatters?: Record<string, Record<string, unknown>> }>(
    "chatters.PullChattersByIdsResponse",
    payload,
  );
  return Object.values(response.chatters ?? {}).map(chatterInfo);
};

function chatterInfo(chatter: Record<string, unknown>): LarkChatterInfo {
  const info: LarkChatterInfo = {
    id: String(chatter.id ?? ""),
    name: String(chatter.name ?? chatter.enUsName ?? ""),
    avatarUrl: normalizeAvatarUrl(String(chatter.avatarUrl ?? "")) || imageUrl(chatter.avatarImage),
    email: String(chatter.email || chatter.enterpriseEmail || ""),
  };
  if (typeof chatter.type === "number") info.type = chatter.type;
  return info;
}

export const encodeUserProfileRequest = (userId: string): Buffer =>
  encodeObject("users.PullUserProfileV2Request", { scene: 1, user_id: userId, source: 1 });

interface ProfileI18n {
  default_val?: string;
  i18n_vals?: Record<string, string>;
}
const profileLabel = (value?: ProfileI18n) =>
  (
    value?.i18n_vals?.zh_cn ||
    value?.i18n_vals?.zh_CN ||
    value?.default_val ||
    value?.i18n_vals?.en_us ||
    value?.i18n_vals?.en_US ||
    ""
  ).trim();

export function decodeUserProfileResponse(payload: Buffer, userId: string): LarkUserProfileInfo {
  const response = decodeObject<{
    chatter?: Record<string, unknown>;
    permission?: { can_not_find?: boolean };
    profile?: {
      fields?: Array<{ visible?: boolean; field_value_type?: number; field_val?: Buffer }>;
    };
  }>("users.PullUserProfileV2Response", payload);
  if (response.permission?.can_not_find || response.chatter?.id !== userId)
    throw new Error("个人资料未返回匹配用户或无读取权限，请重试。");
  const user = chatterInfo(response.chatter);
  const fields = response.profile?.fields?.filter((field) => field.field_value_type === 100) ?? [];
  if (!fields.length)
    return { ...user, departmentError: "个人协议未返回部门字段，可能未配置或无权限。" };
  const names: string[] = [];
  for (const field of fields) {
    if (field.visible !== true)
      return { ...user, departmentError: "部门字段不可见或未返回可见权限。" };
    const department = decodeProfileDepartment(field.field_val);
    if (department.departmentError) return { ...user, departmentError: department.departmentError };
    names.push(...department.departmentNames!);
  }
  return { ...user, departmentNames: [...new Set(names)], departmentError: null };
}

function decodeProfileDepartment(
  payload?: Buffer,
): Pick<LarkUserProfileInfo, "departmentNames" | "departmentError"> {
  try {
    if (!payload?.length) throw new Error("empty");
    const department = decodeObject<{
      department_paths?: Array<{
        accessible?: boolean;
        no_access_description?: ProfileI18n;
        department_nodes?: Array<{ department_name?: ProfileI18n }>;
      }>;
    }>("users.Profile.Department", payload);
    if (!department.department_paths?.length) throw new Error("empty");
    const names: string[] = [];
    for (const entry of department.department_paths) {
      if (entry.accessible !== true)
        return {
          departmentError: profileLabel(entry.no_access_description) || "部门路径无读取权限。",
        };
      const nodes = entry.department_nodes?.map((node) => profileLabel(node.department_name));
      if (!nodes?.length || nodes.some((name) => !name)) throw new Error("incomplete");
      names.push(nodes.join(" / "));
    }
    return { departmentNames: names, departmentError: null };
  } catch {
    return { departmentError: "部门数据缺失或不完整，请重试。" };
  }
}

export const encodePullFeedCardsRequest = (cursor?: number): Buffer =>
  encodeObject("feed.PullFeedCardsRequest", {
    type: 1,
    pullType: cursor ? 2 : 1,
    count: 100,
    cursor,
  });

export const decodeFeedCardsCursor = (payload: Buffer): number =>
  Number(
    decodeObject<{ nextCursor?: number }>("feed.PullFeedCardsResponse", payload).nextCursor ?? 0,
  );

export const decodeFeedCardsResponse = (payload: Buffer): LarkFeedCard[] => {
  const response = decodeObject<{ cards?: Array<Record<string, unknown>> }>(
    "feed.PullFeedCardsResponse",
    payload,
  );
  return (response.cards ?? []).map((card) => ({
    id: String(card.id ?? ""),
    type: Number(card.type ?? 0),
    updateTime: Number(card.updateTime ?? 0),
    parentCardId: String(card.parentCardId ?? ""),
  }));
};

export const encodePullMessagesByIdsRequest = (messageIds: string[]): Buffer =>
  encodeObject("messages.PullMessagesByIdsRequest", { messageIds });

export const decodePullMessagesByIdsResponse = (payload: Buffer): LarkIncomingMessage[] => {
  const response = decodeObject<{ messages?: Record<string, Record<string, unknown>> }>(
    "messages.PullMessagesByIdsResponse",
    payload,
  );
  return Object.values(response.messages ?? {}).map((message) => decodeMessage(message, false));
};

export const encodePullMessagesByPositionsRequest = (chatId: string, positions: number[]): Buffer =>
  encodeObject("messages.PullMessagesByPositionsRequest", { chatId, positions });

export interface LarkMarkReadInput {
  chatId: string;
  messageIds?: string[];
  maxPosition?: number;
  threadId?: string;
  threadMaxPosition?: number;
  foldIds?: string[];
}

export interface LarkMarkReadResult {
  lastMessagePosition: number;
  newMessageCount: number;
}

export const decodePutReadMessagesRequest = (payload: Buffer) =>
  decodeObject<{
    chatId?: string;
    messageIds?: string[];
    maxPosition?: number;
    threadId?: string;
    threadMaxPosition?: number;
    foldIds?: string[];
  }>("messages.PutReadMessagesRequest", payload);

export const encodePutReadMessagesResponse = (input: {
  lastMessagePosition?: number;
  newMessageCount?: number;
}): Buffer =>
  encodeObject("messages.PutReadMessagesResponse", {
    ...(input.lastMessagePosition !== undefined
      ? { lastMessagePosition: input.lastMessagePosition }
      : {}),
    ...(input.newMessageCount !== undefined ? { newMessageCount: input.newMessageCount } : {}),
  });

export const encodePutReadMessagesRequest = (input: LarkMarkReadInput): Buffer =>
  encodeObject("messages.PutReadMessagesRequest", {
    chatId: input.chatId,
    ...(input.messageIds?.length ? { messageIds: input.messageIds } : {}),
    // 网页端把 maxPosition 视为必填，话题已读默认传 -1；缺字段会被网关拒绝为 PB payload unmarshal failed。
    maxPosition: input.maxPosition ?? -1,
    ...(input.threadId ? { threadId: input.threadId } : {}),
    ...(input.threadMaxPosition !== undefined
      ? { threadMaxPosition: input.threadMaxPosition }
      : {}),
    ...(input.foldIds?.length ? { foldIds: input.foldIds } : {}),
  });

export const decodePutReadMessagesResponse = (payload: Buffer): LarkMarkReadResult => {
  if (!payload.length) return { lastMessagePosition: -1, newMessageCount: 0 };
  const response = decodeObject<{ lastMessagePosition?: number; newMessageCount?: number }>(
    "messages.PutReadMessagesResponse",
    payload,
  );
  return {
    lastMessagePosition: Number(response.lastMessagePosition ?? -1),
    newMessageCount: Number(response.newMessageCount ?? 0),
  };
};

export interface LarkThreadInfo {
  id: string;
  channelId?: string;
  rootMessageId?: string;
  updateTime?: string;
  lastMessagePosition?: number;
  messageStartPosition?: number;
}

export const encodePullThreadsByIdsRequest = (threadIds: string[]): Buffer =>
  encodeObject("threads.PullThreadsByIDsRequest", { threadIds, lastMessageCount: 0 });

export const decodeThreadsResponse = (payload: Buffer): LarkThreadInfo[] =>
  Object.values(
    decodeObject<{ threads?: Record<string, LarkThreadInfo> }>(
      "threads.PullThreadsByIDsResponse",
      payload,
    ).threads ?? {},
  ).map((thread) => {
    // A proto3 zero cursor is omitted on the wire. The first reply is at zero;
    // missing thread metadata must be checked separately from this scalar default.
    thread.lastMessagePosition ??= 0;
    return thread;
  });

export const encodePullThreadsByPositionsRequest = (
  channelId: string,
  positions: number[],
): Buffer =>
  encodeObject("threads.PullThreadsByPositionsRequest", {
    channelId,
    positions,
    lastMessageCount: 0,
  });

export const decodeThreadRootsResponse = (payload: Buffer): LarkIncomingMessage[] =>
  Object.values(
    decodeObject<{ rootMessages?: Record<string, Record<string, unknown>> }>(
      "threads.PullThreadsByIDsResponse",
      payload,
    ).rootMessages ?? {},
  ).map((message) => decodeMessage(message, false));

export const encodePullThreadMessagesRequest = (
  channelId: string,
  threadId: string,
  positions: number[],
): Buffer =>
  encodeObject("threads.PullThreadMessagesByPositionsRequest", { channelId, threadId, positions });

export const decodeThreadMessagesResponse = (payload: Buffer): LarkIncomingMessage[] => {
  const response = decodeObject<{
    messages?: Record<string, Record<string, unknown>>;
    channelId?: string;
    threadId?: string;
  }>("threads.PullThreadMessagesByPositionsResponse", payload);
  return Object.entries(response.messages ?? {}).map(([position, message]) =>
    decodeMessage(
      {
        ...message,
        chatId: message.chatId || response.channelId,
        threadId: message.threadId || response.threadId,
        threadPosition: message.threadPosition ?? Number(position),
        position: message.position ?? -3,
      },
      false,
    ),
  );
};

export const decodePullMessagesByPositionsResponse = (payload: Buffer): LarkIncomingMessage[] => {
  const response = decodeObject<{ messages?: Record<string, Record<string, unknown>> }>(
    "messages.PullMessagesByPositionsResponse",
    payload,
  );
  return Object.values(response.messages ?? {}).map((message) => decodeMessage(message, false));
};

export const decodePushMessages = (payload: Buffer): LarkIncomingMessage[] => {
  if (!payload.length) return [];
  const response = decodeObject<{
    messages?: Record<string, Record<string, unknown>>;
    messagesAtMe?: Record<string, boolean>;
  }>("messages.PushMessagesRequest", payload);
  const atMe = response.messagesAtMe ?? {};
  return Object.entries(response.messages ?? {}).map(([key, message]) =>
    decodeMessage(message, Boolean(atMe[String(message.id ?? key)] ?? atMe[key])),
  );
};

export const decodeBatchCopyMessages = (
  payload: Buffer,
): { ids: string[]; messages: LarkIncomingMessage[] } => {
  const response = decodeObject<{ messageIds?: string[]; lastMessage?: Record<string, unknown> }>(
    "messages.PushBatchCopyMessages",
    payload,
  );
  const ids = (response.messageIds ?? []).map(String);
  const last =
    response.lastMessage && response.lastMessage.id
      ? [decodeMessage(response.lastMessage, false)]
      : [];
  return { ids, messages: last };
};

export const decodeMessage = (
  message: Record<string, unknown>,
  atMe: boolean,
): LarkIncomingMessage => {
  const messageType = Number(message.type ?? 0);
  const contentBytes = asBuffer(message.content);
  const content = decodeMessageContent(messageType, contentBytes);
  const atUserIds = [
    ...((message.atOutChatterIds as string[] | undefined) ?? []),
    ...((message.atUserIdList as string[] | undefined) ?? []),
  ].map(String);
  return {
    messageId: String(message.id ?? ""),
    type: messageType,
    fromId: String(message.fromId ?? ""),
    chatId: String(message.chatId ?? message.channelId ?? ""),
    chatType: Number(message.chatType ?? 0),
    createTime: Number(message.createTime ?? 0),
    content,
    rootId: String(message.rootId ?? ""),
    parentId: String(message.parentId ?? ""),
    threadId: String(message.threadId ?? ""),
    position: Number(
      Number(message.position ?? 0) < 0 && message.threadPosition !== undefined
        ? message.threadPosition
        : (message.position ?? 0),
    ),
    cid: String(message.cid ?? ""),
    atUserIds,
    atMe,
    raw: {
      id: message.id,
      type: message.type,
      status: message.status,
      content: decodePersonalMessagePayload(messageType, contentBytes, content),
      fromId: message.fromId,
      fromType: message.fromType,
      chatId: message.chatId,
      channelId: message.channelId,
      chatType: message.chatType,
      rootId: message.rootId,
      parentId: message.parentId,
      threadId: message.threadId,
      position: message.position,
      threadPosition: message.threadPosition,
      ...(messageType === 14 ? { cardId: decodeCardResourceId(contentBytes) } : {}),
      createTime: message.createTime,
      cid: message.cid,
    },
  };
};

/** x-command 25：给消息添加表情回应。 */
export const encodePutReactionRequest = (messageId: string, reactionType: string): Buffer =>
  encodeObject("reactions.PutReactionRequest", { messageId, reactionType });

export const decodePutReactionRequest = (
  payload: Buffer,
): { messageId?: string; reactionType?: string } =>
  decodeObject("reactions.PutReactionRequest", payload);

export const decodePutReactionResponse = (payload: Buffer): { count?: number } =>
  decodeObject("reactions.PutReactionResponse", payload);

export const encodePutReactionResponse = (count: number): Buffer =>
  encodeObject("reactions.PutReactionResponse", { count });

export interface LarkMention {
  /**
   * 飞书数字 user_id（不是 open_id）。内部链路只传十进制 string；
   * number 仅保留给测试/旧调用的安全整数，bigint 供直接调用者使用。
   */
  userId: string | number | bigint;
  /** 展示名，不含前导 @。 */
  content: string;
  /** @ 在 text 中的起始下标（UTF-16 code unit）。省略时按正文顺序查找。 */
  offset?: number;
}

const MAX_INT64 = 9223372036854775807n;

const normalizeMentionUserId = (raw: LarkMention["userId"]): string => {
  if (typeof raw === "number" && !Number.isSafeInteger(raw)) {
    throw new Error("飞书 @ 提及的 userId 必须是安全整数或十进制字符串");
  }
  const value = String(raw).trim();
  if (value.startsWith("ou_")) {
    throw new Error(
      `飞书 @ 提及需要数字 user_id，不能使用 open_id（${value}）；协议层不做 open_id 兑换`,
    );
  }
  if (!/^\d+$/.test(value)) {
    throw new Error(`飞书 @ 提及的 userId 必须是十进制数字，收到 ${JSON.stringify(value)}`);
  }
  const id = BigInt(value);
  if (id <= 0n || id > MAX_INT64) {
    throw new Error(`飞书 @ 提及的 userId 超出 int64 范围：${value}`);
  }
  return id.toString();
};

const normalizeMentionContent = (raw: string): string => {
  if (typeof raw !== "string") throw new Error("飞书 @ 提及的 content 必须是字符串");
  const content = raw.startsWith("@") ? raw.slice(1) : raw;
  if (!content.trim()) throw new Error("飞书 @ 提及的 content（显示名）不能为空");
  return content;
};

interface LocatedMention {
  offset: number;
  token: string;
  userId: string;
  content: string;
}

const locateMentions = (text: string, mentions: LarkMention[]): LocatedMention[] => {
  let cursor = 0;
  const located = mentions.map((mention) => {
    const content = normalizeMentionContent(mention.content);
    const userId = normalizeMentionUserId(mention.userId);
    const token = `@${content}`;
    let offset: number;
    if (mention.offset === undefined) {
      offset = text.indexOf(token, cursor);
      if (offset < 0) throw new Error(`飞书 @ 提及 ${token} 未在正文中找到`);
    } else {
      offset = mention.offset;
      if (!Number.isInteger(offset) || offset < 0) {
        throw new Error(`飞书 @ 提及的 offset 必须是非负整数，收到 ${String(mention.offset)}`);
      }
      if (text.slice(offset, offset + token.length) !== token) {
        throw new Error(`飞书 @ 提及 offset=${offset} 与正文不匹配，期望 ${token}`);
      }
    }
    if (offset < cursor) throw new Error("飞书 @ 提及的 offset 不能重叠或乱序");
    cursor = offset + token.length;
    return { offset, token, userId, content };
  });
  return located;
};

type RichTextSegment =
  | { kind: "text"; content: string }
  | { kind: "at"; content: string; userId: string };

const buildMessageSegments = (text: string, mentions: LarkMention[]): RichTextSegment[] => {
  if (!mentions.length) return [{ kind: "text", content: text }];
  const located = locateMentions(text, mentions);
  const segments: RichTextSegment[] = [];
  let cursor = 0;
  for (const mention of located) {
    if (mention.offset > cursor)
      segments.push({ kind: "text", content: text.slice(cursor, mention.offset) });
    segments.push({ kind: "at", content: mention.content, userId: mention.userId });
    cursor = mention.offset + mention.token.length;
  }
  if (cursor < text.length) segments.push({ kind: "text", content: text.slice(cursor) });
  return segments;
};

const applyReplyTarget = (
  request: Record<string, unknown>,
  input: { rootId?: string; quote?: boolean; threadChat?: boolean },
): void => {
  if (!input.rootId) return;
  request.rootId = input.rootId;
  request.parentId = input.rootId;
  if (!input.quote && !input.threadChat) request.isReplyInThread = true;
};

export const encodePutMessageRequest = (input: {
  chatId: string;
  text: string;
  requestId?: string;
  mentions?: LarkMention[];
  rootId?: string;
  quote?: boolean;
  threadChat?: boolean;
}): Buffer => {
  const segments = buildMessageSegments(input.text, input.mentions ?? []);
  const elementIds: string[] = [];
  const dictionary: Record<string, { tag: number; property: Buffer }> = {};
  for (const segment of segments) {
    // A durable delivery ID also fixes the rich-text envelope across retries.
    const elementId = input.requestId
      ? `${input.requestId}-${elementIds.length}`
      : generateRequestCid();
    elementIds.push(elementId);
    dictionary[elementId] =
      segment.kind === "text"
        ? {
            tag: TAG.TEXT,
            property: encodeObject("entities.RichTextElement.TextProperty", {
              content: segment.content,
            }),
          }
        : {
            tag: TAG.AT,
            property: encodeObject("entities.RichTextElement.AtProperty", {
              userId: segment.userId,
              content: segment.content,
            }),
          };
  }
  // AT 元素保留正文里的重复 @；atUserIdList 是通知集合，按首次出现去重。
  const atUserIds = [
    ...new Set(
      segments
        .filter(
          (segment): segment is Extract<RichTextSegment, { kind: "at" }> => segment.kind === "at",
        )
        .map((segment) => segment.userId),
    ),
  ];
  const request: Record<string, unknown> = {
    type: 4,
    chatId: input.chatId,
    cid: input.requestId ?? generateRequestCid(),
    isNotified: true,
    version: 1,
    content: {
      richText: {
        elementIds,
        innerText: input.text,
        elements: {
          dictionary,
        },
      },
    },
  };
  if (atUserIds.length) request.atUserIdList = atUserIds;
  applyReplyTarget(request, input);
  return encodeObject("messages.PutMessageRequest", request);
};

export const encodePutImageMessageRequest = (input: {
  chatId: string;
  imageKey: string;
  rootId?: string;
  quote?: boolean;
  threadChat?: boolean;
}): Buffer => {
  const imageKey = input.imageKey.trim();
  if (!imageKey) throw new Error("飞书图片消息缺少 imageKey");
  const request: Record<string, unknown> = {
    type: 5,
    chatId: input.chatId,
    cid: generateRequestCid(),
    isNotified: true,
    version: 1,
    content: {
      // 飞书 Web 网关要求 IMAGE 消息同时携带 imageKey(2) 与 cryptoToken(10)，缺后者会返回 HTTP 400。
      imageKey,
      cryptoToken: imageKey,
    },
  };
  applyReplyTarget(request, input);
  return encodeObject("messages.PutMessageRequest", request);
};

export const encodePutFileMessageRequest = (input: {
  chatId: string;
  fileKey: string;
  fileName: string;
  fileSize: number;
  fileMime?: string;
  rootId?: string;
  quote?: boolean;
  threadChat?: boolean;
}): Buffer => {
  const fileKey = input.fileKey.trim();
  if (!fileKey) throw new Error("飞书文件消息缺少 fileKey");
  const fileName = input.fileName.trim() || "file";
  if (!Number.isFinite(input.fileSize) || input.fileSize < 0) {
    throw new Error(`飞书文件消息的 fileSize 无效：${String(input.fileSize)}`);
  }
  const content: Record<string, unknown> = {
    fileKey,
    fileName,
    fileSize: String(Math.floor(input.fileSize)),
  };
  if (input.fileMime?.trim()) content.fileMime = input.fileMime.trim();
  const request: Record<string, unknown> = {
    type: 3,
    chatId: input.chatId,
    cid: generateRequestCid(),
    isNotified: true,
    version: 1,
    content,
  };
  applyReplyTarget(request, input);
  return encodeObject("messages.PutMessageRequest", request);
};

export const decodePutMessageResponse = (content: Buffer): string => {
  if (!content.length) return "";
  const response = decodeObject<{ message?: { id?: string } }>(
    "messages.PutMessageResponse",
    content,
  );
  return String(response.message?.id ?? "");
};

export interface LarkPutTransmitMessageInput {
  chatId: string;
  messageId: string;
  cid?: string;
  /** 已有话题的 Web 内部 threadId；传入时按 TOPIC_ONLY 转发到该话题内。 */
  threadId?: string;
}

export interface LarkTransmitMessageResponse {
  messages: Record<string, { id: string; chatId?: string; threadId?: string }>;
  threadMessages: Record<
    string,
    { chatId: string; messageId: string; failed: boolean; cid: string }
  >;
}

/**
 * x-command 51（messages.PutTransmitMessageRequest）：以当前登录用户身份原样转发消息（含交互卡片）。
 * 飞书 Web 网关要求每个目标会话都携带 cids[chatId]（缺失时返回 400 "CIDs required"）；
 * 转发到已有话题时需通过 targets[chatId]（targetType=TOPIC_ONLY, threadIdsCidsMap={ [threadId]: cid }）声明目标话题。
 */
export const encodePutTransmitMessageRequest = (input: LarkPutTransmitMessageInput): Buffer => {
  const chatId = input.chatId.trim();
  if (!chatId) throw new Error("飞书消息转发缺少目标 chatId");
  const messageId = input.messageId.trim();
  if (!messageId) throw new Error("飞书消息转发缺少源 messageId");
  const cid = input.cid?.trim() || generateRequestCid();
  const threadId = input.threadId?.trim();
  const request: Record<string, unknown> = {
    chatIds: [chatId],
    messageId,
    cids: { [chatId]: cid },
  };
  if (threadId) {
    request.targets = {
      [chatId]: {
        targetType: 2, // TOPIC_ONLY
        threadIdsCidsMap: { [threadId]: cid },
      },
    };
  }
  return encodeObject("messages.PutTransmitMessageRequest", request);
};

export const decodePutTransmitMessageRequest = (
  payload: Buffer,
): {
  chatIds: string[];
  messageId: string;
  cids: Record<string, string>;
  targets: Record<string, { targetType: number; threadIdsCidsMap: Record<string, string> }>;
} => {
  const decoded = decodeObject<{
    chatIds?: string[];
    messageId?: string;
    cids?: Record<string, string>;
    targets?: Record<string, { targetType?: number; threadIdsCidsMap?: Record<string, string> }>;
  }>("messages.PutTransmitMessageRequest", payload);
  const targets: Record<string, { targetType: number; threadIdsCidsMap: Record<string, string> }> =
    {};
  for (const [chatId, target] of Object.entries(decoded.targets ?? {})) {
    targets[chatId] = {
      targetType: Number(target?.targetType ?? 0),
      threadIdsCidsMap: Object.fromEntries(
        Object.entries(target?.threadIdsCidsMap ?? {}).map(([k, v]) => [String(k), String(v)]),
      ),
    };
  }
  return {
    chatIds: (decoded.chatIds ?? []).map(String),
    messageId: String(decoded.messageId ?? ""),
    cids: Object.fromEntries(
      Object.entries(decoded.cids ?? {}).map(([k, v]) => [String(k), String(v)]),
    ),
    targets,
  };
};

export const decodePutTransmitMessageResponse = (payload: Buffer): LarkTransmitMessageResponse => {
  if (!payload.length) return { messages: {}, threadMessages: {} };
  const decoded = decodeObject<{
    messages?: Record<string, { id?: string; chatId?: string; threadId?: string }>;
    threadMessages?: Record<
      string,
      { chatId?: string; message?: { id?: string }; failed?: boolean; cid?: string }
    >;
  }>("messages.PutTransmitMessageResponse", payload);
  const messages: LarkTransmitMessageResponse["messages"] = {};
  for (const [chatId, message] of Object.entries(decoded.messages ?? {})) {
    messages[chatId] = {
      id: String(message?.id ?? ""),
      ...(message?.chatId ? { chatId: String(message.chatId) } : {}),
      ...(message?.threadId ? { threadId: String(message.threadId) } : {}),
    };
  }
  const threadMessages: LarkTransmitMessageResponse["threadMessages"] = {};
  for (const [threadId, info] of Object.entries(decoded.threadMessages ?? {})) {
    threadMessages[threadId] = {
      chatId: String(info?.chatId ?? ""),
      messageId: String(info?.message?.id ?? ""),
      failed: Boolean(info?.failed),
      cid: String(info?.cid ?? ""),
    };
  }
  return { messages, threadMessages };
};

export const encodePutTransmitMessageResponse = (input: {
  messages?: Record<string, { id: string; chatId?: string; threadId?: string }>;
  threadMessages?: Record<
    string,
    { chatId?: string; message?: { id: string }; failed?: boolean; cid?: string }
  >;
}): Buffer =>
  encodeObject("messages.PutTransmitMessageResponse", {
    ...(input.messages ? { messages: input.messages } : {}),
    ...(input.threadMessages ? { threadMessages: input.threadMessages } : {}),
  });

export const decodePutFileResponse = (payload: Buffer): { key: string } => {
  if (!payload.length) return { key: "" };
  const response = decodeObject<{ key?: string }>("pan.PutFileResponse", payload);
  return { key: String(response.key ?? "") };
};

export const encodePutFileResponse = (key: string): Buffer =>
  encodeObject("pan.PutFileResponse", { key });

export const encodeCreateFileUploadRequest = (input: {
  fileName: string;
  fileSize: number;
  fileType?: number;
}): Buffer =>
  encodeObject("pan.CreateFileUploadRequest", {
    fileType: input.fileType ?? 1,
    fileName: input.fileName,
    fileSize: String(Math.floor(input.fileSize)),
  });

export const decodeCreateFileUploadRequest = (
  payload: Buffer,
): {
  fileType: number;
  fileName: string;
  fileSize: string;
} => {
  const decoded = decodeObject<{ fileType?: number; fileName?: string; fileSize?: string }>(
    "pan.CreateFileUploadRequest",
    payload,
  );
  return {
    fileType: Number(decoded.fileType ?? 0),
    fileName: String(decoded.fileName ?? ""),
    fileSize: String(decoded.fileSize ?? "0"),
  };
};

export const decodeCreateFileUploadResponse = (
  payload: Buffer,
): { uploadId: string; isSwifted: boolean } => {
  if (!payload.length) return { uploadId: "", isSwifted: false };
  const decoded = decodeObject<{ uploadId?: string; isSwifted?: boolean }>(
    "pan.CreateFileUploadResponse",
    payload,
  );
  return {
    uploadId: String(decoded.uploadId ?? ""),
    isSwifted: Boolean(decoded.isSwifted),
  };
};

export const encodeCreateFileUploadResponse = (input: {
  uploadId: string;
  isSwifted?: boolean;
}): Buffer =>
  encodeObject("pan.CreateFileUploadResponse", {
    uploadId: input.uploadId,
    ...(input.isSwifted ? { isSwifted: true } : {}),
  });

export const decodeUploadFilePartResponse = (
  payload: Buffer,
): { partId: number; crc32: number } => {
  if (!payload.length) return { partId: 0, crc32: 0 };
  const decoded = decodeObject<{ partId?: number; crc32?: number }>(
    "pan.UploadFilePartResponse",
    payload,
  );
  return {
    partId: Number(decoded.partId ?? 0) >>> 0,
    crc32: Number(decoded.crc32 ?? 0) >>> 0,
  };
};

export const encodeUploadFilePartResponse = (input: { partId: number; crc32: number }): Buffer =>
  encodeObject("pan.UploadFilePartResponse", {
    partId: input.partId >>> 0,
    crc32: input.crc32 >>> 0,
  });

export const encodeCompleteFileUploadRequest = (input: {
  uploadId: string;
  fileName: string;
  mime?: string;
  partToCrc32: Record<number, number>;
  fileType?: number;
}): Buffer => {
  const partToCrc32: Record<string, number> = {};
  for (const [partId, checksum] of Object.entries(input.partToCrc32)) {
    partToCrc32[partId] = Number(checksum) >>> 0;
  }
  return encodeObject("pan.CompleteFileUploadRequest", {
    uploadId: input.uploadId,
    fileType: input.fileType ?? 1,
    partToCrc32,
    fileName: input.fileName,
    ...(input.mime ? { mime: input.mime } : {}),
  });
};

export const decodeCompleteFileUploadRequest = (
  payload: Buffer,
): {
  uploadId: string;
  fileType: number;
  partToCrc32: Record<string, number>;
  fileName: string;
  mime: string;
} => {
  const decoded = decodeObject<{
    uploadId?: string;
    fileType?: number;
    partToCrc32?: Record<string, number>;
    fileName?: string;
    mime?: string;
  }>("pan.CompleteFileUploadRequest", payload);
  const partToCrc32: Record<string, number> = {};
  for (const [key, value] of Object.entries(decoded.partToCrc32 ?? {})) {
    partToCrc32[key] = Number(value) >>> 0;
  }
  return {
    uploadId: String(decoded.uploadId ?? ""),
    fileType: Number(decoded.fileType ?? 0),
    partToCrc32,
    fileName: String(decoded.fileName ?? ""),
    mime: String(decoded.mime ?? ""),
  };
};

export const decodeCompleteFileUploadResponse = (
  payload: Buffer,
): { code: number; cryptoToken: string } => {
  if (!payload.length) return { code: 0, cryptoToken: "" };
  const decoded = decodeObject<{ code?: number; cryptoToken?: string }>(
    "pan.CompleteFileUploadResponse",
    payload,
  );
  return {
    code: Number(decoded.code ?? 0),
    cryptoToken: String(decoded.cryptoToken ?? ""),
  };
};

export const encodeCompleteFileUploadResponse = (input: {
  code?: number;
  cryptoToken?: string;
}): Buffer =>
  encodeObject("pan.CompleteFileUploadResponse", {
    ...(input.code !== undefined ? { code: input.code } : {}),
    ...(input.cryptoToken ? { cryptoToken: input.cryptoToken } : {}),
  });

const TAG = {
  TEXT: 1,
  IMG: 2,
  P: 3,
  AT: 5,
  A: 6,
  EMOTION: 10,
  LINK: 17,
  MEDIA: 18,
  DOCS: 22,
  UL: 26,
  OL: 27,
  LI: 28,
  QUOTE: 29,
  CODE: 30,
  CODE_BLOCK: 31,
  CODE_BLOCK_V2: 37,
} as const;

const BLOCK_TAGS = new Set<number>([
  TAG.P,
  TAG.DOCS,
  TAG.UL,
  TAG.OL,
  TAG.LI,
  TAG.QUOTE,
  TAG.CODE,
  TAG.CODE_BLOCK,
  TAG.CODE_BLOCK_V2,
]);

const extractRichText = (rich: Record<string, unknown> | undefined): string => {
  if (!rich) return "";
  const elements = rich.elements as
    | { dictionary?: Record<string, Record<string, unknown>> }
    | undefined;
  const dictionary = elements?.dictionary ?? {};
  const seen = new Set<string>();
  let output = "";

  // oxlint-disable-next-line complexity -- Each attributed rich-text tag has distinct protobuf property decoding.
  const leaf = (tag: number, property: Buffer) => {
    try {
      if (tag === TAG.TEXT || tag === TAG.P) {
        output +=
          decodeObject<{ content?: string }>("entities.RichTextElement.TextProperty", property)
            .content ?? "";
      } else if (tag === TAG.AT) {
        output +=
          decodeObject<{ content?: string }>("entities.RichTextElement.AtProperty", property)
            .content ?? "";
      } else if (tag === TAG.A || tag === TAG.LINK) {
        const anchor = decodeObject<{
          href?: string;
          content?: string;
          textContent?: string;
          isCustom?: boolean;
          scene?: number;
        }>("entities.RichTextElement.AnchorProperty", property);
        if (anchor.content && anchor.content !== anchor.href && (anchor.isCustom || anchor.scene)) {
          output += `${anchor.content}(${anchor.href ?? ""})`;
        } else {
          output += anchor.href || anchor.content || anchor.textContent || "";
        }
      } else if (tag === TAG.CODE || tag === TAG.CODE_BLOCK) {
        output +=
          decodeObject<{ content?: string }>("entities.RichTextElement.CodeBlockProperty", property)
            .content ?? "";
      } else if (tag === TAG.IMG) {
        output += "[图片]";
      } else if (tag === TAG.EMOTION) {
        output += "[表情]";
      } else if (tag === TAG.MEDIA) {
        output += "[视频]";
      }
    } catch {
      // 未知属性按空叶子处理，不让一条坏消息毁掉整批推送。
    }
  };

  const walk = (key: string, ordered: boolean, index: number) => {
    const element = dictionary[key];
    if (!element || seen.has(key)) return;
    seen.add(key);
    const tag = Number(element.tag ?? 0);
    const children = (element.childIds as string[] | undefined) ?? [];
    if (tag === TAG.LI) output += ordered ? `${index + 1}. ` : "- ";
    if (children.length) {
      if (BLOCK_TAGS.has(tag) && tag !== TAG.LI && output && !output.endsWith("\n")) output += "\n";
      children.forEach((child, childIndex) => walk(child, tag === TAG.OL, childIndex));
      if (BLOCK_TAGS.has(tag) && !output.endsWith("\n")) output += "\n";
    } else {
      leaf(tag, asBuffer(element.property));
      if (tag === TAG.P && !output.endsWith("\n")) output += "\n";
    }
  };

  const roots = ((rich.elementIds as string[] | undefined) ?? []).filter(
    (key) => key in dictionary,
  );
  const listed = new Set(roots);
  const remaining = Object.keys(dictionary)
    .filter((key) => !listed.has(key))
    .sort((left, right) => Number(left) - Number(right));
  for (const key of [...roots, ...remaining]) walk(key, false, 0);
  return output.trim();
};

function decodeCardResourceId(content: Buffer): string | undefined {
  try {
    return decodeObject<{ cardId?: string }>("messages.CardContent", content).cardId;
  } catch {
    return undefined;
  }
}

export const encodePullCardResourcesRequest = (messages: LarkIncomingMessage[]): Buffer =>
  encodeObject("cards.PullRequest", {
    bizType: 1,
    bizId: messages.map((message) => ({
      bizId: message.messageId,
      hostCardId: message.raw.cardId,
    })),
  });

export const decodeCardResourcesResponse = (
  payload: Buffer,
): Record<
  string,
  {
    errCode?: number;
    card?: { content?: { card?: string } };
  }
> =>
  decodeObject<{
    bizResults?: Record<string, { errCode?: number; card?: { content?: { card?: string } } }>;
  }>("cards.PullResponse", payload).bizResults ?? {};

function decodeCardContent(content: Buffer): string {
  if (content.length > 256 * 1024) return "";
  try {
    const json = content.toString("utf8").trim();
    if (json.startsWith("{")) return parseLarkInteractiveCardText(json, "body");
    const card = decodeObject<{ richText?: Record<string, unknown> }>(
      "messages.CardContent",
      content,
    );
    return extractRichText(card.richText);
  } catch {
    // A malformed card must not stop a message batch or become a trigger placeholder.
    return "";
  }
}

export const decodeMessageContent = (messageType: number, content: Buffer): string => {
  if (!content.length) return "";
  if (messageType === 14) return decodeCardContent(content);
  try {
    if (messageType === 4) {
      const text = decodeObject<{ text?: string; richText?: Record<string, unknown> }>(
        "messages.TextContent",
        content,
      );
      return (extractRichText(text.richText) || text.text || "").trim();
    }
    if (messageType === 2) {
      const post = decodeObject<{
        title?: string;
        text?: string;
        richText?: Record<string, unknown>;
      }>("messages.PostContent", content);
      const body = extractRichText(post.richText) || post.text || "";
      return [post.title, body].filter(Boolean).join("\n").trim();
    }
    if (messageType === 5) return "[图片]";
    if (messageType === 3) return "[文件]";
    if (messageType === 7) return "[语音]";
    if (messageType === 10) return "[表情包]";
    if (messageType === 11) return "[合并转发]";
    if (messageType === 15) return "[视频]";
    if (messageType === 6) return decodeSystemContent(content);
  } catch {
    return "[消息解析失败]";
  }
  return `[消息类型 ${messageType}]`;
};

function decodeSystemContent(content: Buffer): string {
  try {
    const system = decodeObject<{ template?: string; variables?: Record<string, string> }>(
      "messages.SystemContent",
      content,
    );
    const template = (system.template ?? "").trim();
    if (!template) return "[系统消息]";
    const text = template
      .replace(/\{([a-zA-Z0-9_]+)\}/gu, (_match, key: string) => system.variables?.[key] ?? "")
      .replace(/\s{2,}/gu, " ")
      .trim();
    return text || "[系统消息]";
  } catch {
    return "[系统消息]";
  }
}

/** Convert the wire body once, before it becomes message_content or Agent data. */
export function decodePersonalMessagePayload(
  messageType: number,
  bytes: Buffer,
  text = decodeMessageContent(messageType, bytes),
): string {
  try {
    if (bytes.length > 256 * 1024) throw new Error("oversized content");
    if (!bytes.length) return JSON.stringify({ text });
    const json = bytes.toString("utf8").trim();
    let body: Record<string, unknown>;
    if (json.startsWith("{")) {
      body = JSON.parse(json);
    } else {
      const contentTypes: Record<number, string> = {
        4: "TextContent",
        2: "PostContent",
        6: "SystemContent",
        14: "CardContent",
        // Image/file/video bodies are stored exactly as sent and share the
        // PutMessageRequest.Content wire schema (imageKey=2, fileKey=6,
        // cryptoToken=10, fileName=11), unlike text/post/card which have a
        // distinct read schema. Without this, a pure image message decodes to
        // `{}` and its imageKey is dropped before resource extraction.
        3: "PutMessageRequest.Content",
        5: "PutMessageRequest.Content",
        15: "PutMessageRequest.Content",
      };
      const contentType = contentTypes[messageType];
      body = contentType ? decodeObject(`messages.${contentType}`, bytes) : {};
    }
    return JSON.stringify(preprocessPersonalContent({ ...body, text }, decodeRichTextProperty));
  } catch {
    return JSON.stringify({ text, decodeError: "消息解析失败" });
  }
}

function decodeRichTextProperty(tag: number, bytes: Buffer): unknown {
  const schemas: Record<number, string> = {
    [TAG.TEXT]: "TextProperty",
    [TAG.IMG]: "ImageProperty",
    [TAG.P]: "TextProperty",
    [TAG.AT]: "AtProperty",
    [TAG.A]: "AnchorProperty",
    [TAG.LINK]: "AnchorProperty",
    [TAG.CODE]: "CodeBlockProperty",
    [TAG.CODE_BLOCK]: "CodeBlockProperty",
  };
  if (!bytes.length) return {};
  const propertyType = schemas[tag];
  return propertyType
    ? decodeObject(`entities.RichTextElement.${propertyType}`, bytes)
    : decodeBinaryContent(bytes);
}

// COMPAT(lark-personal-content): added in v0.19.2, remove after 2027-06-13.
// Retained tasks used to save the protobuf body as Base64. Their text may have
// been enriched or edited, so preserve it while converting the source structure.
export function preconvertPersonalMessageContent(
  raw: Record<string, unknown>,
  text: string,
): Record<string, unknown> {
  if (typeof raw.type !== "number" || typeof raw.content !== "string") return raw;
  try {
    const original: unknown = JSON.parse(raw.content);
    const converted = preprocessPersonalContent(original, decodeRichTextProperty);
    return converted === original ? raw : { ...raw, content: JSON.stringify(converted) };
  } catch {
    const encoded = raw.content;
    const bytes = Buffer.from(encoded, "base64");
    const valid = bytes.toString("base64").replace(/=+$/u, "") === encoded.replace(/=+$/u, "");
    const content = valid
      ? decodePersonalMessagePayload(raw.type, bytes, text)
      : JSON.stringify({ text, decodeError: "消息解析失败" });
    return { ...raw, content };
  }
}

export const requestId = (): string => generateRequestId();

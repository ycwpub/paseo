import type { LarkUserAccount } from "@getpaseo/protocol/channel/lark/user-identity";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import { buildLarkSubstituteRelayChatName } from "./lark-substitute-relay-chat-name.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkChatInfo, LarkChatterInfo } from "./user-session/protocol/proto.js";

interface PersonalBotReplyChatInput {
  account: Pick<LarkUserAccount, "userId" | "name" | "email" | "region">;
  client: LarkProtocolClientLike;
  config: StoredLarkChannelConfig;
  adapter: LarkChannelClientAdapter;
  source: { chatId: string; chatType: "group" | "p2p"; senderId: string };
  oauth: { authorized: boolean; openId: string | null; email: string | null };
  userAccessToken: string;
  ensureBotInGroup: (chatId: string) => Promise<void>;
  assertCurrent: () => void;
}

export interface PersonalBotReplyChat {
  chatId: string;
  replyRootId?: string;
  relay?: { ownerOpenId: string; peerOpenId: string };
}

function emailKey(value: string | null | undefined): string {
  return value?.trim().toLowerCase() ?? "";
}

export async function resolvePersonalBotReplyChat(
  input: PersonalBotReplyChatInput,
): Promise<PersonalBotReplyChat> {
  const { account, client, config, source, oauth, assertCurrent } = input;
  assertCurrent();
  if (!/^\d+$/u.test(source.chatId) || !config.appId)
    throw new Error("个人消息缺少数字会话 ID 或回答机器人应用");
  if (account.region !== config.domain)
    throw new Error("个人账号与回答机器人必须使用同一飞书或 Lark 区域");
  if (!oauth.authorized || !oauth.openId)
    throw new Error("自动邀请机器人或创建替身群需要先完成回答机器人的飞书用户 OAuth 授权");
  if (!client.lookup) throw new Error("当前个人连接不支持查询原群和用户身份");
  const directory = await client.lookup([source.chatId], [account.userId, source.senderId]);
  assertCurrent();
  const ownerEmail = emailKey(account.email || directory.chatters.get(account.userId)?.email);
  if (!ownerEmail || ownerEmail !== emailKey(oauth.email))
    throw new Error("回答机器人的 OAuth 授权用户与个人读取账号必须为同一用户，请重新授权");
  if (source.chatType === "group")
    return resolveGroupReplyChat(input, directory.chats.get(source.chatId));
  return resolvePrivateReplyChat({
    input,
    peer: directory.chatters.get(source.senderId),
    appId: config.appId,
    ownerOpenId: oauth.openId,
  });
}

async function resolveGroupReplyChat(
  input: PersonalBotReplyChatInput,
  chat: LarkChatInfo | undefined,
): Promise<PersonalBotReplyChat> {
  const { adapter, config, source, assertCurrent } = input;
  if (!chat || chat.id !== source.chatId || chat.type === 1)
    throw new Error("无法确认个人消息所属原群");
  let chatId = chat.openChatId;
  if (!chatId?.startsWith("oc_") && input.client.resolveChatOpenId) {
    chatId = await input.client.resolveChatOpenId(source.chatId);
    assertCurrent();
  }
  if (!chatId?.startsWith("oc_")) {
    if (!adapter.resolveChats || !chat.name.trim())
      throw new Error("无法解析个人消息所属原群的机器人会话 ID");
    const matches = (await adapter.resolveChats(config, chat.name, input.userAccessToken)).filter(
      (entry) => entry.groupId === source.chatId && entry.chatId.startsWith("oc_"),
    );
    assertCurrent();
    const ids = new Set(matches.map((entry) => entry.chatId));
    if (ids.size !== 1) throw new Error("无法唯一确认个人消息所属原群的机器人会话 ID");
    chatId = matches[0]!.chatId;
  }
  assertCurrent();
  await input.ensureBotInGroup(chatId);
  assertCurrent();
  return { chatId };
}

async function resolvePrivateReplyChat({
  input,
  peer,
  appId,
  ownerOpenId,
}: {
  input: PersonalBotReplyChatInput;
  peer: LarkChatterInfo | undefined;
  appId: string;
  ownerOpenId: string;
}): Promise<PersonalBotReplyChat> {
  const { adapter, config, source, account, assertCurrent } = input;
  const peerEmail = emailKey(peer?.email);
  if (
    !peer ||
    peer.id !== source.senderId ||
    peer.type === 2 ||
    !peerEmail ||
    source.senderId === account.userId
  )
    throw new Error("无法确认私聊对方的用户身份与邮箱，不能创建替身群");
  if (!adapter.resolveUsersByEmails || !adapter.createSubstituteRelayChat)
    throw new Error("当前飞书连接不支持解析私聊对方或创建替身群");
  const peers = (await adapter.resolveUsersByEmails(config, [peerEmail])).filter(
    (entry) => emailKey(entry.email) === peerEmail && entry.openId.startsWith("ou_"),
  );
  assertCurrent();
  const ids = new Set(peers.map((entry) => entry.openId));
  if (ids.size !== 1 || peers[0]!.openId === ownerOpenId)
    throw new Error("无法唯一确认私聊对方在回答机器人应用下的用户身份");
  const peerOpenId = peers[0]!.openId;
  const chatId = await adapter.createSubstituteRelayChat(
    config,
    {
      name: buildLarkSubstituteRelayChatName(account.name, peer.name),
      authorizedUserOpenId: ownerOpenId,
      peerOpenId,
      botAppId: appId,
    },
    input.userAccessToken,
  );
  assertCurrent();
  if (!chatId.startsWith("oc_")) throw new Error("创建替身群未返回有效机器人会话 ID");
  return { chatId, relay: { ownerOpenId, peerOpenId } };
}

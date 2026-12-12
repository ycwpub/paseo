import { useCallback, useEffect, useRef, useState } from "react";
import type {
  LarkDirectory,
  LarkDirectoryChat,
  LarkDirectoryUser,
} from "@getpaseo/protocol/messages";
import type { LarkTaskIdentity } from "@getpaseo/protocol/channel/lark/task-identity";
import { useLarkUserIdentity } from "./use-lark-user-identity";
import { useLarkChatDirectory } from "./use-lark-chat-directory";

export function useLarkTaskDirectory({
  serverId,
  supported,
  identity,
  directory,
  resolveUsers,
  resolveChats,
}: {
  serverId: string;
  supported: boolean;
  identity: LarkTaskIdentity;
  directory: LarkDirectory | null;
  resolveUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
}) {
  const personal = useLarkUserIdentity(serverId, supported);
  const [loaded, setLoaded] = useState<{ accountId: string; directory: LarkDirectory } | null>(
    null,
  );
  const accountId = identity.type === "user" ? identity.accountId : null;
  const { request } = personal;
  const onLoaded = useCallback(
    (
      chats: NonNullable<
        import("@getpaseo/protocol/channel/lark/user-identity").LarkUserIdentityResponse["chats"]
      >,
    ) => {
      if (!accountId) return;
      setLoaded({
        accountId,
        directory: {
          users: [],
          chats: chats.map((chat) => ({
            appId: accountId,
            groupId: chat.id,
            chatId: chat.id,
            name: chat.name,
            updatedAt: chat.updatedAt ?? "",
          })),
        },
      });
    },
    [accountId],
  );
  const query = useLarkChatDirectory({
    accountId: accountId ?? "",
    connected: personal.connected,
    start: "",
    end: "",
    request,
    onLoaded,
  });
  const load = useRef(query.load);
  load.current = query.load;
  useEffect(() => {
    if (supported && accountId && personal.connected) void load.current();
  }, [accountId, request, supported, personal.connected]);
  let currentDirectory = directory;
  if (accountId) {
    currentDirectory = loaded?.accountId === accountId ? loaded.directory : null;
  }
  const personalUsers = useCallback(async (): Promise<LarkDirectoryUser[]> => {
    throw new Error("个人账号请填写数字用户 ID，不能使用机器人邮箱目录解析");
  }, []);
  const personalChats = useCallback(
    async (_id: string, search: string) => {
      return (currentDirectory?.chats ?? []).filter(
        (chat) => chat.chatId === search || chat.name.includes(search),
      );
    },
    [currentDirectory],
  );
  return {
    accounts: personal.accounts,
    directory: currentDirectory,
    error: query.error ?? personal.error?.message,
    loading: query.loading,
    progress: query.progress,
    cancel: query.cancel,
    resolveUsers: accountId ? personalUsers : resolveUsers,
    resolveChats: accountId ? personalChats : resolveChats,
  };
}

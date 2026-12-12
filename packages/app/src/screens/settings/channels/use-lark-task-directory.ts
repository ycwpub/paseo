import { useCallback, useEffect, useState } from "react";
import type {
  LarkDirectory,
  LarkDirectoryChat,
  LarkDirectoryUser,
} from "@getpaseo/protocol/messages";
import type { LarkTaskIdentity } from "@getpaseo/protocol/channel/lark/task-identity";
import { useLarkUserIdentity } from "./use-lark-user-identity";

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
  const [error, setError] = useState<string | null>(null);
  const accountId = identity.type === "user" ? identity.accountId : null;
  const { request } = personal;
  useEffect(() => {
    if (!supported || !accountId) return;
    let active = true;
    setError(null);
    void request({ op: "chats", accountId })
      .then((response) => {
        if (!active) return null;
        setLoaded({
          accountId,
          directory: {
            users: [],
            chats: (response.chats ?? []).map((chat) => ({
              appId: accountId,
              groupId: chat.id,
              chatId: chat.id,
              name: chat.name,
              updatedAt: chat.updatedAt ?? "",
            })),
          },
        });
        return null;
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      active = false;
    };
  }, [accountId, request, supported]);
  let currentDirectory = directory;
  if (accountId) {
    currentDirectory = loaded?.accountId === accountId ? loaded.directory : null;
  }
  const personalUsers = useCallback(async (): Promise<LarkDirectoryUser[]> => {
    throw new Error("个人账号请填写数字用户 ID，不能使用机器人邮箱目录解析");
  }, []);
  const personalChats = useCallback(
    async (_id: string, query: string) => {
      return (currentDirectory?.chats ?? []).filter(
        (chat) => chat.chatId === query || chat.name.includes(query),
      );
    },
    [currentDirectory],
  );
  return {
    accounts: personal.accounts,
    directory: currentDirectory,
    error: error ?? personal.error?.message,
    resolveUsers: accountId ? personalUsers : resolveUsers,
    resolveChats: accountId ? personalChats : resolveChats,
  };
}

import { useCallback, useRef, useState } from "react";
import type {
  LarkDirectory,
  LarkDirectoryChat,
  LarkDirectoryUser,
} from "@getpaseo/protocol/messages";
import type { LarkTaskIdentity } from "@getpaseo/protocol/channel/lark/task-identity";
import type { LarkUserIdentityResponse } from "@getpaseo/protocol/channel/lark/user-identity";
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
  const accountId = identity.type === "user" ? identity.accountId : null;
  const { request } = personal;
  const onLoaded = useCallback(() => {}, []);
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
  const scope = useRef({ accountId, request, serverId, connected: personal.connected });
  if (
    scope.current.accountId !== accountId ||
    scope.current.request !== request ||
    scope.current.serverId !== serverId ||
    scope.current.connected !== personal.connected
  )
    scope.current = { accountId, request, serverId, connected: personal.connected };
  const currentScope = scope.current;
  const [loaded, setLoaded] = useState<{ scope: typeof currentScope; value: LarkDirectory } | null>(
    null,
  );
  const cached = useRef<{
    scope: typeof currentScope;
    value: LarkDirectory;
    expiresAt: number;
  } | null>(null);
  const pending = useRef<{ scope: typeof currentScope; value: Promise<LarkDirectory> } | null>(
    null,
  );
  const checkScope = useCallback(
    (id: string) => {
      if (!supported || !personal.connected) throw new Error("请先连接主机后查询。");
      if (!accountId || id !== accountId || scope.current !== currentScope)
        throw new Error("账号或主机已变化，请重新查询。");
    },
    [accountId, currentScope, personal.connected, supported],
  );
  const ensureDirectory = useCallback(
    async (id: string): Promise<LarkDirectory> => {
      checkScope(id);
      if (cached.current?.scope === currentScope && cached.current.expiresAt > Date.now())
        return cached.current.value;
      if (pending.current?.scope === currentScope) return pending.current.value;
      const reading = (async () => {
        const response = await load.current({ throwOnError: true });
        checkScope(id);
        if (!response) throw new Error("群聊读取未完成，请重试。");
        const value = personalDirectory(id, response);
        cached.current = { scope: currentScope, value, expiresAt: Date.now() + 300_000 };
        setLoaded({ scope: currentScope, value });
        return value;
      })();
      pending.current = { scope: currentScope, value: reading };
      try {
        return await reading;
      } finally {
        if (pending.current?.value === reading) pending.current = null;
      }
    },
    [checkScope, currentScope],
  );
  let currentDirectory = directory;
  if (accountId) currentDirectory = loaded?.scope === currentScope ? loaded.value : null;
  const personalUsers = useCallback(
    async (id: string, searches: string[]): Promise<LarkDirectoryUser[]> => {
      checkScope(id);
      const matches = new Map<string, LarkDirectoryUser>();
      const numeric = searches
        .map((search) => search.trim())
        .filter((search) => /^\d+$/u.test(search));
      if (numeric.length) {
        const response = await request({ op: "users", accountId: id, userIds: numeric });
        checkScope(id);
        if (response.error) throw new Error(response.error);
        for (const user of response.users ?? []) {
          if (numeric.includes(user.id))
            matches.set(user.id, {
              appId: id,
              openId: user.id,
              displayName: user.name,
              email: null,
              updatedAt: "",
            });
        }
      }
      const names = searches
        .filter((search) => !/^\d+$/u.test(search.trim()))
        .map((search) => search.trim().toLocaleLowerCase())
        .filter(Boolean);
      if (names.length) {
        const value = await ensureDirectory(id);
        checkScope(id);
        for (const user of value.users) {
          if (names.some((name) => user.displayName?.toLocaleLowerCase().includes(name)))
            matches.set(user.openId, user);
        }
        if (!matches.size)
          throw new Error(
            "未找到已识别的联系人。姓名查询仅覆盖当前账号可识别的私聊联系人，也可输入数字用户 ID 查询。",
          );
      }
      return [...matches.values()];
    },
    [checkScope, ensureDirectory, request],
  );
  const personalChats = useCallback(
    async (id: string, search: string) => {
      const value = await ensureDirectory(id);
      checkScope(id);
      const normalized = search.trim().toLocaleLowerCase();
      return value.chats.filter(
        (chat) => chat.chatId === normalized || chat.name.toLocaleLowerCase().includes(normalized),
      );
    },
    [checkScope, ensureDirectory],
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

function personalDirectory(accountId: string, response: LarkUserIdentityResponse): LarkDirectory {
  const users = new Map<string, LarkDirectoryUser>();
  for (const chat of response.chats ?? []) {
    if (chat.type === "private" && chat.counterpartId && chat.nameResolved !== false) {
      users.set(chat.counterpartId, {
        appId: accountId,
        openId: chat.counterpartId,
        displayName: chat.name,
        email: null,
        updatedAt: chat.updatedAt ?? "",
      });
    }
  }
  return {
    users: [...users.values()],
    chats: (response.chats ?? [])
      .filter((chat) => chat.type === "group")
      .map((chat) => ({
        appId: accountId,
        groupId: chat.id,
        chatId: chat.id,
        name: chat.name,
        updatedAt: chat.updatedAt ?? "",
      })),
  };
}

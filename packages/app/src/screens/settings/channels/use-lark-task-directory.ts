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
import { useHostFeature } from "@/runtime/host-features";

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
  const groupDirectorySupported = useHostFeature(serverId, "larkPersonalGroupDirectory");
  const contactSearchSupported = useHostFeature(serverId, "larkPersonalContactSearch");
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
  const scope = useRef({
    accountId,
    request,
    serverId,
    connected: personal.connected,
    groupDirectorySupported,
    contactSearchSupported,
  });
  if (
    scope.current.accountId !== accountId ||
    scope.current.request !== request ||
    scope.current.serverId !== serverId ||
    scope.current.connected !== personal.connected ||
    scope.current.groupDirectorySupported !== groupDirectorySupported ||
    scope.current.contactSearchSupported !== contactSearchSupported
  )
    scope.current = {
      accountId,
      request,
      serverId,
      connected: personal.connected,
      groupDirectorySupported,
      contactSearchSupported,
    };
  const currentScope = scope.current;
  const [loaded, setLoaded] = useState<{ scope: typeof currentScope; value: LarkDirectory } | null>(
    null,
  );
  const [contacts, setContacts] = useState<{
    scope: typeof currentScope;
    users: LarkDirectoryUser[];
  } | null>(null);
  interface CachedDirectory {
    scope: typeof currentScope;
    value: LarkDirectory;
    expiresAt: number;
  }
  const cached = useRef<{ full: CachedDirectory | null; groups: CachedDirectory | null }>({
    full: null,
    groups: null,
  });
  const pending = useRef<{
    scope: typeof currentScope;
    groupsOnly: boolean;
    value: Promise<LarkDirectory>;
  } | null>(null);
  const checkScope = useCallback(
    (id: string) => {
      if (!supported || !personal.connected) throw new Error("请先连接主机后查询。");
      if (!accountId || id !== accountId || scope.current !== currentScope)
        throw new Error("账号或主机已变化，请重新查询。");
    },
    [accountId, currentScope, personal.connected, supported],
  );
  const ensureDirectory = useCallback(
    async (id: string, groupsOnly = false): Promise<LarkDirectory> => {
      checkScope(id);
      const full = cached.current.full;
      if (full?.scope === currentScope && full.expiresAt > Date.now()) return full.value;
      const hit = groupsOnly ? cached.current.groups : null;
      if (hit?.scope === currentScope && hit.expiresAt > Date.now()) return hit.value;
      const active = pending.current;
      if (active?.scope === currentScope) {
        // Full directories also contain groups. Contact lookups must wait for the
        // group read to finish, then load their own full directory without cancelling it.
        const value = await active.value;
        checkScope(id);
        if (!active.groupsOnly || groupsOnly) return value;
        if (pending.current === active) pending.current = null;
        return ensureDirectory(id, groupsOnly);
      }
      const reading = (async () => {
        const response = await load.current({ throwOnError: true, groupsOnly });
        checkScope(id);
        if (!response) throw new Error("群聊读取未完成，请重试。");
        const value = personalDirectory(id, response);
        cached.current[groupsOnly ? "groups" : "full"] = {
          scope: currentScope,
          value,
          expiresAt: Date.now() + 300_000,
        };
        setLoaded({ scope: currentScope, value });
        return value;
      })();
      pending.current = { scope: currentScope, groupsOnly, value: reading };
      try {
        return await reading;
      } finally {
        if (pending.current?.value === reading) pending.current = null;
      }
    },
    [checkScope, currentScope],
  );
  const currentDirectory = accountId
    ? mergePersonalDirectory(
        loaded?.scope === currentScope ? loaded.value : null,
        contacts?.scope === currentScope ? contacts.users : undefined,
      )
    : directory;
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
              email: user.email || null,
              updatedAt: "",
            });
        }
      }
      const names = searches
        .filter((search) => !/^\d+$/u.test(search.trim()))
        .map((search) => search.trim().toLocaleLowerCase())
        .filter(Boolean);
      if (names.length) {
        if (contactSearchSupported === true) {
          const response = await request({ op: "user_search", accountId: id, queries: names });
          checkScope(id);
          if (response.error) throw new Error(response.error);
          for (const user of response.users ?? [])
            matches.set(user.id, {
              appId: id,
              openId: user.id,
              displayName: user.name,
              email: user.email || null,
              updatedAt: "",
            });
        } else {
          const value = await ensureDirectory(id);
          checkScope(id);
          for (const user of value.users) {
            if (
              names.some((name) =>
                [user.displayName, user.email].some((candidate) =>
                  candidate?.toLocaleLowerCase().includes(name),
                ),
              )
            )
              matches.set(user.openId, user);
          }
          if (!matches.size)
            throw new Error(
              "未找到已识别的联系人。姓名查询仅覆盖当前账号可识别的私聊联系人，也可输入数字用户 ID 查询。",
            );
        }
      }
      const users = [...matches.values()];
      checkScope(id);
      setContacts((current) => ({
        scope: currentScope,
        users: [
          ...new Map(
            [...(current?.scope === currentScope ? current.users : []), ...users].map((user) => [
              user.openId,
              user,
            ]),
          ).values(),
        ],
      }));
      return users;
    },
    [checkScope, contactSearchSupported, currentScope, ensureDirectory, request],
  );
  const personalChats = useCallback(
    async (id: string, search: string) => {
      const value = await ensureDirectory(id, groupDirectorySupported === true);
      checkScope(id);
      const normalized = search.trim().toLocaleLowerCase();
      return value.chats.filter(
        (chat) => chat.chatId === normalized || chat.name.toLocaleLowerCase().includes(normalized),
      );
    },
    [checkScope, ensureDirectory, groupDirectorySupported],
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

function mergePersonalDirectory(
  base: LarkDirectory | null,
  users?: LarkDirectoryUser[],
): LarkDirectory | null {
  if (!users) return base;
  return {
    chats: base?.chats ?? [],
    users: [
      ...new Map([...(base?.users ?? []), ...users].map((user) => [user.openId, user])).values(),
    ],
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

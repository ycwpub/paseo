import { useCallback, useState } from "react";
import { keepPreviousData, useQueryClient } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type {
  LarkWorkbenchAction,
  LarkWorkbenchResponse,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { mergeWorkbenchMatters, mergeWorkbenchMessages, type WorkbenchMessageQuery } from "./model";

// oxlint-disable-next-line complexity -- Scoped reads expose optional feature and response payload states.
export function useWorkbench(
  serverId: string,
  accountId?: string,
  query: WorkbenchMessageQuery = {},
) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "larkWorkbench");
  const queryClient = useQueryClient();
  const filter = query.filter ?? "messages";
  const completed = query.completed;
  const search = query.search?.trim() || undefined;
  const summarized = query.summarized === true;
  const messageView = filter === "messages" || filter === "bot_private";
  const scopeKey = JSON.stringify([accountId, filter, completed, search, summarized]);
  const [pagination, setPagination] = useState({ scopeKey, pages: 1 });
  const pages = pagination.scopeKey === scopeKey ? pagination.pages : 1;
  const request = useCallback(
    async (action: LarkWorkbenchAction) => {
      if (!client || !connected) throw new Error("主机未连接");
      if (!supported) throw new Error("当前主机不支持飞书工作台，请升级主机");
      const result = await client.manageLarkWorkbench(action);
      if (result.error) throw new Error(result.error);
      if (
        action.op !== "list" &&
        action.op !== "messages" &&
        action.op !== "profile" &&
        action.op !== "image"
      ) {
        await queryClient.invalidateQueries({ queryKey: ["lark-workbench", serverId] });
      }
      return result;
    },
    [client, connected, supported, queryClient, serverId],
  );
  const list = useFetchQuery({
    queryKey: ["lark-workbench", serverId, "list", accountId ?? ""],
    dataShape: "value",
    staleTimeMs: 5000,
    refetchInterval: 10000,
    enabled: connected && supported && !!client,
    queryFn: ({ signal }) =>
      client!.manageLarkWorkbench({ op: "list", accountId }, { signal }).then(check),
  });
  const messages = useFetchQuery({
    queryKey: [
      "lark-workbench",
      serverId,
      "messages",
      accountId ?? "",
      filter,
      completed ?? "any",
      search ?? "",
      pages,
    ],
    dataShape: "value",
    placeholderData: keepPreviousData,
    staleTimeMs: 5000,
    refetchInterval: 10000,
    enabled: connected && supported && !!client && !!accountId && messageView,
    queryFn: async ({ signal }) => {
      let result: LarkWorkbenchResponse = { requestId: "", error: null, messages: [] };
      for (let page = 0; page < pages; page++) {
        const next = check(
          await client!.manageLarkWorkbench(
            {
              op: "messages",
              accountId: accountId!,
              filter,
              completed,
              search,
              cursor: result.cursor ?? undefined,
              limit: 100,
            },
            { signal },
          ),
        );
        result = {
          ...next,
          messages: mergeWorkbenchMessages(result.messages ?? [], next.messages ?? []),
        };
        if (!next.hasMore || !next.cursor) break;
      }
      return result;
    },
  });
  const matters = useFetchQuery({
    queryKey: [
      "lark-workbench",
      serverId,
      "matters",
      accountId ?? "",
      filter,
      completed ?? "any",
      search ?? "",
      summarized,
      pages,
    ],
    dataShape: "value",
    placeholderData: keepPreviousData,
    staleTimeMs: 5000,
    refetchInterval: 10000,
    enabled: connected && supported && !!client && !!accountId && !messageView,
    queryFn: async ({ signal }) => {
      let result: LarkWorkbenchResponse = { requestId: "", error: null, matters: [] };
      for (let page = 0; page < pages; page++) {
        const next = check(
          await client!.manageLarkWorkbench(
            {
              op: "matters",
              accountId: accountId!,
              filter,
              completed,
              search,
              ...(summarized ? { summarized: true } : {}),
              cursor: result.cursor ?? undefined,
              limit: 100,
            },
            { signal },
          ),
        );
        result = {
          ...next,
          matters: mergeWorkbenchMatters(result.matters ?? [], next.matters ?? []),
        };
        if (!next.hasMore || !next.cursor) break;
      }
      return result;
    },
  });
  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["lark-workbench", serverId] });
  }, [queryClient, serverId]);
  const loadMore = useCallback(
    () =>
      setPagination((value) => ({
        scopeKey,
        pages: (value.scopeKey === scopeKey ? value.pages : 1) + 1,
      })),
    [scopeKey],
  );
  return {
    supported,
    connected,
    request,
    refresh,
    loadMore,
    configs: list.data?.configs ?? [],
    conversations: list.data?.conversations ?? [],
    profiles: [
      ...new Map(
        [
          ...(list.data?.profiles ?? []),
          ...(messages.data?.profiles ?? []),
          ...(matters.data?.profiles ?? []),
        ].map((profile) => [JSON.stringify([profile.accountId, profile.userId]), profile]),
      ).values(),
    ],
    sync: list.data?.sync,
    counts: matters.data?.counts ?? messages.data?.counts ?? list.data?.counts,
    tasks: list.data?.tasks ?? [],
    messages: messageView ? (messages.data?.messages ?? []) : [],
    matters: messageView ? undefined : (matters.data?.matters ?? []),
    hasMore: messageView ? messages.data?.hasMore : matters.data?.hasMore,
    loading: list.isLoading || (messageView ? messages.isLoading : matters.isLoading),
    fetching: list.isFetching || (messageView ? messages.isFetching : matters.isFetching),
    error: list.error ?? (messageView ? messages.error : matters.error),
  };
}
function check(result: LarkWorkbenchResponse) {
  if (result.error) throw new Error(result.error);
  return result;
}

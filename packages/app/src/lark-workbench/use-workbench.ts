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
  const meetingView = filter === "meeting";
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
        action.op !== "image" &&
        action.op !== "handoff"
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
    enabled: connected && supported && !!client && !!accountId && !messageView && !meetingView,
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
  const meetings = useFetchQuery({
    queryKey: [
      "lark-workbench",
      serverId,
      "meetings",
      accountId ?? "",
      completed ?? "any",
      search ?? "",
      pages,
    ],
    dataShape: "value",
    staleTimeMs: 5000,
    refetchInterval: 10000,
    enabled: connected && supported && !!client && !!accountId && meetingView,
    queryFn: async ({ signal }) => {
      let result: LarkWorkbenchResponse = { requestId: "", error: null, meetings: [] };
      for (let page = 0; page < pages; page++) {
        const next = check(
          await client!.manageLarkWorkbench(
            {
              op: "meetings",
              accountId: accountId!,
              completed,
              search,
              cursor: result.cursor ?? undefined,
              limit: 100,
            },
            { signal },
          ),
        );
        const merged = new Map(
          [...(result.meetings ?? []), ...(next.meetings ?? [])].map((meeting) => [
            meeting.id,
            meeting,
          ]),
        );
        result = { ...next, meetings: [...merged.values()] };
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
  let viewCounts = list.data?.counts;
  let viewHasMore: boolean | undefined;
  let viewLoading = list.isLoading;
  let viewFetching = list.isFetching;
  let viewError = list.error;
  if (messageView) {
    viewCounts = matters.data?.counts ?? messages.data?.counts ?? list.data?.counts;
    viewHasMore = messages.data?.hasMore;
    viewLoading = list.isLoading || messages.isLoading;
    viewFetching = list.isFetching || messages.isFetching;
    viewError = list.error ?? messages.error;
  } else if (meetingView) {
    viewCounts = meetings.data?.counts;
    viewHasMore = meetings.data?.hasMore;
    viewLoading = list.isLoading || meetings.isLoading;
    viewFetching = list.isFetching || meetings.isFetching;
    viewError = list.error ?? meetings.error;
  } else {
    viewCounts = matters.data?.counts ?? messages.data?.counts ?? list.data?.counts;
    viewHasMore = matters.data?.hasMore;
    viewLoading = list.isLoading || matters.isLoading;
    viewFetching = list.isFetching || matters.isFetching;
    viewError = list.error ?? matters.error;
  }
  return {
    supported,
    connected,
    request,
    refresh,
    loadMore,
    configs: list.data?.configs ?? [],
    contacts: list.data?.contacts ?? [],
    conversations: list.data?.conversations ?? [],
    profiles: [
      ...new Map(
        [
          ...(list.data?.profiles ?? []),
          ...(messages.data?.profiles ?? []),
          ...(matters.data?.profiles ?? []),
          ...(meetings.data?.profiles ?? []),
        ].map((profile) => [JSON.stringify([profile.accountId, profile.userId]), profile]),
      ).values(),
    ],
    sync: list.data?.sync,
    counts: viewCounts,
    tasks: list.data?.tasks ?? [],
    assistantStatus: list.data?.assistantStatus,
    assistantDigest: list.data?.assistantDigest ?? list.data?.assistantStatus?.digest,
    messages: messageView ? (messages.data?.messages ?? []) : [],
    followedMessages: messageView ? (messages.data?.followedMessages ?? []) : [],
    matters: messageView || meetingView ? undefined : (matters.data?.matters ?? []),
    followedMatters: messageView || meetingView ? [] : (matters.data?.followedMatters ?? []),
    meetings: meetingView ? (meetings.data?.meetings ?? []) : undefined,
    hasMore: viewHasMore,
    loading: viewLoading,
    fetching: viewFetching,
    error: viewError,
  };
}
function check(result: LarkWorkbenchResponse) {
  if (result.error) throw new Error(result.error);
  return result;
}

import { useCallback, useEffect, useState } from "react";
import type {
  LarkUserChat,
  LarkUserChatProgress,
  LarkUserIdentityAction,
  LarkUserIdentityResponse,
} from "@getpaseo/protocol/channel/lark/user-identity";

type ChatAction = Extract<LarkUserIdentityAction, { op: "chats" }>;
interface QueryLifecycle {
  revision: number;
  reading: boolean;
  mounted: boolean;
  activeQuery: ChatAction | null;
  wait: { timer: ReturnType<typeof setTimeout>; finish: () => void } | null;
  cancelled: Set<string>;
}
interface DirectoryOptions {
  accountId: string;
  connected: boolean;
  start: string;
  end: string;
  request: (action: LarkUserIdentityAction) => Promise<LarkUserIdentityResponse>;
  onLoaded: (chats: LarkUserChat[]) => void;
}
function stopWaiting(lifecycle: QueryLifecycle) {
  if (!lifecycle.wait) return;
  clearTimeout(lifecycle.wait.timer);
  lifecycle.wait.finish();
  lifecycle.wait = null;
}
function timeValue(value: string, label: string): string | undefined {
  if (!value.trim()) return undefined;
  const text = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(text))
    throw new Error(`${label}格式无效，请使用 YYYY-MM-DD HH:mm。`);
  const date = new Date(text.replace(" ", "T"));
  const pad = (n: number) => String(n).padStart(2, "0");
  if (
    !Number.isFinite(date.getTime()) ||
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}` !==
      text.replace(" ", "T")
  )
    throw new Error(`${label}不是有效的本地日期时间。`);
  return date.toISOString();
}
function validateQuery(response: LarkUserIdentityResponse, action: ChatAction) {
  if (response.error) throw new Error(response.error);
  const query = response.chatQuery;
  const sameRange =
    query && query.startTime === action.startTime && query.endTime === action.endTime;
  if (query && !!query.groupsOnly !== !!action.groupsOnly)
    throw new Error("当前 daemon 未确认仅群聊查询，请更新 daemon 后重试。");
  const canPoll = query && query.queryId && query.progress;
  if (!sameRange || (!query.complete && !canPoll))
    throw new Error("当前 daemon 未确认完整的时间范围查询，请更新 daemon 后重试。");
  return query;
}

export function useLarkChatDirectory({
  accountId,
  connected,
  start,
  end,
  request,
  onLoaded,
}: DirectoryOptions) {
  const [result, setResult] = useState<LarkUserIdentityResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<LarkUserChatProgress | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lifecycle] = useState<QueryLifecycle>(() => ({
    revision: 0,
    reading: false,
    mounted: true,
    activeQuery: null,
    wait: null,
    cancelled: new Set(),
  }));
  const cancelQuery = useCallback(
    (action: ChatAction, reportError = true) => {
      if (!action.queryId || lifecycle.cancelled.has(action.queryId)) return;
      lifecycle.cancelled.add(action.queryId);
      if (lifecycle.cancelled.size > 256)
        lifecycle.cancelled.delete(lifecycle.cancelled.values().next().value!);
      const current = lifecycle.revision;
      void request({ ...action, cancel: true }).catch((reason) => {
        if (reportError && lifecycle.mounted && lifecycle.revision === current) {
          setError(`取消后台读取失败：${reason instanceof Error ? reason.message : "请重试"}`);
          setNotice(null);
        }
      });
    },
    [request, lifecycle],
  );
  useEffect(() => {
    lifecycle.mounted = true;
    setResult(null);
    setProgress(null);
    setNotice(null);
    setError(null);
    if (lifecycle.reading) {
      lifecycle.reading = false;
      setLoading(false);
      setError("主机连接已变化，读取已停止，请重新连接后重试。");
    }
    return () => {
      lifecycle.mounted = false;
      lifecycle.revision++;
      stopWaiting(lifecycle);
      if (lifecycle.activeQuery) cancelQuery(lifecycle.activeQuery, false);
      lifecycle.activeQuery = null;
    };
  }, [lifecycle, cancelQuery, accountId, connected]);
  function invalidate() {
    lifecycle.revision++;
    lifecycle.reading = false;
    stopWaiting(lifecycle);
    const action = lifecycle.activeQuery;
    lifecycle.activeQuery = null;
    if (action) cancelQuery(action);
    setLoading(false);
    setResult(null);
    setError(null);
    setProgress(null);
    setNotice(null);
  }
  function cancel() {
    invalidate();
    setNotice("已取消本次读取。");
  }
  function pollDelay() {
    return new Promise<void>((finish) => {
      lifecycle.wait = {
        timer: setTimeout(() => {
          lifecycle.wait = null;
          finish();
        }, 1000),
        finish,
      };
    });
  }
  async function read(current: number, bounds: ChatAction) {
    let action = bounds;
    let response = await request(action);
    for (;;) {
      if (lifecycle.revision !== current) {
        if (response.chatQuery?.queryId && !response.chatQuery.complete)
          cancelQuery({ ...bounds, queryId: response.chatQuery.queryId }, false);
        return;
      }
      const query = validateQuery(response, bounds);
      if (query.complete) return response;
      setProgress(query.progress!);
      action = { ...bounds, queryId: query.queryId };
      lifecycle.activeQuery = action;
      await pollDelay();
      if (lifecycle.revision !== current) return;
      response = await request(action);
    }
  }
  async function load({ throwOnError = false, groupsOnly = false } = {}) {
    invalidate();
    const current = ++lifecycle.revision;
    lifecycle.reading = true;
    setLoading(true);
    try {
      if (!connected || !accountId) throw new Error("请选择已连接的用户账号");
      const startTime = timeValue(start, "开始时间"),
        endTime = timeValue(end, "结束时间");
      if (startTime && endTime && Date.parse(startTime) > Date.parse(endTime))
        throw new Error("开始时间必须早于或等于结束时间。");
      const response = await read(current, {
        op: "chats",
        accountId,
        startTime,
        endTime,
        background: true,
        ...(groupsOnly ? { groupsOnly: true } : {}),
      });
      if (!response || lifecycle.revision !== current) {
        if (throwOnError) throw new Error("账号或主机连接已变化，查询已停止，请重试。");
        return;
      }
      lifecycle.activeQuery = null;
      setResult(response);
      onLoaded(response.chats ?? []);
      return response;
    } catch (reason) {
      if (lifecycle.revision === current)
        setError(reason instanceof Error ? reason.message : "会话读取失败");
      if (throwOnError) throw reason;
    } finally {
      if (lifecycle.revision === current) {
        lifecycle.reading = false;
        setLoading(false);
        const action = lifecycle.activeQuery;
        lifecycle.activeQuery = null;
        if (action) cancelQuery(action, false);
      }
    }
  }
  const loadedChats = result?.chats ?? [];
  const missingTimeCount = result?.chatQuery?.missingTimeCount ?? 0;
  const hasUnresolvedNames = loadedChats.some(
    (chat) => chat.type === "private" && chat.nameResolved === false,
  );
  return {
    result,
    loadedChats,
    missingTimeCount,
    hasUnresolvedNames,
    loading,
    error,
    progress,
    notice,
    invalidate,
    cancel,
    load,
  };
}

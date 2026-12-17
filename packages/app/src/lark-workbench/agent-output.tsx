import { useEffect } from "react";
import { Text, View } from "react-native";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useWorkbenchStyles } from "./styles";

export function WorkbenchAgentOutput({ serverId, agentId }: { serverId: string; agentId: string }) {
  const styles = useWorkbenchStyles();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const timeline = useFetchQuery({
    queryKey: ["lark-workbench-agent", serverId, agentId],
    dataShape: "value",
    staleTimeMs: 1000,
    refetchInterval: 3000,
    enabled: !!client && connected,
    queryFn: () => client!.fetchAgentTimeline(agentId, { direction: "tail", limit: 100 }),
  });
  const { refetch } = timeline;
  useEffect(() => {
    if (!client || !connected) return;
    let stopped = false;
    let dirty = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = () => {
      inFlight = false;
      if (dirty && !stopped) schedule();
    };
    const schedule = () => {
      dirty = true;
      if (stopped || timer || inFlight) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (stopped) return;
        dirty = false;
        inFlight = true;
        void refetch({ cancelRefetch: false }).then(settled, settled);
      }, 250);
    };
    const subscription = client.subscribeAgentTimeline(agentId, schedule);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      subscription();
    };
  }, [client, connected, agentId, refetch]);
  const status = timeline.data?.agent?.status;
  const labels: Record<string, string> = {
    running: "正在处理",
    error: "执行失败",
    idle: "已结束本轮处理",
    closed: "会话已关闭",
    initializing: "正在初始化",
    awaiting_permission: "等待授权",
  };
  const label = labels[status ?? ""] ?? "正在加载 AI 会话";
  return (
    <View style={styles.content}>
      <Text style={styles.muted}>{connected ? label : "主机未连接"}</Text>
      {timeline.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {String(timeline.error)}
        </Text>
      ) : null}
      {timeline.data?.agent?.lastError ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {timeline.data.agent.lastError}
        </Text>
      ) : null}
      {timeline.data?.entries.map(({ item, seqStart }) => {
        if (item.type === "assistant_message")
          return (
            <Text key={seqStart} selectable style={styles.text}>
              {item.text}
            </Text>
          );
        if (item.type === "error" || (item.type === "notification" && item.level === "error"))
          return (
            <Text key={seqStart} accessibilityRole="alert" style={styles.error}>
              {item.message}
            </Text>
          );
        return null;
      })}
      {timeline.data?.hasOlder ? (
        <Text style={styles.muted}>显示最近的输出；打开 AI 会话查看完整记录。</Text>
      ) : null}
    </View>
  );
}

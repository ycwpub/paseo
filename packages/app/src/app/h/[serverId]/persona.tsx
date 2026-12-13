/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Route handlers retain the selected host for non-memoized page controls. */
import { useEffect, useState } from "react";
import { useRouter } from "expo-router";
import { View } from "react-native";
import { useHostRouteServerId } from "@/navigation/host-route-context";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { PersonaWorkspace } from "@/personal-assistant/workspace";
import { useAggregatedAgents } from "@/hooks/use-aggregated-agents";
import { Button, Feedback, Text, styles } from "@/personal-assistant/ui";
import { errorMessage, type Capabilities } from "@/personal-assistant/rpc";
export default function PersonaRoute() {
  const serverId = useHostRouteServerId();
  return serverId ? (
    <ConnectedPersona key={serverId} serverId={serverId} />
  ) : (
    <Text>未选择主机</Text>
  );
}
function ConnectedPersona({ serverId }: { serverId: string }) {
  const router = useRouter();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const { agents } = useAggregatedAgents();
  const [capabilities, setCapabilities] = useState<Capabilities>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const supported = connected && client?.supportsPersonaParity() === true;
  useEffect(() => {
    let active = true;
    setCapabilities(undefined);
    setError("");
    if (supported && client)
      client
        .personaQuery("personal-tasks", "capabilities", {}, { timeout: 15000 })
        .then((result) => {
          if (!result || typeof result !== "object" || Array.isArray(result))
            throw new Error("主机能力响应无效");
          const caps: Capabilities = result;
          if (active) setCapabilities(caps);
          return undefined;
        })
        .catch((cause) => {
          if (active) setError(errorMessage(cause));
        });
    return () => {
      active = false;
    };
  }, [client, supported, retry]);
  const home = () => router.push({ pathname: "/h/[serverId]", params: { serverId } });
  let connectionLabel = "正在读取 Persona 能力";
  if (!connected) connectionLabel = "主机未连接";
  else if (!supported) connectionLabel = "此主机不支持 Persona，请使用已启用 personaParity 的版本";
  if (!connected || !supported || !capabilities)
    return (
      <View style={styles.content}>
        <Text style={styles.text}>{connectionLabel}</Text>
        <Feedback error={error} />
        <Button onPress={() => setRetry((n) => n + 1)}>重试连接</Button>
        <Button onPress={home}>返回工作区</Button>
      </View>
    );
  return (
    <PersonaWorkspace
      client={client!}
      capabilities={capabilities}
      serverId={serverId}
      conversations={agents
        .filter((agent) => agent.serverId === serverId)
        .map((agent) => ({
          id: agent.id,
          title: agent.title ?? agent.id,
          pendingPermissionCount: agent.pendingPermissionCount ?? 0,
          assistantId: agent.labels?.assistantId,
        }))}
      goHome={home}
      openConversation={() =>
        router.push({ pathname: "/new", params: { serverId, name: "主助手" } })
      }
      openAgent={(agentId) =>
        router.push({
          pathname: "/h/[serverId]/agent/[agentId]",
          params: { serverId, agentId },
        })
      }
    />
  );
}

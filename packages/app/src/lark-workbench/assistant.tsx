/* oxlint-disable react-perf/jsx-no-new-object-as-prop, react-perf/jsx-no-new-function-as-prop -- Assistant panel binds the current account request and navigation handlers. */
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import type {
  LarkWorkbenchAction,
  LarkWorkbenchAssistantDigest,
  LarkWorkbenchAssistantStatus,
  LarkWorkbenchConfig,
  LarkWorkbenchResponse,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { formatSystemDateTime } from "@/utils/system-clock";
import { useWorkbenchStyles } from "./styles";

type WorkbenchRequest = (action: LarkWorkbenchAction) => Promise<LarkWorkbenchResponse>;

interface AssistantExchange {
  id: number;
  role: "user" | "assistant";
  text: string;
}

export interface WorkbenchAssistantProps {
  accountId: string;
  config: LarkWorkbenchConfig;
  status?: LarkWorkbenchAssistantStatus;
  digest?: LarkWorkbenchAssistantDigest;
  request: WorkbenchRequest;
  onOpenAgent: (agentId: string) => void;
  onOpenMatter: (matterId: string) => void;
  onRefresh?: () => void;
}

function digestTimeLabel(value: string): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return value;
  return formatSystemDateTime(time, {
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function WorkbenchAssistant(props: WorkbenchAssistantProps) {
  const styles = useWorkbenchStyles();
  const enabled = props.status?.enabled ?? props.config.assistantEnabled === true;
  const [localDigest, setLocalDigest] = useState<LarkWorkbenchAssistantDigest | undefined>();
  const [localAgentId, setLocalAgentId] = useState<string | undefined>();
  const [prompt, setPrompt] = useState("");
  const [organizing, setOrganizing] = useState(false);
  const [chatting, setChatting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conversation, setConversation] = useState<AssistantExchange[]>([]);
  const digest = localDigest ?? props.digest ?? props.status?.digest;
  const agentId = localAgentId ?? props.status?.agentId;

  async function organize() {
    setOrganizing(true);
    setError(null);
    try {
      const result = await props.request({
        op: "assistant",
        accountId: props.accountId,
        action: "organize",
      });
      if (result.error) throw new Error(result.error);
      if (result.assistantDigest) setLocalDigest(result.assistantDigest);
      if (result.agentId) setLocalAgentId(result.agentId);
      props.onRefresh?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setOrganizing(false);
    }
  }

  async function send() {
    const text = prompt.trim();
    if (!text || chatting) return;
    setChatting(true);
    setError(null);
    setConversation((items) => [...items, { id: items.length + 1, role: "user", text }]);
    setPrompt("");
    try {
      const result = await props.request({
        op: "assistant",
        accountId: props.accountId,
        action: "chat",
        prompt: text,
      });
      if (result.error) throw new Error(result.error);
      if (result.agentId) setLocalAgentId(result.agentId);
      setConversation((items) => [
        ...items,
        {
          id: items.length + 1,
          role: "assistant",
          text: result.summary?.trim() || "AI 助理未返回内容。",
        },
      ]);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(message);
      setConversation((items) => [
        ...items,
        { id: items.length + 1, role: "assistant", text: `请求失败：${message}` },
      ]);
    } finally {
      setChatting(false);
    }
  }

  return (
    <ScrollView
      testID="workbench-assistant"
      style={styles.root}
      contentContainerStyle={styles.content}
    >
      <View style={styles.sectionHeader}>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text style={styles.title}>AI 助理</Text>
          <Text style={styles.muted}>
            你的个人专有只读助理：能看到开启后缓存的消息与事项，整理后仅作参考，不会自动修改事项或发送消息。
          </Text>
        </View>
        <Button
          size="sm"
          disabled={!enabled || organizing || chatting}
          onPress={() => void organize()}
        >
          {organizing ? "整理中…" : "整理消息为事项"}
        </Button>
      </View>
      {!enabled ? (
        <View style={styles.card}>
          <Text style={styles.muted}>
            尚未开启 AI 助理。请在工作台设置中打开「AI 助理」，并配置「其他 AI 任务」的 Project。
          </Text>
        </View>
      ) : (
        <>
          {error ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          ) : null}
          <View style={styles.card} testID="workbench-assistant-digest">
            <Text style={styles.title}>整理结果</Text>
            {digest ? (
              <>
                <Text style={styles.muted}>
                  生成于 {digestTimeLabel(digest.generatedAt)} · 参考 {digest.sourceMessageCount}{" "}
                  条消息
                  {digest.truncated ? " · 内容较多已截断" : ""}
                </Text>
                <Text selectable style={styles.text}>
                  {digest.summary}
                </Text>
                {digest.items.length ? (
                  digest.items.map((item) => (
                    <View key={item.id} style={styles.messageBody}>
                      <Text style={styles.title}>{item.title}</Text>
                      {item.detail ? (
                        <Text selectable style={styles.text}>
                          {item.detail}
                        </Text>
                      ) : null}
                      {item.suggestedAction ? (
                        <Text style={styles.muted}>建议：{item.suggestedAction}</Text>
                      ) : null}
                      <Text style={styles.muted}>
                        {[
                          item.chatName,
                          item.sourceMessageIds.length
                            ? `${item.sourceMessageIds.length} 条来源消息`
                            : "",
                          item.sourceMatterIds.length
                            ? `${item.sourceMatterIds.length} 个来源事项`
                            : "",
                        ]
                          .filter(Boolean)
                          .join(" · ") || "暂无来源引用"}
                      </Text>
                      {item.sourceMatterIds.length ? (
                        <View style={styles.row}>
                          {item.sourceMatterIds.map((matterId) => (
                            <Button
                              key={matterId}
                              size="sm"
                              variant="ghost"
                              onPress={() => props.onOpenMatter(matterId)}
                            >
                              查看来源事项
                            </Button>
                          ))}
                        </View>
                      ) : null}
                    </View>
                  ))
                ) : (
                  <Text style={styles.muted}>本次整理没有发现明确事项。</Text>
                )}
              </>
            ) : (
              <Text style={styles.muted}>
                还没有整理结果。点击“整理消息为事项”，助理会基于最近消息和现有事项生成跨会话摘要。
              </Text>
            )}
          </View>
          <View style={styles.card}>
            <Text style={styles.title}>问 AI 助理</Text>
            <Text style={styles.muted}>
              助理可结合历史消息、事项与助理记忆回答；发送给执行 AI 的任务会先经过助理补充上下文。
            </Text>
            <FormTextInput
              accessibilityLabel="向 AI 助理提问"
              placeholder="例如：今天有哪些需要我回复的事？"
              value={prompt}
              onChangeText={setPrompt}
              multiline
            />
            <View style={styles.row}>
              <Button
                size="sm"
                disabled={!prompt.trim() || chatting || organizing}
                onPress={() => void send()}
              >
                {chatting ? "思考中…" : "发送"}
              </Button>
              {agentId ? (
                <Button size="sm" variant="ghost" onPress={() => props.onOpenAgent(agentId)}>
                  打开 AI 会话
                </Button>
              ) : null}
            </View>
            {conversation.map((exchange) => (
              <View key={exchange.id} style={styles.messageBody}>
                <Text style={styles.muted}>{exchange.role === "user" ? "我" : "AI 助理"}</Text>
                <Text selectable style={styles.text}>
                  {exchange.text}
                </Text>
              </View>
            ))}
          </View>
        </>
      )}
    </ScrollView>
  );
}

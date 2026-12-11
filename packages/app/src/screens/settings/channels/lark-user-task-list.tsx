/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Task controls bind the selected durable task and current draft. */
import { useEffect, useState } from "react";
import { personalLayout } from "./lark-user-identity-layout";
import { Text, View } from "react-native";
import type {
  LarkUserMode,
  LarkUserTask,
  LarkUserIdentityAction,
  LarkUserIdentityResponse,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";

const status: Record<LarkUserTask["status"], string> = {
  pending: "等待处理",
  running: "Agent 处理中",
  review: "待审核",
  sending: "正在发送",
  sent: "已发送",
  failed: "失败",
  discarded: "已丢弃",
  unknown: "发送结果待核对",
  skipped: "规则未通过",
};
export function LarkUserTaskList({
  mode,
  request,
  act,
  onClose,
}: {
  mode: LarkUserMode;
  request: (a: LarkUserIdentityAction) => Promise<LarkUserIdentityResponse>;
  act: (a: LarkUserIdentityAction) => Promise<LarkUserIdentityResponse>;
  onClose: () => void;
}) {
  const [tasks, setTasks] = useState<LarkUserTask[]>([]),
    [selected, setSelected] = useState<string | null>(null),
    [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true,
      loading = false;
    const load = () => {
      if (loading) return;
      loading = true;
      void request({ op: "tasks", modeId: mode.id, limit: 100 })
        .then((r) => {
          if (active) setTasks(r.tasks ?? []);
          return undefined;
        })
        .catch((e) => {
          if (active) setError(e.message);
        })
        .finally(() => {
          loading = false;
        });
    };
    load();
    const timer = setInterval(load, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [mode.id, request]);
  async function perform(action: LarkUserIdentityAction) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await act(action);
      const r = await request({ op: "tasks", modeId: mode.id, limit: 100 });
      setTasks(r.tasks ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "任务操作失败");
    } finally {
      setBusy(false);
    }
  }
  const task = tasks.find((t) => t.id === selected);
  return (
    <View style={personalLayout.section}>
      <Text style={settingsStyles.rowTitle}>
        {mode.name} · 用户身份任务（{tasks.length}）
      </Text>
      <Button variant="outline" onPress={onClose}>
        返回用户替身配置
      </Button>
      {!tasks.length ? <Text style={settingsStyles.rowHint}>暂无个人替身消息任务。</Text> : null}
      {tasks.map((t) => (
        <Button
          key={t.id}
          variant="outline"
          onPress={() => {
            setSelected(t.id);
            setBody(t.draft);
          }}
        >{`${status[t.status]} · ${t.message.senderName} · ${t.message.content.slice(0, 80)}`}</Button>
      ))}
      {task ? (
        <View style={personalLayout.details}>
          <Text selectable style={settingsStyles.rowTitle}>
            {task.message.chatName || task.message.chatId} · {task.message.senderName}
          </Text>
          <Text selectable>{task.message.content}</Text>
          <Text style={settingsStyles.rowHint}>
            {status[task.status]} · {task.source === "backfill" ? "补拉" : "实时"}
            {task.agentId ? ` · Agent ${task.agentId}` : ""}
          </Text>
          {task.error ? <Text style={settingsStyles.rowError}>{task.error}</Text> : null}
          <Field label="回答草稿">
            <FormTextInput
              value={body}
              onChangeText={setBody}
              multiline
              editable={task.status === "review" && !busy}
              accessibilityLabel="回答草稿"
            />
          </Field>
          {task.status === "review" ? (
            <View style={personalLayout.compactActions}>
              <Button
                disabled={busy || !body.trim()}
                onPress={() =>
                  void perform({ op: "review", taskId: task.id, decision: "send", body })
                }
              >
                审核并发送
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onPress={() => void perform({ op: "review", taskId: task.id, decision: "discard" })}
              >
                丢弃草稿
              </Button>
            </View>
          ) : null}
          {task.status === "failed" && !task.delivery ? (
            <Button
              variant="outline"
              disabled={busy}
              onPress={() => void perform({ op: "retry", taskId: task.id })}
            >
              重试生成
            </Button>
          ) : null}
          {task.delivery?.messageId ? (
            <Text selectable>发送消息 ID：{task.delivery.messageId}</Text>
          ) : null}
          <Text selectable style={settingsStyles.rowHint}>
            {JSON.stringify(task.message.raw, null, 2)}
          </Text>
        </View>
      ) : null}
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
    </View>
  );
}

/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Draft actions bind the current editable body. */
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
const layout = { gap: 8 };
const actions = { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 };

export function larkTaskStatusLabel(status: string) {
  return (
    (
      {
        pending: "待执行",
        paused: "已暂停",
        running: "执行中",
        review: "待审核",
        sending: "正在发送",
        sent: "已发送",
        completed: "已完成",
        discarded: "已丢弃",
        unknown: "发送结果待核对",
        skipped: "已跳过",
        failed: "失败",
      } as Record<string, string>
    )[status] ?? status
  );
}
export function LarkTaskReplyControls({
  task,
  disabled,
  act,
}: {
  task: {
    status: string;
    draft?: string;
    delivery?: { requestId: string; messageId: string | null } | null;
  };
  disabled: boolean;
  act: (decision: "save" | "send" | "discard", body: string) => Promise<unknown>;
}) {
  const [body, setBody] = useState(task.draft ?? "");
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!dirtyRef.current) setBody(task.draft ?? "");
  }, [task.draft]);
  async function perform(decision: "save" | "send" | "discard") {
    if (disabled || busy) return;
    setBusy(true);
    setError(null);
    try {
      await act(decision, body);
      dirtyRef.current = false;
      setDirty(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "草稿操作失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={layout}>
      {(task.draft !== undefined && task.draft !== "") || task.status === "review" ? (
        <Field label="回答草稿">
          <FormTextInput
            value={body}
            onChangeText={(value) => {
              setBody(value);
              dirtyRef.current = true;
              setDirty(true);
            }}
            multiline
            editable={task.status === "review" && !disabled && !busy}
            accessibilityLabel="回答草稿"
          />
        </Field>
      ) : null}
      {task.status === "review" && !task.delivery ? (
        <View style={actions}>
          <Button
            variant="outline"
            disabled={disabled || busy || !dirty}
            onPress={() => void perform("save")}
          >
            保存草稿
          </Button>
          <Button disabled={disabled || busy || !body.trim()} onPress={() => void perform("send")}>
            审核并发送
          </Button>
          <Button
            variant="outline"
            disabled={disabled || busy}
            onPress={() => void perform("discard")}
          >
            丢弃草稿
          </Button>
        </View>
      ) : null}
      {task.status === "unknown" ? (
        <Text style={settingsStyles.rowError}>请先在飞书核对发送结果；该任务不会自动重发。</Text>
      ) : null}
      {task.delivery ? (
        <Text selectable style={settingsStyles.rowHint}>
          发送请求：{task.delivery.requestId}
          {task.delivery.messageId ? ` · 消息 ID：${task.delivery.messageId}` : " · 尚无确认回执"}
        </Text>
      ) : null}
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
    </View>
  );
}

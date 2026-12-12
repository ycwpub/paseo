/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Task actions bind durable IDs and user-selected scan ranges. */
import { useEffect, useRef, useState } from "react";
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
import { confirmDialog } from "@/utils/confirm-dialog";
import { formatSystemDateTime } from "@/utils/system-clock";
import { personalLayout } from "./lark-user-identity-layout";
import { LarkTaskMessageContent } from "./lark-task-message-content";
import { LarkTaskSelection } from "./lark-task-selection";
import { LarkTaskWorkspaceAction } from "./lark-task-workspace-action";
import { LarkTaskReplyControls, larkTaskStatusLabel } from "./lark-task-reply-controls";

type BatchOperation = "pause" | "resume" | "retry" | "delete";
function eligible(task: LarkUserTask, operation: BatchOperation) {
  if (operation === "pause") return task.status === "pending";
  if (operation === "resume") return task.status === "paused";
  if (operation === "retry") return task.status === "failed" && !task.delivery;
  return task.status !== "sending";
}

export function LarkUserTaskList({
  mode,
  serverId,
  request,
  act,
  onClose,
}: {
  mode: LarkUserMode;
  serverId?: string;
  request: (action: LarkUserIdentityAction) => Promise<LarkUserIdentityResponse>;
  act: (action: LarkUserIdentityAction) => Promise<LarkUserIdentityResponse>;
  onClose: () => void;
}) {
  const [tasks, setTasks] = useState<LarkUserTask[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const [lookback, setLookback] = useState("60"),
    [exclude, setExclude] = useState("10");
  const lock = useRef(false);
  useEffect(() => {
    let active = true,
      loading = false;
    const load = async () => {
      if (loading || lock.current) return;
      loading = true;
      try {
        const result = await request({ op: "tasks", modeId: mode.id, limit: 500 });
        if (active) {
          setTasks(result.tasks ?? []);
          setError(null);
        }
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : "读取任务失败");
      } finally {
        loading = false;
      }
    };
    void load();
    const timer = setInterval(() => void load(), 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [mode.id, request]);
  useEffect(() => {
    const available = new Set(tasks.map((task) => task.id));
    setSelected((current) => new Set([...current].filter((id) => available.has(id))));
  }, [tasks]);
  async function perform(action: LarkUserIdentityAction) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      await act(action);
      const result = await request({ op: "tasks", modeId: mode.id, limit: 500 });
      setTasks(result.tasks ?? []);
    } catch (e) {
      const message = e instanceof Error ? e.message : "任务操作失败";
      setError(message);
      throw e;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const chosen = tasks.filter((t) => selected.has(t.id));
  async function batch(operation: "pause" | "resume" | "retry" | "delete") {
    const ids = chosen.filter((task) => eligible(task, operation)).map((t) => t.id);
    if (!ids.length) return;
    if (
      operation === "delete" &&
      !(await confirmDialog({
        title: "删除所选任务",
        message: `删除 ${ids.length} 条任务？原消息去重记录会保留。`,
        confirmLabel: "删除",
        destructive: true,
      }))
    )
      return;
    await perform({ op: "task_batch", modeId: mode.id, taskIds: ids, operation });
  }
  async function scan() {
    const start = Number(lookback),
      end = Number(exclude);
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 1 ||
      start > 10080 ||
      end < 0 ||
      end >= start
    ) {
      setError("回看时间需为 1–10080 分钟，忽略最近时间需小于回看时间。");
      return;
    }
    await perform({
      op: "scan",
      modeId: mode.id,
      lookbackMinutes: start,
      excludeRecentMinutes: end,
    });
  }
  return (
    <View style={personalLayout.section}>
      <Text style={settingsStyles.rowTitle}>
        {mode.name} · 用户身份任务（{tasks.length}）
      </Text>
      <Button variant="outline" onPress={onClose}>
        返回用户替身配置
      </Button>
      <View style={personalLayout.actions}>
        <Field label="回看分钟">
          <FormTextInput
            value={lookback}
            onChangeText={setLookback}
            accessibilityLabel="回看分钟"
          />
        </Field>
        <Field label="忽略最近分钟">
          <FormTextInput
            value={exclude}
            onChangeText={setExclude}
            accessibilityLabel="忽略最近分钟"
          />
        </Field>
        <Button disabled={busy || !mode.enabled} onPress={() => void scan().catch(() => undefined)}>
          立即扫描
        </Button>
      </View>
      <View style={personalLayout.actions}>
        <Button
          variant="outline"
          disabled={busy || !tasks.length}
          onPress={() =>
            setSelected(
              selected.size === tasks.length ? new Set() : new Set(tasks.map((t) => t.id)),
            )
          }
        >
          全选 / 取消全选
        </Button>
        {(["pause", "resume", "retry", "delete"] as const).map((operation, index) => (
          <Button
            key={operation}
            variant="outline"
            disabled={busy || !chosen.some((task) => eligible(task, operation))}
            onPress={() => void batch(operation).catch(() => undefined)}
          >
            {["暂停所选", "恢复所选", "重试所选", "删除所选"][index]}
          </Button>
        ))}
      </View>
      <Text style={settingsStyles.rowHint}>已选择 {chosen.length} 项</Text>
      {!tasks.length ? <Text style={settingsStyles.rowHint}>暂无个人替身消息任务。</Text> : null}
      {tasks.map((task) => (
        <View key={task.id} style={personalLayout.details}>
          <LarkTaskSelection
            selected={selected.has(task.id)}
            disabled={busy}
            label={`选择任务 ${task.message.content}`}
            onPress={() =>
              setSelected((current) => {
                const next = new Set(current);
                if (next.has(task.id)) next.delete(task.id);
                else next.add(task.id);
                return next;
              })
            }
          />
          <Text style={settingsStyles.rowTitle}>
            {larkTaskStatusLabel(task.status)} · {task.message.chatName || task.message.chatId} ·{" "}
            {task.message.senderName}
          </Text>
          <LarkTaskMessageContent content={task.message.content} rawMessage={task.message.raw} />
          <Text style={settingsStyles.rowHint}>
            来源：{task.source === "backfill" ? "历史补拉" : "实时消息"} · 创建：
            {formatSystemDateTime(new Date(task.createdAt))} · 更新：
            {formatSystemDateTime(new Date(task.updatedAt))}
          </Text>
          {serverId ? <LarkTaskWorkspaceAction serverId={serverId} agentId={task.agentId} /> : null}
          {!serverId && task.agentId ? <Text selectable>Agent：{task.agentId}</Text> : null}
          {task.error ? <Text style={settingsStyles.rowError}>{task.error}</Text> : null}
          <LarkTaskReplyControls
            task={task}
            disabled={busy}
            act={async (decision, body) =>
              perform(
                decision === "save"
                  ? { op: "save_draft", taskId: task.id, body }
                  : {
                      op: "review",
                      taskId: task.id,
                      decision,
                      ...(decision === "send" ? { body } : {}),
                    },
              )
            }
          />
          {task.status === "failed" && !task.delivery ? (
            <Button
              variant="outline"
              disabled={busy}
              onPress={() => void perform({ op: "retry", taskId: task.id }).catch(() => undefined)}
            >
              重试生成
            </Button>
          ) : null}
        </View>
      ))}
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
    </View>
  );
}

import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkCommandConfig,
  LarkCommandExecution,
} from "@getpaseo/protocol/channel/lark/command-types";
import { Button } from "@/components/ui/button";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { LarkTaskWorkspaceAction } from "./lark-task-workspace-action";
import { LARK_COMMAND_UPGRADE_HINT, useLarkCommandExecutions } from "./use-lark-commands";
import { larkCommandErrorMessage } from "./lark-command-error";

const STATUS: Record<LarkCommandExecution["status"], string> = {
  pending: "待执行",
  paused: "已暂停",
  running: "执行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};
function ExecutionRow({
  serverId,
  execution,
  disabled,
  onPause,
  onDelete,
}: {
  serverId: string;
  execution: LarkCommandExecution;
  disabled: boolean;
  onPause: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const pause = useCallback(() => onPause(execution.id), [execution.id, onPause]);
  const remove = useCallback(() => onDelete(execution.id), [execution.id, onDelete]);
  return (
    <View style={styles.row} testID={`lark-command-execution-${execution.id}`}>
      <Text style={settingsStyles.rowTitle}>
        {STATUS[execution.status]} · {execution.configurationSnapshot.name}
      </Text>
      <Text style={settingsStyles.rowHint} selectable>
        来源：{execution.chatName ?? execution.chatId} ·{" "}
        {execution.senderName ?? execution.senderOpenId ?? "未知发送者"}
      </Text>
      <Text style={settingsStyles.rowHint} selectable>
        消息：{execution.messageId} · 话题：{execution.threadId ?? execution.rootId ?? "无"}
      </Text>
      <Text style={settingsStyles.rowHint} selectable>
        需求：{execution.request || "仅附件"}
      </Text>
      {execution.attachments.map((attachment) => (
        <Text
          key={`${attachment.type}:${attachment.type === "image" ? attachment.imageKey : attachment.fileKey}`}
          style={settingsStyles.rowHint}
          selectable
        >
          附件：{attachment.type} ·{" "}
          {attachment.name ??
            (attachment.type === "image" ? attachment.imageKey : attachment.fileKey)}
        </Text>
      ))}
      <Text style={settingsStyles.rowHint} selectable>
        Agent：{execution.agentId ?? "尚未创建"} · 记录：{execution.id}
      </Text>
      <Text style={settingsStyles.rowHint} selectable>
        创建：{execution.createdAt} · 更新：{execution.updatedAt}
      </Text>
      <Text style={settingsStyles.rowHint} selectable>
        结果：{execution.result ?? "暂无结果"}
      </Text>
      {execution.error ? (
        <Text style={settingsStyles.rowError} selectable>
          错误：{larkCommandErrorMessage(execution.error)}
        </Text>
      ) : null}
      <Text style={settingsStyles.rowHint}>打开 Agent 会进入该任务的 workspace。</Text>
      <View style={styles.actions}>
        <LarkTaskWorkspaceAction serverId={serverId} agentId={execution.agentId} />
        <Button
          size="sm"
          variant="outline"
          onPress={pause}
          disabled={disabled || !["pending", "running"].includes(execution.status)}
        >
          暂停
        </Button>
        <Button size="sm" variant="destructive" onPress={remove} disabled={disabled}>
          删除记录
        </Button>
      </View>
    </View>
  );
}

export function LarkCommandExecutionList(props: {
  serverId: string;
  config: LarkCommandConfig | null;
}) {
  if (!props.config)
    return <Text style={settingsStyles.rowHint}>指令任务不存在，请返回列表重新选择。</Text>;
  return <LoadedCommandExecutionList serverId={props.serverId} config={props.config} />;
}

function LoadedCommandExecutionList({
  serverId,
  config,
}: {
  serverId: string;
  config: LarkCommandConfig;
}) {
  const tasks = useLarkCommandExecutions(serverId, config.id);
  const [error, setError] = useState<string | null>(null);
  const pause = useCallback(
    (id: string) => {
      setError(null);
      void tasks.pause([id]).catch((reason) => setError(larkCommandErrorMessage(reason)));
    },
    [tasks],
  );
  const remove = useCallback(
    (id: string) => {
      setError(null);
      void (async () => {
        if (
          await confirmDialog({
            title: "删除执行记录",
            message: "删除记录将停止仍在执行的任务；不会删除已创建的 Agent。确定删除？",
            confirmLabel: "删除记录",
            cancelLabel: "取消",
            destructive: true,
          })
        )
          await tasks.remove([id]);
      })().catch((reason) => setError(larkCommandErrorMessage(reason)));
    },
    [tasks],
  );
  const refresh = useCallback(() => {
    void tasks.refresh();
  }, [tasks]);
  const disabled = !tasks.connected || tasks.isMutating;
  return (
    <SettingsSection title={`指令任务执行记录 · ${config.name}`}>
      {!tasks.supported ? (
        <Text style={settingsStyles.rowHint}>{LARK_COMMAND_UPGRADE_HINT}</Text>
      ) : (
        <>
          <Text style={settingsStyles.rowHint}>
            本配置的独立执行记录，每 5 秒刷新；暂停不会自动恢复。
          </Text>
          <Button variant="outline" onPress={refresh} disabled={disabled}>
            刷新任务
          </Button>
          {!tasks.connected ? (
            <Text style={settingsStyles.rowHint}>主机未连接，请连接后重试。</Text>
          ) : null}
          {error || tasks.error ? (
            <Text style={settingsStyles.rowError}>
              {error ?? larkCommandErrorMessage(tasks.error)}
            </Text>
          ) : null}
          {tasks.isLoading ? <Text style={settingsStyles.rowHint}>正在读取执行记录…</Text> : null}
          {!tasks.isLoading && tasks.executions.length === 0 ? (
            <Text style={settingsStyles.rowHint}>暂无执行记录</Text>
          ) : null}
          <View style={settingsStyles.card}>
            {tasks.executions.map((execution) => (
              <ExecutionRow
                key={execution.id}
                serverId={serverId}
                execution={execution}
                disabled={disabled}
                onPause={pause}
                onDelete={remove}
              />
            ))}
          </View>
        </>
      )}
    </SettingsSection>
  );
}
const styles = StyleSheet.create({
  row: { padding: 16, gap: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
});

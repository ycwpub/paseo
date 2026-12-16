import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkCommandConfig,
  LarkCommandExecution,
} from "@getpaseo/protocol/channel/lark/command-types";
import { Button } from "@/components/ui/button";
import { TokenStatisticsAction } from "@/usage/token-statistics-action";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { LarkTaskWorkspaceAction } from "./lark-task-workspace-action";
import { LARK_COMMAND_UPGRADE_HINT, useLarkCommandExecutions } from "./use-lark-commands";
import { larkCommandErrorMessage } from "./lark-command-error";
import { larkCommandIdentity } from "./lark-command-form";
import { LarkGroupMessageProcessorBashResult } from "./lark-group-message-processor-bash-result";

const DELIVERY_STATUS = {
  review: "待审核",
  sending: "发送中",
  sent: "已发送",
  unknown: "发送结果待核对",
  discarded: "已丢弃",
};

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
        {STATUS[execution.status]} · {execution.configurationSnapshot.name} ·{" "}
        {execution.configurationSnapshot.processingType === "bash" ? "Bash处理" : "AI处理"}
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
        记录：{execution.id}
      </Text>
      {execution.configurationSnapshot.processingType !== "bash" ? (
        <Text style={settingsStyles.rowHint} selectable>
          Agent：{execution.agentId ?? "尚未创建"}
        </Text>
      ) : null}
      <Text style={settingsStyles.rowHint} selectable>
        创建：{execution.createdAt} · 更新：{execution.updatedAt}
      </Text>
      <Text style={settingsStyles.rowHint} selectable>
        结果：{execution.result ?? "暂无结果"}
      </Text>
      {execution.bashResult ? (
        <LarkGroupMessageProcessorBashResult result={execution.bashResult} />
      ) : null}
      {execution.identityDelivery ? (
        <View testID={`lark-command-delivery-${execution.id}`}>
          <Text style={settingsStyles.rowHint} selectable>
            投递：{DELIVERY_STATUS[execution.identityDelivery.status]} · 回答会话：
            {execution.identityDelivery.chatId} · 请求：{execution.identityDelivery.requestId}
          </Text>
          <Text style={settingsStyles.rowHint} selectable>
            {execution.identityDelivery.body}
          </Text>
          {execution.identityDelivery.error ? (
            <Text style={settingsStyles.rowError}>
              {larkCommandErrorMessage(execution.identityDelivery.error)}
            </Text>
          ) : null}
          {execution.identityDelivery.status === "unknown" ||
          execution.identityDelivery.status === "sending" ? (
            <Text style={settingsStyles.rowHint}>
              请先在飞书核对发送结果；此任务不提供重发操作，以免重复发送。
            </Text>
          ) : null}
        </View>
      ) : null}
      {execution.error ? (
        <Text style={settingsStyles.rowError} selectable>
          错误：{larkCommandErrorMessage(execution.error)}
        </Text>
      ) : null}
      {execution.configurationSnapshot.processingType !== "bash" ? (
        <Text style={settingsStyles.rowHint}>打开 Agent 会进入该任务的 workspace。</Text>
      ) : null}
      <View style={styles.actions}>
        {execution.configurationSnapshot.processingType !== "bash" ? (
          <>
            <TokenStatisticsAction
              serverId={serverId}
              taskId={execution.id}
              taskType="lark-command"
            />
            <LarkTaskWorkspaceAction serverId={serverId} agentId={execution.agentId} />
          </>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          onPress={pause}
          disabled={disabled || !["pending", "running"].includes(execution.status)}
        >
          暂停
        </Button>
        <Button size="sm" variant="outline" onPress={remove} disabled={disabled}>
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
  return (
    <LoadedCommandExecutionList
      key={`${props.serverId}:${props.config.id}`}
      serverId={props.serverId}
      config={props.config}
    />
  );
}

function LoadedCommandExecutionList({
  serverId,
  config,
}: {
  serverId: string;
  config: LarkCommandConfig;
}) {
  const tasks = useLarkCommandExecutions(serverId, config.id, larkCommandIdentity(config));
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
  const pauseAll = useCallback(() => {
    setError(null);
    const ids = tasks.executions
      .filter((task) => task.status === "pending" || task.status === "running")
      .map((task) => task.id);
    if (ids.length)
      void tasks.pause(ids).catch((reason) => setError(larkCommandErrorMessage(reason)));
  }, [tasks]);
  const removeAll = useCallback(() => {
    setError(null);
    const ids = tasks.executions.map((task) => task.id);
    void (async () => {
      if (
        ids.length &&
        (await confirmDialog({
          title: "删除全部执行记录",
          message: `删除「${config.name}」的 ${ids.length} 条记录将停止仍在执行的任务；不会删除 Agent。`,
          confirmLabel: "删除记录",
          cancelLabel: "取消",
          destructive: true,
        }))
      )
        await tasks.remove(ids);
    })().catch((reason) => setError(larkCommandErrorMessage(reason)));
  }, [tasks, config.name]);
  const disabled = !tasks.connected || tasks.isMutating;
  return (
    <SettingsSection title={`指令任务执行记录 · ${config.name}`}>
      {!tasks.supported ? (
        <Text style={settingsStyles.rowHint}>{tasks.upgradeHint ?? LARK_COMMAND_UPGRADE_HINT}</Text>
      ) : (
        <>
          <Text style={settingsStyles.rowHint}>
            本配置的独立执行记录，每 5 秒刷新；暂停不会自动恢复。
          </Text>
          <Button variant="outline" onPress={refresh} disabled={disabled}>
            刷新任务
          </Button>
          <View style={styles.actions}>
            <Button
              variant="outline"
              onPress={pauseAll}
              testID="lark-command-pause-all"
              disabled={
                disabled ||
                !tasks.executions.some(
                  (task) => task.status === "pending" || task.status === "running",
                )
              }
            >
              暂停全部执行中任务
            </Button>
            <Button
              variant="outline"
              onPress={removeAll}
              testID="lark-command-delete-all"
              disabled={disabled || tasks.executions.length === 0}
            >
              删除全部记录
            </Button>
          </View>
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

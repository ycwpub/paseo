import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  WecomManagedBot,
  WecomAutomationTask,
  WecomAutomationLog,
  WecomManagementOperation,
} from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { LarkTaskWorkspaceAction } from "./lark-task-workspace-action";

type Perform = (operation: WecomManagementOperation) => Promise<unknown>;

export function WecomBotRow({
  bot,
  busy,
  perform,
  onEdit,
  onPair,
}: {
  bot: WecomManagedBot;
  busy: boolean;
  perform: Perform;
  onEdit: (bot: WecomManagedBot) => void;
  onPair: (bot: WecomManagedBot) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const edit = useCallback(() => onEdit(bot), [bot, onEdit]);
  const pair = useCallback(() => onPair(bot), [bot, onPair]);
  const askDelete = useCallback(() => setConfirm(true), []);
  const cancel = useCallback(() => setConfirm(false), []);
  const run = useCallback(
    (operation: WecomManagementOperation) => {
      setError(null);
      void perform(operation).catch((reason) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      );
    },
    [perform],
  );
  const remove = useCallback(
    () => run({ action: "deleteBot", botKey: bot.botKey }),
    [bot.botKey, run],
  );
  const enable = useCallback(
    (enabled: boolean) => run({ action: "saveBot", botKey: bot.botKey, config: { enabled } }),
    [bot.botKey, run],
  );
  return (
    <View style={[settingsStyles.card, styles.card]} testID={`wecom-bot-${bot.botKey}`}>
      <Text style={settingsStyles.rowTitle}>{bot.config.name || bot.config.botId}</Text>
      <Text selectable style={settingsStyles.rowHint}>
        Bot ID：{bot.config.botId}
      </Text>
      <Text style={settingsStyles.rowHint}>
        {bot.status.message} · {bot.config.provider || "默认 Provider"} ·{" "}
        {bot.config.model || "默认模型"}
      </Text>
      <Text style={settingsStyles.rowHint}>已绑定本人：{bot.config.ownerUserId || "尚未绑定"}</Text>
      <View style={styles.actions}>
        <Button size="sm" variant="outline" onPress={edit} disabled={busy}>
          编辑
        </Button>
        {!bot.config.ownerUserId ? (
          <Button size="sm" variant="outline" onPress={pair} disabled={busy}>
            绑定本人身份
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onPress={askDelete} disabled={busy}>
          删除
        </Button>
        <Switch
          value={bot.config.enabled}
          onValueChange={enable}
          disabled={busy}
          accessibilityLabel={`启用 ${bot.config.name || bot.config.botId}`}
        />
      </View>
      {confirm ? (
        <View style={styles.card}>
          <Text style={settingsStyles.rowHint}>
            删除本地配置将断开此机器人并停止关联任务。企业微信平台机器人仍保留。
          </Text>
          <View style={styles.actions}>
            <Button size="sm" variant="destructive" onPress={remove} disabled={busy}>
              确认删除
            </Button>
            <Button size="sm" variant="outline" onPress={cancel} disabled={busy}>
              取消删除
            </Button>
          </View>
        </View>
      ) : null}
      {error || bot.status.error ? (
        <Text style={settingsStyles.rowError}>{error || bot.status.error}</Text>
      ) : null}
    </View>
  );
}

export function WecomTaskRow({
  task,
  busy,
  perform,
  onEdit,
  onLogs,
}: {
  task: WecomAutomationTask;
  busy: boolean;
  perform: Perform;
  onEdit: (task: WecomAutomationTask) => void;
  onLogs: (task: WecomAutomationTask) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const edit = useCallback(() => onEdit(task), [onEdit, task]);
  const logs = useCallback(() => onLogs(task), [onLogs, task]);
  const askDelete = useCallback(() => setConfirm(true), []);
  const cancel = useCallback(() => setConfirm(false), []);
  const run = useCallback(
    (operation: WecomManagementOperation) => {
      setError(null);
      void perform(operation).catch((reason) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      );
    },
    [perform],
  );
  const remove = useCallback(() => run({ action: "deleteTask", taskId: task.id }), [run, task.id]);
  const enable = useCallback(
    (enabled: boolean) => run({ action: "saveTask", task: { ...task, enabled } }),
    [run, task],
  );
  return (
    <View style={[settingsStyles.card, styles.card]} testID={`wecom-task-${task.id}`}>
      <Text style={settingsStyles.rowTitle}>{task.name}</Text>
      <Text style={settingsStyles.rowHint}>
        {task.kind === "proxy" ? "替身" : "群消息处理"} · {task.enabled ? "已启用" : "已停用"}
      </Text>
      <View style={styles.actions}>
        <Button size="sm" variant="outline" onPress={edit} disabled={busy}>
          编辑
        </Button>
        <Button size="sm" variant="outline" onPress={logs} disabled={busy}>
          任务记录
        </Button>
        <Button size="sm" variant="ghost" onPress={askDelete} disabled={busy}>
          删除
        </Button>
        <Switch
          value={task.enabled}
          onValueChange={enable}
          disabled={busy}
          accessibilityLabel={`启用 ${task.name}`}
        />
      </View>
      {confirm ? (
        <View style={styles.actions}>
          <Button size="sm" variant="destructive" onPress={remove} disabled={busy}>
            确认删除
          </Button>
          <Button size="sm" variant="outline" onPress={cancel} disabled={busy}>
            取消删除
          </Button>
        </View>
      ) : null}
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
    </View>
  );
}

const statusLabels: Record<WecomAutomationLog["status"], string> = {
  running: "处理中",
  completed: "已完成",
  failed: "失败",
  skipped: "已跳过",
  cancelled: "已取消",
};
export function WecomTaskLogs({
  task,
  logs,
  serverId,
}: {
  task: WecomAutomationTask;
  logs: WecomAutomationLog[];
  serverId: string;
}) {
  const items = logs.filter((log) => log.taskId === task.id);
  return (
    <SettingsSection title={`${task.name} · 任务记录`} testID="wecom-task-logs">
      {!items.length ? (
        <Text style={settingsStyles.rowHint}>暂无任务记录；仅展示实际收到的消息处理结果。</Text>
      ) : null}
      {items.map((log) => (
        <WecomLogRow key={log.id} log={log} serverId={serverId} />
      ))}
    </SettingsSection>
  );
}
function WecomLogRow({ log, serverId }: { log: WecomAutomationLog; serverId: string }) {
  return (
    <View style={[settingsStyles.card, styles.card]}>
      <Text style={settingsStyles.rowTitle}>
        {statusLabels[log.status]} · {new Date(log.createdAt).toLocaleString()}
      </Text>
      <Text selectable style={settingsStyles.rowHint}>
        {log.userId} · {log.conversationId}
      </Text>
      <Text selectable style={settingsStyles.rowHint}>
        {log.text}
      </Text>
      {log.error ? <Text style={settingsStyles.rowError}>{log.error}</Text> : null}
      {log.agentId ? <LarkTaskWorkspaceAction serverId={serverId} agentId={log.agentId} /> : null}
    </View>
  );
}
export const wecomListStyles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[4], minWidth: 0 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
}));
const styles = StyleSheet.create((theme) => ({
  card: { padding: theme.spacing[4], gap: theme.spacing[2], minWidth: 0 },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.spacing[2] },
}));

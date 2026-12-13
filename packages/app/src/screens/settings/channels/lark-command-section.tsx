import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { useProjects } from "@/hooks/use-projects";
import { larkCommandErrorMessage } from "./lark-command-error";
import { LARK_COMMAND_UPGRADE_HINT, useLarkCommands } from "./use-lark-commands";

function CommandRow({
  config,
  botName,
  projectName,
  disabled,
  onEdit,
  onOpenTasks,
  onEnabledChange,
  onDelete,
}: {
  config: LarkCommandConfig;
  botName: string;
  projectName: string;
  disabled: boolean;
  onEdit: (config: LarkCommandConfig) => void;
  onOpenTasks: (config: LarkCommandConfig) => void;
  onEnabledChange: (id: string, enabled: boolean) => void;
  onDelete: (config: LarkCommandConfig) => void;
}) {
  const edit = useCallback(() => onEdit(config), [onEdit, config]);
  const tasks = useCallback(() => onOpenTasks(config), [onOpenTasks, config]);
  const remove = useCallback(() => onDelete(config), [onDelete, config]);
  const enabled = useCallback(
    (value: boolean) => onEnabledChange(config.id, value),
    [onEnabledChange, config.id],
  );
  return (
    <View style={styles.row} testID={`lark-command-row-${config.id}`}>
      <Text style={settingsStyles.rowTitle}>
        {config.name} · /{config.command.replace(/^\//u, "")}
      </Text>
      <Text style={settingsStyles.rowHint}>{config.description || "暂无描述"}</Text>
      <Text style={settingsStyles.rowHint}>
        机器人：{botName} · {config.enabled ? "已启用" : "已停用"} · Project：{projectName}
        {" · "}Provider：{config.target.provider ?? "未配置"} · 模型：
        {config.target.model ?? "Provider 默认模型"}
      </Text>
      <View style={styles.actions}>
        <Button size="sm" variant="outline" onPress={tasks} disabled={disabled}>
          任务列表
        </Button>
        <Button size="sm" variant="outline" onPress={edit} disabled={disabled}>
          编辑
        </Button>
        <Switch
          value={config.enabled}
          onValueChange={enabled}
          disabled={disabled}
          accessibilityLabel={`指令任务「${config.name}」是否启用`}
        />
        <Button size="sm" variant="destructive" onPress={remove} disabled={disabled}>
          删除
        </Button>
      </View>
    </View>
  );
}

export function LarkCommandSection({
  serverId,
  bots,
  onCreate,
  onEdit,
  onOpenTasks,
}: {
  serverId: string;
  bots: LarkChannelBotStatus[];
  onCreate: () => void;
  onEdit: (config: LarkCommandConfig) => void;
  onOpenTasks: (config: LarkCommandConfig) => void;
}) {
  const commands = useLarkCommands(serverId);
  const { projects } = useProjects();
  const projectNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const project of projects) {
      for (const host of project.hosts) {
        if (host.serverId !== serverId) continue;
        const name = project.projectCustomName ?? project.projectName;
        names.set(`id:${host.projectId}`, name);
        names.set(`cwd:${host.repoRoot}`, name);
      }
    }
    return names;
  }, [projects, serverId]);
  const [error, setError] = useState<string | null>(null);
  const enabled = useCallback(
    (id: string, value: boolean) => {
      setError(null);
      void commands
        .update(id, { enabled: value })
        .catch((reason) => setError(larkCommandErrorMessage(reason)));
    },
    [commands],
  );
  const remove = useCallback(
    (config: LarkCommandConfig) => {
      setError(null);
      void (async () => {
        if (
          await confirmDialog({
            title: "删除指令任务",
            message: `删除「${config.name}」？已有执行记录会保留。`,
            confirmLabel: "删除",
            cancelLabel: "取消",
            destructive: true,
          })
        )
          await commands.remove(config.id);
      })().catch((reason) => setError(larkCommandErrorMessage(reason)));
    },
    [commands],
  );
  const refresh = useCallback(() => {
    void commands.refresh();
  }, [commands]);
  const disabled = !commands.connected || commands.isMutating;
  return (
    <SettingsSection title={`指令任务（${commands.configs.length}）`}>
      {!commands.supported ? (
        <Text style={settingsStyles.rowHint}>{LARK_COMMAND_UPGRADE_HINT}</Text>
      ) : (
        <>
          <Text style={settingsStyles.rowHint}>
            发送 /指令 和需求，使用此指令任务独立的 Project 与 Agent
            设置执行任务，不继承机器人默认目标。
          </Text>
          <View style={styles.actions}>
            <Button onPress={onCreate} disabled={disabled} testID="host-page-lark-create-command">
              新增指令任务
            </Button>
            <Button variant="outline" onPress={refresh} disabled={disabled}>
              刷新指令任务
            </Button>
          </View>
          {!commands.connected ? (
            <Text style={settingsStyles.rowHint}>主机未连接，请连接后重试。</Text>
          ) : null}
          {error || commands.error ? (
            <Text style={settingsStyles.rowError}>
              {error ?? larkCommandErrorMessage(commands.error)}
            </Text>
          ) : null}
          {commands.isLoading ? (
            <Text style={settingsStyles.rowHint}>正在读取指令任务…</Text>
          ) : null}
          {!commands.isLoading && commands.configs.length === 0 ? (
            <Text style={settingsStyles.rowHint}>暂无指令任务</Text>
          ) : null}
          <View style={settingsStyles.card}>
            {commands.configs.map((config) => (
              <CommandRow
                key={config.id}
                config={config}
                botName={bots.find((bot) => bot.id === config.botId)?.name ?? config.botId}
                projectName={
                  projectNames.get(`id:${config.target.projectId}`) ??
                  projectNames.get(`cwd:${config.target.cwd}`) ??
                  config.target.cwd ??
                  config.target.projectId ??
                  "未配置"
                }
                disabled={disabled}
                onEdit={onEdit}
                onOpenTasks={onOpenTasks}
                onEnabledChange={enabled}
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
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginVertical: 8,
  },
});

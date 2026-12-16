import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SelectField } from "@/components/ui/select-field";
import {
  larkTaskIdentityKey,
  type LarkTaskIdentity,
} from "@getpaseo/protocol/channel/lark/task-identity";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { useProjects } from "@/hooks/use-projects";
import { groupLarkCommands } from "./lark-command-groups";
import { useLarkCommandTargetNames } from "./use-lark-command-target-names";
import { useLarkUserIdentity } from "./use-lark-user-identity";
import { larkCommandErrorMessage } from "./lark-command-error";
import {
  useLarkCommands,
  useLarkCommandExecutions,
  LARK_USER_COMMAND_UPGRADE_HINT,
} from "./use-lark-commands";
import {
  effectiveLarkCommandConfig,
  larkCommandIdentity,
  larkCommandIdentityFromKey,
  resolveLarkCommandIdentityStatus,
} from "./lark-command-form";

function CommandRow({
  config,
  serverId,
  effective,
  identityLabel,
  identityStatus,
  projectName,
  disabled,
  onEdit,
  onOpenTasks,
  onEnabledChange,
  onDelete,
}: {
  config: LarkCommandConfig;
  serverId: string;
  effective: ReturnType<typeof effectiveLarkCommandConfig>;
  identityLabel: string;
  identityStatus: string;
  projectName: string;
  disabled: boolean;
  onEdit: (config: LarkCommandConfig) => void;
  onOpenTasks: (config: LarkCommandConfig) => void;
  onEnabledChange: (id: string, enabled: boolean) => void;
  onDelete: (config: LarkCommandConfig) => void;
}) {
  const identity = larkCommandIdentity(config);
  const tasksQuery = useLarkCommandExecutions(serverId, config.id, identity);
  const target = effective?.target ?? config.target;
  const names = useLarkCommandTargetNames(serverId, target);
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
        {identityLabel} · {identityStatus} · {config.enabled ? "已启用" : "已停用"}
        {" · "}
        {config.targetMode === "inherit" ? "继承机器人当前配置" : "独立配置"} · Project：
        {projectName}
        {config.processingType === "bash" ? (
          " · Bash处理"
        ) : (
          <>
            {" "}
            · AI处理 · 目标：{names.target} · Provider：{names.provider} · 模型：{names.model}
          </>
        )}
        {" · "}任务数：{tasksQuery.isLoading ? "读取中" : tasksQuery.executions.length}
      </Text>
      {!effective ? (
        <Text style={settingsStyles.rowError}>所选机器人已删除，请重新选择机器人。</Text>
      ) : null}
      {tasksQuery.error ? (
        <Text style={settingsStyles.rowError}>{larkCommandErrorMessage(tasksQuery.error)}</Text>
      ) : null}
      <View style={styles.actions}>
        <Button
          size="sm"
          variant="outline"
          onPress={tasks}
          disabled={disabled}
          testID={`lark-command-tasks-${config.id}`}
        >
          任务列表
        </Button>
        <Button
          size="sm"
          variant="outline"
          onPress={edit}
          disabled={disabled}
          testID={`lark-command-edit-${config.id}`}
        >
          编辑
        </Button>
        <Switch
          value={config.enabled}
          onValueChange={enabled}
          disabled={disabled}
          accessibilityLabel={`指令任务「${config.name}」是否启用`}
        />
        <Button size="sm" variant="outline" onPress={remove} disabled={disabled}>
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
  const [filter, setFilter] = useState("all");
  const identity = useMemo<LarkTaskIdentity | undefined>(
    () => larkCommandIdentityFromKey(filter),
    [filter],
  );
  const commands = useLarkCommands(serverId, identity);
  const users = useLarkUserIdentity(serverId, commands.userSupported);
  const options = useMemo(
    () => [
      { id: "all", value: "all", label: "全部身份" },
      ...bots.map((bot) => ({
        id: `bot:${bot.id}`,
        value: `bot:${bot.id}`,
        label: `机器人 · ${bot.name || bot.id}`,
      })),
      ...(commands.userSupported
        ? users.accounts.map((account) => ({
            id: `user:${account.id}`,
            value: `user:${account.id}`,
            label: `个人账号 · ${account.name || account.id}`,
          }))
        : []),
    ],
    [bots, commands.userSupported, users.accounts],
  );
  const filterDisplay = useMemo(
    () => options.find((option) => option.value === filter) ?? { label: filter },
    [options, filter],
  );
  const configs = commands.configs.filter(
    (config) =>
      (!identity || larkTaskIdentityKey(larkCommandIdentity(config)) === filter) &&
      (commands.userSupported || larkCommandIdentity(config).type === "bot"),
  );
  const groups = groupLarkCommands(configs, bots, users.accounts);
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
    <SettingsSection title={`指令任务（${configs.length}）`}>
      {!commands.supported ? (
        <Text style={settingsStyles.rowHint}>{commands.upgradeHint}</Text>
      ) : (
        <>
          <Text style={settingsStyles.rowHint}>
            发送 /指令
            和需求，每条匹配消息创建独立任务；机器人可继承当前配置，个人账号使用独立配置。
          </Text>
          {!commands.userSupported ? (
            <Text style={settingsStyles.rowHint}>{LARK_USER_COMMAND_UPGRADE_HINT}</Text>
          ) : null}
          <SelectField
            testID="lark-command-identity-filter"
            label="筛选执行身份"
            value={filter}
            options={options}
            selectedDisplay={filterDisplay}
            onChange={setFilter}
            placeholder="全部身份"
            emptyText="暂无执行身份"
          />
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
          {!commands.isLoading && configs.length === 0 ? (
            <Text style={settingsStyles.rowHint}>暂无指令任务</Text>
          ) : null}
          <View style={styles.groups}>
            {groups.map((group) => (
              <View
                key={group.key}
                style={settingsStyles.card}
                testID={`lark-command-group-${group.key}`}
              >
                <Text accessibilityRole="header" style={styles.groupTitle}>
                  {group.label}（{group.configs.length}）
                </Text>
                {group.configs.map((config) => {
                  const identityStatus = resolveLarkCommandIdentityStatus(
                    larkCommandIdentity(config),
                    bots,
                    users.accounts,
                    commands.userSupported,
                  );
                  const effective = effectiveLarkCommandConfig(config, bots);
                  const target = effective?.target ?? config.target;
                  return (
                    <CommandRow
                      key={config.id}
                      serverId={serverId}
                      config={config}
                      effective={effective}
                      identityLabel={group.label}
                      identityStatus={identityStatus.status}
                      projectName={
                        projectNames.get(`id:${target.projectId}`) ??
                        projectNames.get(`cwd:${target.cwd}`) ??
                        target.cwd ??
                        target.projectId ??
                        "未配置"
                      }
                      disabled={disabled}
                      onEdit={onEdit}
                      onOpenTasks={onOpenTasks}
                      onEnabledChange={enabled}
                      onDelete={remove}
                    />
                  );
                })}
              </View>
            ))}
          </View>
        </>
      )}
    </SettingsSection>
  );
}
const styles = StyleSheet.create((theme) => ({
  groups: { gap: theme.spacing[3] },
  groupTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    padding: theme.spacing[4],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  row: { padding: 16, gap: 8 },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginVertical: 8,
  },
}));

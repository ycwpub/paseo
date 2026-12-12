import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkChannelBotStatus,
  LarkDirectory,
  LarkSubstituteMode,
} from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { LarkUserMode } from "@getpaseo/protocol/channel/lark/user-identity";
import { useLarkUserIdentity } from "./use-lark-user-identity";
import { personalLayout } from "./lark-user-identity-layout";
import { useHostFeature } from "@/runtime/host-features";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { LarkSubstituteModeRow } from "./lark-substitute-mode-row";
import { useLarkSubstituteModes } from "./use-lark-substitute-modes";

export { LarkSubstituteModeEditor } from "./lark-substitute-mode-editor";

export function LarkSubstituteModeSection({
  serverId,
  bots,
  directory: _directory,
  onCreate,
  onEdit,
  onOpenTasks,
  onEditUser,
  onOpenUserTasks,
}: {
  serverId: string;
  bots: LarkChannelBotStatus[];
  directory: LarkDirectory | null;
  onCreate: () => void;
  onEdit: (mode: LarkSubstituteMode) => void;
  onOpenTasks: (mode: LarkSubstituteMode) => void;
  onEditUser: (mode: LarkUserMode) => void;
  onOpenUserTasks: (mode: LarkUserMode) => void;
}) {
  const supported = useHostFeature(serverId, "larkSubstituteModes");
  const userSupported = useHostFeature(serverId, "larkUserIdentity");
  const identitiesSupported = useHostFeature(serverId, "larkTaskIdentities");
  const userData = useLarkUserIdentity(serverId, userSupported);
  const { act: actUser } = userData;
  const tasksSupported = useHostFeature(serverId, "larkSubstituteTasks");
  const substituteModes = useLarkSubstituteModes(serverId, supported);
  const legacyModes = userData.modes.filter(
    (mode) => !identitiesSupported || !substituteModes.modes.some((entry) => entry.id === mode.id),
  );
  const migratedModes = identitiesSupported
    ? userData.modes.filter((mode) => substituteModes.modes.some((entry) => entry.id === mode.id))
    : [];
  const [error, setError] = useState<string | null>(null);
  const handleEnabledChange = useCallback(
    (modeId: string, nextEnabled: boolean) => {
      setError(null);
      void substituteModes.setEnabled(modeId, nextEnabled).catch((reason) => {
        setError(reason instanceof Error ? reason.message : String(reason));
      });
    },
    [substituteModes],
  );
  const handleDelete = useCallback(
    (modeId: string) => {
      setError(null);
      void substituteModes.deleteMode(modeId).catch((reason) => {
        setError(reason instanceof Error ? reason.message : String(reason));
      });
    },
    [substituteModes],
  );
  const userFailed = useCallback(
    (reason: unknown) => setError(reason instanceof Error ? reason.message : "操作失败"),
    [],
  );
  const handleUserEnabledChange = useCallback(
    (modeId: string, enabled: boolean) => {
      setError(null);
      void actUser({ op: "set_enabled", modeId, enabled }).catch(userFailed);
    },
    [actUser, userFailed],
  );
  const handleUserDelete = useCallback(
    (modeId: string) => {
      setError(null);
      void actUser({ op: "delete", modeId }).catch(userFailed);
    },
    [actUser, userFailed],
  );

  if (!supported && !userSupported) {
    return (
      <SettingsSection title="替身模式">
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowHint}>更新 Paseo daemon 后可管理独立替身模式。</Text>
          </View>
        </View>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title={`替身模式（${substituteModes.modes.length + legacyModes.length}）`}>
      <View style={styles.listHeader}>
        <Text style={settingsStyles.rowHint}>
          创建时选择机器人或用户身份，配置对应的账号、触发规则和回答方式。
        </Text>
        <View style={styles.headerActions}>
          <Button variant="default" onPress={onCreate} testID="host-page-lark-create-substitute">
            创建替身模式
          </Button>
        </View>
      </View>
      {error || substituteModes.error || userData.error ? (
        <Text style={settingsStyles.rowError}>
          {error ?? substituteModes.error?.message ?? userData.error?.message}
        </Text>
      ) : null}
      <View style={settingsStyles.card}>
        {substituteModes.modes.map((mode, index) => (
          <LarkSubstituteModeRow
            key={mode.id}
            mode={mode}
            bot={bots.find((entry) => entry.id === mode.botId)}
            bordered={index > 0}
            disabled={substituteModes.isMutating}
            onOpenTasks={tasksSupported ? onOpenTasks : undefined}
            onEdit={onEdit}
            onEnabledChange={handleEnabledChange}
            onDelete={handleDelete}
          />
        ))}
        {legacyModes.map((mode, index) => (
          <LarkUserModeRow
            key={`user:${mode.id}`}
            mode={mode}
            accountName={
              userData.accounts.find((account) => account.id === mode.accountId)?.name ?? "个人账号"
            }
            bordered={substituteModes.modes.length + index > 0}
            disabled={userData.busy || !userData.connected}
            onEdit={onEditUser}
            onOpenTasks={onOpenUserTasks}
            onEnabledChange={handleUserEnabledChange}
            onDelete={handleUserDelete}
          />
        ))}
        {substituteModes.modes.length + legacyModes.length === 0 ? (
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowHint}>
              {substituteModes.isLoading || userData.loading
                ? "正在加载替身模式…"
                : "暂无替身模式。"}
            </Text>
          </View>
        ) : null}
      </View>
      {migratedModes.map((mode) => (
        <LarkUserModeHistoryButton
          key={`history:${mode.id}`}
          mode={mode}
          onOpenTasks={onOpenUserTasks}
        />
      ))}
    </SettingsSection>
  );
}

function LarkUserModeHistoryButton({
  mode,
  onOpenTasks,
}: {
  mode: LarkUserMode;
  onOpenTasks: (mode: LarkUserMode) => void;
}) {
  const openTasks = useCallback(() => onOpenTasks(mode), [mode, onOpenTasks]);
  return (
    <Button variant="outline" onPress={openTasks}>
      {mode.name} · 旧个人身份任务
    </Button>
  );
}

function LarkUserModeRow({
  mode,
  accountName,
  bordered,
  disabled,
  onEdit,
  onOpenTasks,
  onEnabledChange,
  onDelete,
}: {
  mode: LarkUserMode;
  accountName: string;
  bordered: boolean;
  disabled: boolean;
  onEdit: (mode: LarkUserMode) => void;
  onOpenTasks: (mode: LarkUserMode) => void;
  onEnabledChange: (id: string, enabled: boolean) => void;
  onDelete: (id: string) => void;
}) {
  const edit = useCallback(() => onEdit(mode), [mode, onEdit]);
  const tasks = useCallback(() => onOpenTasks(mode), [mode, onOpenTasks]);
  const toggle = useCallback(
    (enabled: boolean) => onEnabledChange(mode.id, enabled),
    [mode.id, onEnabledChange],
  );
  const remove = useCallback(() => onDelete(mode.id), [mode.id, onDelete]);
  return (
    <View style={bordered ? [styles.modeRow, settingsStyles.rowBorder] : styles.modeRow}>
      <View style={[settingsStyles.rowContent, styles.modeContent]}>
        <Text style={settingsStyles.rowTitle}>{mode.name}</Text>
        <Text style={settingsStyles.rowHint}>
          用户身份回答 · {accountName} · {mode.sendMode === "auto" ? "自动发送" : "先审核后发送"}
        </Text>
      </View>
      <View style={personalLayout.actions}>
        <Button size="sm" variant="outline" onPress={tasks}>
          任务列表
        </Button>
        <Button size="sm" variant="outline" onPress={edit}>
          编辑
        </Button>
        <Switch
          value={mode.enabled}
          disabled={disabled}
          accessibilityLabel={`${mode.name}是否启用`}
          onValueChange={toggle}
        />
        <Button size="sm" variant="destructive" disabled={disabled} onPress={remove}>
          删除
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  modeContent: { flexBasis: 240, minWidth: 0 },
  modeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[4],
  },
  listHeader: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    justifyContent: "space-between",
    marginBottom: theme.spacing[3],
  },
  headerActions: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
}));

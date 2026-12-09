import { useCallback } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import { Button } from "@/components/ui/button";
import { SettingsGroup } from "@/components/settings/headings/settings-group";
import { autoArchiveDraftError, type AutoArchiveDraft } from "./project-auto-archive";

export function AutoArchiveFields({
  value,
  onChange,
  disabled = false,
  loading = false,
  loadError,
  onRetry,
  supported = true,
  deleteSupported = true,
}: {
  value: AutoArchiveDraft;
  onChange: (value: AutoArchiveDraft) => void;
  disabled?: boolean;
  loading?: boolean;
  loadError?: string | null;
  onRetry?: () => void;
  supported?: boolean;
  deleteSupported?: boolean;
}) {
  const toggleArchive = useCallback(
    () =>
      onChange({
        ...value,
        enabled: !value.enabled || value.action === "delete",
        action: "archive",
      }),
    [onChange, value],
  );
  const toggleDelete = useCallback(
    () =>
      onChange({
        ...value,
        enabled: !value.enabled || value.action !== "delete",
        action: "delete",
      }),
    [onChange, value],
  );
  const changeDays = useCallback((days: string) => onChange({ ...value, days }), [onChange, value]);
  if (!supported) return null;
  return (
    <View style={styles.content} testID="auto-archive-fields">
      <CheckboxRow
        checked={value.enabled && value.action !== "delete"}
        onToggle={toggleArchive}
        accessibilityLabel="自动归档"
        disabled={disabled}
        style={styles.row}
      >
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle}>自动归档</Text>
          <Text style={settingsStyles.rowHint}>
            与关联 Project 共用配置。仅成功完成的会话自动归档，归档仍可恢复。
          </Text>
        </View>
      </CheckboxRow>
      <CheckboxRow
        checked={value.enabled && value.action === "delete"}
        onToggle={toggleDelete}
        accessibilityLabel="自动删除"
        disabled={disabled}
        style={styles.row}
      >
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle}>自动删除</Text>
          <Text style={settingsStyles.rowHint}>
            仅删除成功完成的会话，会话和历史不可恢复。不删除 Project 或用户外部代码目录。
          </Text>
        </View>
      </CheckboxRow>
      <Field
        label="归档 / 删除时间（天）"
        hint="默认 1 天，0 表示成功完成后立即执行所选动作。时间从会话最后更新时间起算，继续使用会话会延后截止时间。切换动作或关闭均保留天数；两项均不勾选表示关闭。"
        error={autoArchiveDraftError(value, deleteSupported)}
      >
        <FormTextInput
          value={value.days}
          onChangeText={changeDays}
          keyboardType="number-pad"
          accessibilityLabel="归档 / 删除时间（天）"
          editable={!disabled}
        />
      </Field>
      {!deleteSupported && value.action !== "delete" ? (
        <Text style={settingsStyles.rowHint}>更新宿主后可使用自动删除。</Text>
      ) : null}
      {loading ? <Text style={settingsStyles.rowHint}>正在读取 Project 会话处理配置…</Text> : null}
      {loadError ? (
        <>
          <Text style={settingsStyles.rowError}>{loadError}</Text>
          {onRetry ? (
            <Button variant="outline" onPress={onRetry}>
              重新读取归档配置
            </Button>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

export function ProjectAutoArchiveGroup({
  supported,
  value,
  onChange,
  disabled,
  deleteSupported,
}: {
  supported: boolean;
  value: AutoArchiveDraft;
  onChange: (value: AutoArchiveDraft) => void;
  disabled: boolean;
  deleteSupported: boolean;
}) {
  if (!supported) return null;
  return (
    <SettingsGroup title="会话自动处理" testID="project-auto-archive-group">
      <View style={settingsStyles.card}>
        <AutoArchiveFields
          value={value}
          onChange={onChange}
          disabled={disabled}
          deleteSupported={deleteSupported}
        />
      </View>
    </SettingsGroup>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[3] },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[3] },
}));

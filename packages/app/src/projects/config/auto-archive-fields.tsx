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
}: {
  value: AutoArchiveDraft;
  onChange: (value: AutoArchiveDraft) => void;
  disabled?: boolean;
  loading?: boolean;
  loadError?: string | null;
  onRetry?: () => void;
  supported?: boolean;
}) {
  const toggle = useCallback(
    () => onChange({ ...value, enabled: !value.enabled }),
    [onChange, value],
  );
  const changeDays = useCallback((days: string) => onChange({ ...value, days }), [onChange, value]);
  if (!supported) return null;
  return (
    <View style={styles.content} testID="auto-archive-fields">
      <CheckboxRow
        checked={value.enabled}
        onToggle={toggle}
        accessibilityLabel="自动归档"
        disabled={disabled}
        style={styles.row}
      >
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle}>自动归档</Text>
          <Text style={settingsStyles.rowHint}>
            与关联 Project 共用配置。仅成功完成的会话自动归档；关闭后不自动归档。
          </Text>
        </View>
      </CheckboxRow>
      <Field
        label="归档天数"
        hint="默认 1 天，0 表示成功完成后立即归档。时间从会话最后更新时间起算。关闭自动归档会保留天数。"
        error={autoArchiveDraftError(value)}
      >
        <FormTextInput
          value={value.days}
          onChangeText={changeDays}
          keyboardType="number-pad"
          accessibilityLabel="归档天数"
          editable={!disabled}
        />
      </Field>
      {loading ? <Text style={settingsStyles.rowHint}>正在读取 Project 自动归档配置…</Text> : null}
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
}: {
  supported: boolean;
  value: AutoArchiveDraft;
  onChange: (value: AutoArchiveDraft) => void;
  disabled: boolean;
}) {
  if (!supported) return null;
  return (
    <SettingsGroup title="会话归档" testID="project-auto-archive-group">
      <View style={settingsStyles.card}>
        <AutoArchiveFields value={value} onChange={onChange} disabled={disabled} />
      </View>
    </SettingsGroup>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[3] },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[3] },
}));

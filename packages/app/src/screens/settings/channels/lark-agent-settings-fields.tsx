import { useCallback } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";
import { buildModeOptions, buildThinkingOptions } from "./lark-agent-options";

function withDefault(options: SelectFieldOption<string>[]): SelectFieldOption<string>[] {
  return [
    { id: "default", value: "", label: "默认", description: "使用所选 Provider 的默认设置" },
    ...options.map((option) => ({ ...option, id: `value:${option.id}` })),
  ];
}

function selectedDisplay(options: SelectFieldOption<string>[], value: string | null) {
  const option = options.find((entry) => entry.value === (value ?? ""));
  return (
    option ?? {
      label: value ?? "默认",
      description: "当前选项未在 Provider 列表中，保存时保留原值",
    }
  );
}

export function LarkAgentSettingsFields({
  providerEntry,
  model,
  modeId,
  thinkingOptionId,
  autoArchiveAgent,
  onModeChange,
  onThinkingChange,
  onAutoArchiveChange,
}: {
  providerEntry: ProviderSnapshotEntry | null;
  model: string | null;
  modeId: string | null;
  thinkingOptionId: string | null;
  autoArchiveAgent: boolean;
  onModeChange: (value: string | null) => void;
  onThinkingChange: (value: string | null) => void;
  onAutoArchiveChange: (value: boolean) => void;
}) {
  const selectedModel =
    providerEntry?.models?.find((entry) => entry.id === model) ??
    (!model ? providerEntry?.models?.find((entry) => entry.isDefault) : null) ??
    null;
  const modes = buildModeOptions(providerEntry?.modes ?? []);
  const thinking = buildThinkingOptions(selectedModel);
  const modeOptions = withDefault(modes);
  const thinkingOptions = withDefault(thinking);
  const changeMode = useCallback((value: string) => onModeChange(value || null), [onModeChange]);
  const changeThinking = useCallback(
    (value: string) => onThinkingChange(value || null),
    [onThinkingChange],
  );
  return (
    <>
      <SelectField
        label="权限级别"
        value={modeId ?? ""}
        selectedDisplay={selectedDisplay(modeOptions, modeId)}
        options={modeOptions}
        onChange={changeMode}
        placeholder="选择权限级别"
        emptyText="该提供方暂无可选权限级别"
        disabled={!modes.length}
        hint={
          modes.length
            ? "默认沿用 Provider 设置；选择后用于新建任务 Agent。"
            : "该提供方未提供可选权限级别。"
        }
      />
      <SelectField
        label="智能等级"
        value={thinkingOptionId ?? ""}
        selectedDisplay={selectedDisplay(thinkingOptions, thinkingOptionId)}
        options={thinkingOptions}
        onChange={changeThinking}
        placeholder="选择智能等级"
        emptyText="该模型暂无可选思考强度"
        disabled={!thinking.length}
        hint={thinking.length ? "设置所选模型的思考强度。" : "该模型未提供可选思考强度。"}
      />
      <View style={styles.switchRow}>
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle}>任务完成后自动归档 Agent</Text>
          <Text style={settingsStyles.rowHint}>
            Agent 完成回答或判断无需回答后自动归档；处理或回复失败时保留 Agent，方便排查。
          </Text>
        </View>
        <Switch
          value={autoArchiveAgent}
          onValueChange={onAutoArchiveChange}
          accessibilityLabel="任务完成后自动归档 Agent"
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  switchRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing[3] },
}));

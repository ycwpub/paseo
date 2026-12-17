import { Text, View } from "react-native";
import { CheckboxRow } from "@/components/ui/checkbox";
import { settingsStyles } from "@/styles/settings";

export function LarkTaskAnswerEvaluationField({
  checked,
  onToggle,
  supported,
  isSaving,
  hint,
}: {
  checked: boolean;
  onToggle: () => void;
  supported: boolean;
  isSaving: boolean;
  hint?: string;
}) {
  return (
    <CheckboxRow
      checked={checked}
      onToggle={onToggle}
      accessibilityLabel="回答完成后生成评价卡片"
      disabled={!supported || isSaving}
      style={settingsStyles.row}
    >
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>回答完成后生成评价卡片</Text>
        <Text style={settingsStyles.rowHint}>
          {supported
            ? (hint ??
              "仅对此任务生效。开启后回答与评价按钮合在同一卡片，关闭时使用普通消息。默认不勾选。")
            : "更新宿主后可设置回答评价卡片。"}
        </Text>
      </View>
    </CheckboxRow>
  );
}

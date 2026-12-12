import { Text, View } from "react-native";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";

export function LarkReplyMentionField({
  checked,
  onToggle,
  supported,
  isSaving,
  bot = false,
}: {
  checked: boolean;
  onToggle: () => void;
  supported: boolean;
  isSaving: boolean;
  bot?: boolean;
}) {
  const content = (
    <View style={settingsStyles.rowContent}>
      <Text style={settingsStyles.rowTitle}>回答时 @ 消息发送方</Text>
      <Text style={settingsStyles.rowHint}>
        {supported
          ? "默认开启。关闭后不自动 @ 发起人；消息中的明确提及仍会保留。"
          : "请更新主机端以设置回答时 @ 消息发送方。"}
      </Text>
    </View>
  );
  return bot ? (
    <View style={settingsStyles.row}>
      {content}
      <Switch
        value={checked}
        onValueChange={onToggle}
        disabled={!supported || isSaving}
        accessibilityLabel="回答时 @ 消息发送方"
      />
    </View>
  ) : (
    <CheckboxRow
      checked={checked}
      onToggle={onToggle}
      disabled={!supported || isSaving}
      accessibilityLabel="回答时 @ 消息发送方"
      style={settingsStyles.row}
    >
      {content}
    </CheckboxRow>
  );
}

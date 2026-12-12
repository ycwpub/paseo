import { Text, View } from "react-native";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";

export function LarkVoiceMessageField({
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
  let hint = "请更新主机端以设置自动语音消息。";
  if (supported)
    hint = bot
      ? "默认关闭。仅控制本机器人回答后的自动语音，替身和群消息处理使用各自开关；与评价设置独立。"
      : "默认关闭。仅对此任务生效，回答后自动发送语音；与评价设置独立。";
  const content = (
    <View style={settingsStyles.rowContent}>
      <Text style={settingsStyles.rowTitle}>发送语音消息</Text>
      <Text style={settingsStyles.rowHint}>{hint}</Text>
    </View>
  );
  return bot ? (
    <View style={settingsStyles.row}>
      {content}
      <Switch
        value={checked}
        onValueChange={onToggle}
        disabled={!supported || isSaving}
        accessibilityLabel="发送语音消息"
      />
    </View>
  ) : (
    <CheckboxRow
      checked={checked}
      onToggle={onToggle}
      disabled={!supported || isSaving}
      accessibilityLabel="发送语音消息"
      style={settingsStyles.row}
    >
      {content}
    </CheckboxRow>
  );
}

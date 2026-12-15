import { Text, View } from "react-native";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";

export function LarkProgressMessagesToggle({
  enabled,
  supported,
  disabled,
  onChange,
}: {
  enabled: boolean;
  supported: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <View style={settingsStyles.row}>
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>发送过程/思考信息</Text>
        <Text style={settingsStyles.rowHint}>
          默认关闭。控制本机器人的任务同步卡片，关闭时仅发送最终结果，仍保留需要你回应的问题。
        </Text>
        {!supported ? (
          <Text style={settingsStyles.rowHint}>请更新主机端以设置过程信息发送。</Text>
        ) : null}
      </View>
      <Switch
        value={enabled}
        onValueChange={onChange}
        disabled={!supported || disabled}
        accessibilityLabel="发送过程/思考信息"
        testID="host-page-lark-progress-messages-switch"
      />
    </View>
  );
}

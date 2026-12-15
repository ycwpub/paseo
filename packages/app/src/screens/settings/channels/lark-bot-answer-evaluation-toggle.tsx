import { Text, View } from "react-native";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";

export function LarkBotAnswerEvaluationToggle({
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
        <Text style={settingsStyles.rowTitle}>发送评价按钮</Text>
        <Text style={settingsStyles.rowHint}>
          默认关闭。开启后回答与评价按钮合在同一卡片，关闭时使用普通消息。仅控制直接 @
          机器人的回答，不影响替身和群消息处理任务的评价设置。
        </Text>
        {!supported ? (
          <Text style={settingsStyles.rowHint}>请更新主机端以设置机器人回答评价。</Text>
        ) : null}
      </View>
      <Switch
        value={enabled}
        onValueChange={onChange}
        disabled={!supported || disabled}
        accessibilityLabel="发送评价按钮"
        testID="host-page-lark-answer-evaluation-switch"
      />
    </View>
  );
}

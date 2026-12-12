/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Two bounded policy selectors. */
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
export function LarkSendModeField({
  value,
  onChange,
  disabled,
  supported,
}: {
  value: "auto" | "review";
  onChange: (value: "auto" | "review") => void;
  disabled: boolean;
  supported: boolean;
}) {
  return (
    <View style={settingsStyles.card}>
      <Text style={settingsStyles.rowTitle}>发送策略</Text>
      <View style={settingsStyles.row}>
        <Button
          size="sm"
          variant={value === "auto" ? "default" : "outline"}
          disabled={disabled || !supported}
          onPress={() => onChange("auto")}
        >
          自动发送
        </Button>
        <Button
          size="sm"
          variant={value === "review" ? "default" : "outline"}
          disabled={disabled || !supported}
          onPress={() => onChange("review")}
        >
          先审核后发送
        </Button>
      </View>
      <Text style={settingsStyles.rowHint}>
        {supported
          ? "审核模式仅保存回答草稿，批准后才发送；工具权限审批保持独立。"
          : "更新主机端后可设置审核发送。"}
      </Text>
    </View>
  );
}

/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Two bounded selection callbacks. */
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import type { LarkReplyMode } from "@getpaseo/protocol/channel/lark/reply-mode";

const selectedState = { selected: true };
const unselectedState = { selected: false };

export function LarkReplyModeField({
  value,
  onChange,
  disabled = false,
  supported = true,
}: {
  value: LarkReplyMode;
  onChange: (value: "thread" | "direct") => void;
  disabled?: boolean;
  supported?: boolean;
}) {
  return (
    <View style={settingsStyles.card}>
      <Text style={settingsStyles.rowTitle}>回复方式</Text>
      <View style={settingsStyles.row}>
        <Button
          size="sm"
          variant={value === "thread" ? "default" : "outline"}
          aria-selected={value === "thread"}
          accessibilityState={value === "thread" ? selectedState : unselectedState}
          disabled={disabled || !supported}
          onPress={() => onChange("thread")}
        >
          话题回复
        </Button>
        <Button
          size="sm"
          variant={value === "direct" ? "default" : "outline"}
          aria-selected={value === "direct"}
          accessibilityState={value === "direct" ? selectedState : unselectedState}
          disabled={disabled || !supported}
          onPress={() => onChange("direct")}
        >
          直接回复
        </Button>
      </View>
      <Text style={settingsStyles.rowHint}>
        默认创建话题回复。直接回复发送到主聊天；原消息已在话题内时，始终在原话题回复。
      </Text>
      {!supported ? <Text style={settingsStyles.rowHint}>请更新主机端后设置回复方式。</Text> : null}
    </View>
  );
}

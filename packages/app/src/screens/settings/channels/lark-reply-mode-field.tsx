import { Text, View } from "react-native";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { settingsStyles } from "@/styles/settings";
import type { LarkReplyMode } from "@getpaseo/protocol/channel/lark/reply-mode";

const replyModeOptions: SelectFieldOption<LarkReplyMode>[] = [
  { id: "thread", value: "thread", label: "话题回复" },
  { id: "direct", value: "direct", label: "直接回复" },
  { id: "quote", value: "quote", label: "引用回复" },
];

export function LarkReplyModeField({
  value,
  onChange,
  disabled = false,
  supported = true,
}: {
  value: LarkReplyMode;
  onChange: (value: LarkReplyMode) => void;
  disabled?: boolean;
  supported?: boolean;
}) {
  return (
    <View style={settingsStyles.card}>
      <SelectField
        label="回复方式"
        value={value}
        selectedDisplay={replyModeOptions.find((option) => option.value === value) ?? null}
        options={replyModeOptions}
        onChange={onChange}
        disabled={disabled || !supported}
        placeholder="选择回复方式"
        emptyText="暂无回复方式"
        hint="默认创建话题回复。直接回复发送到主聊天；引用回复引用原消息；原消息已在话题内时，始终在原话题回复。"
      />
      {!supported ? <Text style={settingsStyles.rowHint}>请更新主机端后设置回复方式。</Text> : null}
    </View>
  );
}

import { useCallback } from "react";
import { View } from "react-native";
import type { LarkMessageRuleInput } from "@getpaseo/protocol/messages";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";

const options: SelectFieldOption<LarkMessageRuleInput["type"]>[] = [
  { id: "message_text", value: "message_text", label: "消息正文" },
  { id: "raw_message", value: "raw_message", label: "原始消息字段" },
];

export function LarkMessageRuleInputField({
  input,
  disabled,
  onChange,
}: {
  input?: LarkMessageRuleInput;
  disabled: boolean;
  onChange: (input: LarkMessageRuleInput) => void;
}) {
  const type = input?.type ?? "message_text";
  const changeType = useCallback(
    (nextType: LarkMessageRuleInput["type"]) => {
      onChange(
        nextType === "raw_message"
          ? { type: nextType, path: "message_content" }
          : { type: nextType },
      );
    },
    [onChange],
  );
  const changePath = useCallback(
    (path: string) => onChange({ type: "raw_message", path }),
    [onChange],
  );
  return (
    <View>
      <SelectField
        label="取值方式"
        value={type}
        selectedDisplay={options.find((option) => option.value === type) ?? null}
        options={options}
        onChange={changeType}
        placeholder="选择取值方式"
        emptyText="暂无取值方式"
        hint="提取出的字符串作为下方匹配规则的输入。"
        disabled={disabled}
      />
      {input?.type === "raw_message" ? (
        <Field
          label="取值路径"
          hint="支持 message_content、message.xxx、message_content.xxx 和 message_text。message_content 读取完整原始 content；message_content.text 解析 content JSON 后取字段；message_text 读取消息正文。数组例如 message_content.zh_cn.content[0][0].text。字段缺失或不是字符串时不命中。"
        >
          <FormTextInput
            value={input.path}
            onChangeText={changePath}
            placeholder="例如：message.content、message_content.text 或 message_text"
            editable={!disabled}
          />
        </Field>
      ) : null}
    </View>
  );
}

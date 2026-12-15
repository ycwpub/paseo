import { DEFAULT_LARK_COMMAND_REPLY_SIGNATURE } from "@getpaseo/protocol/channel/lark/command-types";
import { Field, FormTextInput } from "@/components/ui/form-field";

export function LarkCommandReplySignatureField({
  value,
  onChange,
  disabled,
}: {
  value: string | undefined;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <Field label="回答提示" hint="附加在回答正文开头，留空则不附加。">
      <FormTextInput
        value={value ?? DEFAULT_LARK_COMMAND_REPLY_SIGNATURE}
        onChangeText={onChange}
        accessibilityLabel="回答提示"
        placeholder={DEFAULT_LARK_COMMAND_REPLY_SIGNATURE}
        editable={!disabled}
      />
    </Field>
  );
}

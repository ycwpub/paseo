import type { LarkCommandForm } from "./lark-command-form";
import type { LarkPromptSettings } from "./lark-prompt-settings-form-model";
import { LarkCommandProcessingFields } from "./lark-command-processing-fields";
import { LarkPromptSettingsFields } from "./lark-prompt-settings-fields";
import { LarkReplyMentionField } from "./lark-reply-mention-field";
import { LarkCommandReplySignatureField } from "./lark-command-reply-signature-field";

export function larkCommandSaveDisabled(
  disabled: boolean,
  form: LarkCommandForm,
  supportsBash: boolean,
) {
  return disabled || (form.processingType === "bash" && !supportsBash);
}
export function LarkCommandSettingsFields(props: {
  serverId: string;
  form: LarkCommandForm;
  supportsBash: boolean;
  supportsPromptSettings: boolean;
  disabled: boolean;
  supported: boolean;
  fields: {
    processingType: (type: "ai" | "bash") => void;
    prompt: (value: string) => void;
    bashScript: (value: string) => void;
    promptSettings: (settings: LarkPromptSettings) => void;
    replySignature: (value: string) => void;
  };
  toggleReplyMention: () => void;
}) {
  const { form, fields, disabled } = props;
  return (
    <>
      <LarkCommandProcessingFields
        form={form}
        supportsBash={props.supportsBash}
        disabled={disabled}
        onTypeChange={fields.processingType}
        onPromptChange={fields.prompt}
        onBashScriptChange={fields.bashScript}
      />
      {props.supportsPromptSettings || props.supportsBash ? (
        <LarkPromptSettingsFields
          serverId={props.serverId}
          settings={form}
          onChange={fields.promptSettings}
          disabled={disabled}
          showPromptInputs={props.supportsPromptSettings && form.processingType === "ai"}
        />
      ) : null}
      {form.processingType === "ai" ? (
        <>
          <LarkReplyMentionField
            checked={form.replyMentionSender !== false}
            onToggle={props.toggleReplyMention}
            supported={props.supported}
            isSaving={disabled}
          />
          <LarkCommandReplySignatureField
            value={form.replySignature}
            onChange={fields.replySignature}
            disabled={disabled}
          />
        </>
      ) : null}
    </>
  );
}

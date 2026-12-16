import { LarkGroupMessageProcessorProcessingFields } from "./lark-group-message-processor-processing-fields";
import { useMemo } from "react";
import type { LarkCommandForm } from "./lark-command-form";

export function LarkCommandProcessingFields(props: {
  form: Pick<LarkCommandForm, "processingType" | "prompt" | "bashScript">;
  supportsBash: boolean;
  disabled?: boolean;
  onTypeChange: (type: LarkCommandForm["processingType"]) => void;
  onPromptChange: (value: string) => void;
  onBashScriptChange: (value: string) => void;
}) {
  const form = useMemo(() => ({ ...props.form, replyPrompt: props.form.prompt }), [props.form]);
  return (
    <LarkGroupMessageProcessorProcessingFields
      {...props}
      form={form}
      onReplyPromptChange={props.onPromptChange}
      promptLabel="自定义提示词"
      promptHint="与本次指令需求一起传给 Agent。"
      testIDPrefix="lark-command"
    />
  );
}

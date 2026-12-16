import { useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { settingsStyles } from "@/styles/settings";
import type { ProcessorForm } from "./lark-group-message-processor-form-model";

const processingOptions: SelectFieldOption<ProcessorForm["processingType"]>[] = [
  { id: "ai", value: "ai", label: "AI处理" },
  { id: "bash", value: "bash", label: "Bash处理" },
];
const aiOptions = processingOptions.filter((option) => option.value === "ai");
const bashExample = "message={{message}}\nprintf '%s\\n' \"$message\"";

export function LarkGroupMessageProcessorProcessingFields({
  form,
  supportsBash,
  disabled = false,
  onTypeChange,
  onReplyPromptChange,
  onBashScriptChange,
  promptLabel = "回答提示词",
  promptHint,
  testIDPrefix = "lark-group-processor",
}: {
  form: Pick<ProcessorForm, "processingType" | "replyPrompt" | "bashScript">;
  supportsBash: boolean;
  disabled?: boolean;
  onTypeChange: (type: ProcessorForm["processingType"]) => void;
  onReplyPromptChange: (value: string) => void;
  onBashScriptChange: (value: string) => void;
  promptLabel?: string;
  promptHint?: string;
  testIDPrefix?: string;
}) {
  const replyPromptAssist = useMemo<
    import("@/plugins/text-assist").HostTextAssistOptions | undefined
  >(
    () => ({
      mode: "prompt_optimize",
      label: promptLabel,
      context: {
        purpose: "Lark group message processor",
        variables: ["message", "context", "lark_invocation_context"],
      },
    }),
    [promptLabel],
  );
  return (
    <View style={styles.content}>
      <SelectField
        label="处理类型"
        value={form.processingType}
        selectedDisplay={
          processingOptions.find((option) => option.value === form.processingType) ?? null
        }
        options={supportsBash ? processingOptions : aiOptions}
        onChange={onTypeChange}
        placeholder="选择处理类型"
        emptyText="暂无处理类型"
        disabled={disabled}
        testID={`${testIDPrefix}-processing-type`}
      />
      {!supportsBash ? (
        <Text style={settingsStyles.rowHint}>更新宿主后可使用 Bash 处理</Text>
      ) : null}
      {form.processingType === "bash" ? (
        <Field
          label="Bash 脚本"
          hint="在所选 Project 目录执行。退出码 0 表示成功，非零表示失败；stdout/stderr 仅保存为任务日志。"
        >
          <FormTextInput
            value={form.bashScript}
            onChangeText={onBashScriptChange}
            accessibilityLabel="Bash 脚本"
            placeholder={bashExample}
            multiline
            monospace
            autoCapitalize="none"
            autoCorrect={false}
            editable={!disabled && supportsBash}
            testID={`${testIDPrefix}-bash-script`}
          />
          <Text style={settingsStyles.rowHint}>
            {"占位符作为字符串值使用，不要额外包裹引号；宿主会进行 shell 安全转义。例如："}
          </Text>
          <Text selectable style={settingsStyles.rowHint}>
            {bashExample}
          </Text>
        </Field>
      ) : (
        <Field label={promptLabel} hint={promptHint}>
          <FormTextInput
            value={form.replyPrompt}
            textAssist={replyPromptAssist}
            onChangeText={onReplyPromptChange}
            accessibilityLabel={promptLabel}
            multiline
            editable={!disabled}
            testID={`${testIDPrefix}-reply-prompt`}
          />
        </Field>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[3] },
}));

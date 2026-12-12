import { useMemo, useCallback, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkMessageRuleInput, LarkPromptVariable } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";
import { useHostFeature } from "@/runtime/host-features";
import type { LarkPromptSettings } from "./lark-prompt-settings-form-model";

const extractionOptions: SelectFieldOption<LarkPromptVariable["type"]>[] = [
  { id: "regex", value: "regex", label: "正则" },
  { id: "python", value: "python", label: "Python" },
];
const regexInputOptions = [
  { id: "message_text", value: "message_text", label: "消息正文（message_text）" },
  { id: "message.content", value: "message.content", label: "原始 message.content" },
  { id: "message.message_id", value: "message.message_id", label: "原始 message.message_id" },
  { id: "message.chat_id", value: "message.chat_id", label: "原始 message.chat_id" },
  { id: "other", value: "other", label: "其他路径" },
] satisfies SelectFieldOption<string>[];

function regexInputChoice(input?: LarkMessageRuleInput): string {
  if (!input || input.type === "message_text") return "message_text";
  const isRawPreset = ["message.content", "message.message_id", "message.chat_id"].includes(
    input.path,
  );
  return isRawPreset ? input.path : "other";
}

function RegexInputField({
  input,
  number,
  disabled,
  onChange,
}: {
  input?: LarkMessageRuleInput;
  number: number;
  disabled: boolean;
  onChange: (input: LarkMessageRuleInput) => void;
}) {
  const [customPath, setCustomPath] = useState(() => regexInputChoice(input) === "other");
  const choice = customPath ? "other" : regexInputChoice(input);
  const changeChoice = useCallback(
    (value: string) => {
      setCustomPath(value === "other");
      if (value === "message_text") {
        onChange({ type: "message_text" });
        return;
      }
      const currentPath = input?.type === "raw_message" ? input.path : "";
      onChange({ type: "raw_message", path: value === "other" ? currentPath : value });
    },
    [input, onChange],
  );
  const changePath = useCallback(
    (path: string) => onChange({ type: "raw_message", path }),
    [onChange],
  );
  return (
    <View style={styles.section}>
      <SelectField
        label={`正则取值原字段 ${number}`}
        value={choice}
        selectedDisplay={regexInputOptions.find((option) => option.value === choice) ?? null}
        options={regexInputOptions}
        onChange={changeChoice}
        placeholder="选择正则输入"
        emptyText="暂无正则输入"
        disabled={disabled}
      />
      {choice === "other" ? (
        <Field
          label={`字段路径 ${number}`}
          hint="支持 message.xxx、message_content.xxx 和 message_text。message.content 读取完整原始 content；message_content.text 解析 content JSON 后取字段；message_text 读取消息正文。嵌套 JSON 会自动解析。"
        >
          <FormTextInput
            value={input?.type === "raw_message" ? input.path : ""}
            onChangeText={changePath}
            placeholder="message.content、message_content.text 或 message_text"
            accessibilityLabel={`字段路径 ${number}`}
            editable={!disabled}
          />
        </Field>
      ) : null}
    </View>
  );
}

function PromptVariableFields({
  serverId,
  variable,
  index,
  disabled,
  onChange,
  onRemove,
}: {
  serverId: string;
  variable: LarkPromptVariable;
  index: number;
  disabled: boolean;
  onChange: (index: number, variable: LarkPromptVariable) => void;
  onRemove: (index: number) => void;
}) {
  const number = index + 1;
  const changeName = useCallback(
    (name: string) => onChange(index, { ...variable, name }),
    [index, onChange, variable],
  );
  const changeType = useCallback(
    (type: LarkPromptVariable["type"]) => {
      if (type === variable.type) return;
      const next: LarkPromptVariable =
        type === "regex"
          ? { name: variable.name, type, pattern: "" }
          : { name: variable.name, type, script: "result = message_text" };
      onChange(index, next);
    },
    [index, onChange, variable],
  );
  const changeInput = useCallback(
    (input: LarkMessageRuleInput) => {
      if (variable.type === "regex") onChange(index, { ...variable, input });
    },
    [index, onChange, variable],
  );
  const changePattern = useCallback(
    (pattern: string) => {
      if (variable.type === "regex") onChange(index, { ...variable, pattern });
    },
    [index, onChange, variable],
  );
  const changeScript = useCallback(
    (script: string) => {
      if (variable.type === "python") onChange(index, { ...variable, script });
    },
    [index, onChange, variable],
  );
  const remove = useCallback(() => onRemove(index), [index, onRemove]);
  const variableRegexAssist = useMemo<
    import("@/plugins/text-assist").HostTextAssistOptions | undefined
  >(
    () => ({
      serverId,
      mode: "regex_generate",
      label: `正则表达式 ${number}`,
      context: () => ({
        purpose: "Extract Lark prompt variable",
        variables: [variable.name],
        extra: JSON.stringify(
          ("input" in variable ? variable.input : undefined) ?? { type: "message_text" },
        ),
      }),
    }),
    [serverId, number, variable],
  );
  return (
    <View style={styles.variable}>
      <Field
        label={`变量名 ${number}`}
        hint="使用字母、数字或下划线，不能以数字开头，不能重复或覆盖内置变量。"
      >
        <FormTextInput
          value={variable.name}
          onChangeText={changeName}
          placeholder="例如：order_id"
          accessibilityLabel={`变量名 ${number}`}
          editable={!disabled}
        />
      </Field>
      <SelectField
        label={`提取方式 ${number}`}
        value={variable.type}
        selectedDisplay={extractionOptions.find((option) => option.value === variable.type) ?? null}
        options={extractionOptions}
        onChange={changeType}
        placeholder="选择提取方式"
        emptyText="暂无提取方式"
        disabled={disabled}
      />
      {variable.type === "regex" ? (
        <>
          <RegexInputField
            input={variable.input}
            number={number}
            disabled={disabled}
            onChange={changeInput}
          />
          <Field label={`正则表达式 ${number}`} hint="提取第一个捕获组，没有捕获组时使用完整匹配。">
            <FormTextInput
              value={variable.pattern}
              textAssist={variableRegexAssist}
              onChangeText={changePattern}
              placeholder="order=(\\w+)"
              accessibilityLabel={`正则表达式 ${number}`}
              monospace
              editable={!disabled}
            />
          </Field>
        </>
      ) : (
        <Field
          label={`Python 脚本 ${number}`}
          hint="可读取 message、message_content、message_text；result 必须是字符串。"
        >
          <FormTextInput
            value={variable.script}
            onChangeText={changeScript}
            placeholder="result = message_text"
            accessibilityLabel={`Python 脚本 ${number}`}
            multiline
            monospace
            editable={!disabled}
          />
        </Field>
      )}
      <Button
        size="sm"
        variant="ghost"
        onPress={remove}
        disabled={disabled}
        accessibilityLabel={`删除提示词变量 ${number}`}
      >
        删除提示词变量
      </Button>
    </View>
  );
}

export function LarkPromptSettingsFields({
  serverId,
  settings,
  onChange,
  disabled = false,
  showPromptInputs = true,
}: {
  serverId: string;
  settings: LarkPromptSettings;
  onChange: (settings: LarkPromptSettings) => void;
  disabled?: boolean;
  showPromptInputs?: boolean;
}) {
  const supported = useHostFeature(serverId, "larkPromptSettings");
  const nextRowId = useRef(settings.promptVariables.length);
  const [rowIds, setRowIds] = useState(() => settings.promptVariables.map((_, index) => index));
  const addVariable = useCallback(() => {
    const id = nextRowId.current++;
    setRowIds((current) => [...current, id]);
    onChange({
      ...settings,
      promptVariables: [...settings.promptVariables, { name: "", type: "regex", pattern: "" }],
    });
  }, [onChange, settings]);
  const removeVariable = useCallback(
    (index: number) => {
      setRowIds((current) => current.filter((_, rowIndex) => rowIndex !== index));
      onChange({
        ...settings,
        promptVariables: settings.promptVariables.filter((_, rowIndex) => rowIndex !== index),
      });
    },
    [onChange, settings],
  );
  const changeVariable = useCallback(
    (index: number, variable: LarkPromptVariable) => {
      onChange({
        ...settings,
        promptVariables: settings.promptVariables.map((current, rowIndex) =>
          rowIndex === index ? variable : current,
        ),
      });
    },
    [onChange, settings],
  );
  const changeIncludeCurrentMessage = useCallback(
    (includeCurrentMessage: boolean) => onChange({ ...settings, includeCurrentMessage }),
    [onChange, settings],
  );
  const changeIncludeInvocationContext = useCallback(
    (includeInvocationContext: boolean) => onChange({ ...settings, includeInvocationContext }),
    [onChange, settings],
  );
  if (!supported) {
    return <Text style={settingsStyles.rowHint}>更新宿主后可配置提示词开关和自定义变量</Text>;
  }
  return (
    <View style={styles.section} testID="lark-prompt-settings">
      {showPromptInputs ? (
        <>
          <View style={styles.switchRow}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>携带当前消息</Text>
              <Text style={settingsStyles.rowHint}>
                附加当前消息及其话题/引用历史；关闭后仍可显式使用提示词变量。
              </Text>
            </View>
            <Switch
              value={settings.includeCurrentMessage}
              onValueChange={changeIncludeCurrentMessage}
              accessibilityLabel="携带当前消息"
              disabled={disabled}
            />
          </View>
          <View style={styles.switchRow}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>携带 lark_invocation_context</Text>
              <Text style={settingsStyles.rowHint}>
                附加本次调用的来源和回复场景，与当前消息开关独立。
              </Text>
            </View>
            <Switch
              value={settings.includeInvocationContext}
              onValueChange={changeIncludeInvocationContext}
              accessibilityLabel="携带 lark_invocation_context"
              disabled={disabled}
            />
          </View>
          <Text style={settingsStyles.rowHint}>
            {
              "不自动附加周边历史消息；仅在提示词中显式使用 {{context}} 时补充前后文消息，不添加旧上下文标签。"
            }
          </Text>
        </>
      ) : null}
      <Text style={settingsStyles.rowTitle}>提示词变量</Text>
      <Text style={settingsStyles.rowHint}>
        {"在回答提示词或 Bash 脚本中使用 {{name}} 引用变量。Python 必须将字符串赋给 result。"}
      </Text>
      {settings.promptVariables.map((variable, index) => (
        <PromptVariableFields
          key={rowIds[index]}
          serverId={serverId}
          variable={variable}
          index={index}
          disabled={disabled}
          onChange={changeVariable}
          onRemove={removeVariable}
        />
      ))}
      <Button
        size="sm"
        variant="outline"
        onPress={addVariable}
        disabled={disabled || settings.promptVariables.length >= 50}
      >
        添加提示词变量
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[3] },
  variable: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    backgroundColor: theme.colors.surface0,
    borderRadius: theme.borderRadius.lg,
  },
  switchRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing[3] },
}));

/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Bounded button rows dispatch editor intents. */
import { Text, View } from "react-native";
import { useState } from "react";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import {
  resolveLarkAnswerCardActions,
  type LarkAnswerCardAction,
} from "@getpaseo/protocol/channel/lark/answer-card-actions";
import {
  addAnswerCardAction,
  answerCardActionErrors,
  moveAnswerCardAction,
} from "./lark-answer-card-actions-model";

const options = [
  { id: "positive", value: "positive", label: "满意评价" },
  { id: "progress", value: "progress", label: "基本有帮助评价" },
  { id: "negative", value: "negative", label: "不满意评价" },
  { id: "link", value: "link", label: "外部链接" },
  { id: "voice-generate", value: "voice-generate", label: "生成朗读摘要" },
  { id: "voice-query", value: "voice-query", label: "查询语音状态" },
  { id: "voice-cancel", value: "voice-cancel", label: "取消语音任务" },
];

function optionValueFor(action: LarkAnswerCardAction): string {
  if (action.type === "link") return "link";
  if (action.type === "voice") return `voice-${action.operation}`;
  return action.rating;
}

function actionForOption(action: LarkAnswerCardAction, option: string): LarkAnswerCardAction {
  if (option === "link") {
    return {
      id: action.id,
      label: action.label,
      type: "link",
      url: action.type === "link" ? action.url : "",
    };
  }
  if (option.startsWith("voice-")) {
    return {
      id: action.id,
      label: action.label,
      type: "voice",
      operation: option.slice("voice-".length) as "generate" | "query" | "cancel",
    };
  }
  return {
    id: action.id,
    label: action.label,
    type: "rating",
    rating: option as "positive" | "progress" | "negative",
  };
}

export function LarkAnswerCardActionsField({
  value,
  onChange,
  supported,
  disabled = false,
  allowVoice = true,
}: {
  value: LarkAnswerCardAction[];
  onChange: (actions: LarkAnswerCardAction[]) => void;
  supported: boolean;
  disabled?: boolean;
  allowVoice?: boolean;
}) {
  const locked = disabled || !supported;
  const visibleOptions = allowVoice
    ? options
    : options.filter((option) => !option.value.startsWith("voice-"));
  const [resetRevision, setResetRevision] = useState(0);
  const restore = () => {
    setResetRevision((revision) => revision + 1);
    const defaults = resolveLarkAnswerCardActions();
    onChange(allowVoice ? defaults : defaults.filter((action) => action.type !== "voice"));
  };
  const errors = answerCardActionErrors(value);
  const update = (index: number, action: LarkAnswerCardAction) =>
    onChange(value.map((a, i) => (i === index ? action : a)));
  const add = (type: "rating" | "link" | "voice") =>
    onChange(
      addAnswerCardAction(
        value,
        type,
        `action-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      ),
    );
  return (
    <View style={settingsStyles.card}>
      <Text style={settingsStyles.rowTitle}>回答按钮（{value.length}/12）</Text>
      <Text style={settingsStyles.rowHint}>
        每行最多三个。外部链接直接打开，不提交评价；任务默认沿用发送机器人，也可独立定制。
      </Text>
      {!supported ? (
        <Text style={settingsStyles.rowHint}>请更新主机端后自定义回答按钮。</Text>
      ) : null}
      {value.map((action, index) => (
        <View key={action.id} style={styles.item}>
          <Field label={`按钮 ${index + 1} 名称`} error={errors[index]}>
            <FormTextInput
              initialValue={action.label}
              resetKey={resetRevision}
              onChangeText={(label) => update(index, { ...action, label })}
              accessibilityLabel={`按钮 ${index + 1} 名称`}
              editable={!locked}
            />
          </Field>
          <Text style={settingsStyles.rowHint}>动作</Text>
          <View style={styles.actions}>
            {visibleOptions.map((option) => {
              const selected = optionValueFor(action);
              return (
                <Button
                  key={option.id}
                  size="sm"
                  disabled={locked}
                  variant={selected === option.value ? "default" : "outline"}
                  accessibilityLabel={`按钮 ${index + 1} 动作 ${option.label}`}
                  onPress={() => update(index, actionForOption(action, option.value))}
                >
                  {option.label}
                </Button>
              );
            })}
          </View>
          {!allowVoice && action.type === "voice" ? (
            <Text style={settingsStyles.rowHint}>
              定时通知不支持语音按钮，请改为其他动作或删除。
            </Text>
          ) : null}
          {action.type === "link" ? (
            <Field label={`按钮 ${index + 1} 链接`}>
              <FormTextInput
                initialValue={action.url}
                onChangeText={(url) => update(index, { ...action, url })}
                accessibilityLabel={`按钮 ${index + 1} 链接`}
                placeholder="https://example.com"
                autoCapitalize="none"
                editable={!locked}
              />
            </Field>
          ) : null}
          <View style={styles.actions}>
            <Button
              size="sm"
              variant="outline"
              accessibilityLabel={`上移按钮 ${index + 1}`}
              disabled={locked || index === 0}
              onPress={() => onChange(moveAnswerCardAction(value, index, -1))}
            >
              上移
            </Button>
            <Button
              size="sm"
              variant="outline"
              accessibilityLabel={`下移按钮 ${index + 1}`}
              disabled={locked || index === value.length - 1}
              onPress={() => onChange(moveAnswerCardAction(value, index, 1))}
            >
              下移
            </Button>
            <Button
              size="sm"
              variant="ghost"
              accessibilityLabel={`删除按钮 ${index + 1}`}
              disabled={locked}
              onPress={() => onChange(value.filter((_, i) => i !== index))}
            >
              删除
            </Button>
          </View>
        </View>
      ))}
      {value.length === 0 ? (
        <Text style={settingsStyles.rowHint}>未配置按钮，将使用普通消息回答。</Text>
      ) : null}
      <View style={styles.actions}>
        <Button
          size="sm"
          variant="outline"
          disabled={
            locked || value.length >= 12 || value.filter((a) => a.type === "rating").length === 3
          }
          onPress={() => add("rating")}
        >
          添加评价
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={locked || value.length >= 12}
          onPress={() => add("link")}
        >
          添加外部链接
        </Button>
        {allowVoice ? (
          <Button
            size="sm"
            variant="outline"
            disabled={
              locked || value.length >= 12 || value.filter((a) => a.type === "voice").length === 3
            }
            onPress={() => add("voice")}
          >
            添加语音
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" disabled={locked} onPress={restore}>
          恢复默认
        </Button>
        <Button size="sm" variant="ghost" disabled={locked} onPress={() => onChange([])}>
          清空按钮
        </Button>
      </View>
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  item: { gap: theme.spacing[2], paddingVertical: theme.spacing[2] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
}));

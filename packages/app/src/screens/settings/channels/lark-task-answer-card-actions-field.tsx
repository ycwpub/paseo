/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Bounded task editor intents. */
import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import { LarkAnswerCardActionsField } from "./lark-answer-card-actions-field";
import { customTaskAnswerCardActions } from "./lark-task-answer-card-actions-model";
import type { LarkAnswerCardAction } from "@getpaseo/protocol/channel/lark/answer-card-actions";

export function LarkTaskAnswerCardActionsField({
  value,
  sendingBot,
  botActions,
  onChange,
  supported,
  disabled = false,
  personal = false,
  bash = false,
  evaluationPolicy,
  evaluationEnabled = evaluationPolicy?.answerEvaluationEnabled === true,
  allowVoice = true,
}: {
  value?: LarkAnswerCardAction[] | null;
  sendingBot?: { answerCardActions?: LarkAnswerCardAction[] } | null;
  botActions?: LarkAnswerCardAction[];
  onChange(actions: LarkAnswerCardAction[] | null): void;
  supported: boolean;
  disabled?: boolean;
  personal?: boolean;
  bash?: boolean;
  evaluationEnabled?: boolean;
  evaluationPolicy?: { answerEvaluationEnabled?: boolean } | null;
  allowVoice?: boolean;
}) {
  const [draft, setDraft] = useState<LarkAnswerCardAction[] | null>(value ?? null);
  const locked = disabled || !supported || personal || bash;
  const inheritedActions = botActions ?? sendingBot?.answerCardActions;
  const effective = customTaskAnswerCardActions(value, inheritedActions);
  const custom = value != null;
  const change = (actions: LarkAnswerCardAction[]) => {
    setDraft(actions);
    onChange(actions);
  };
  return (
    <View style={styles.container} testID="lark-task-answer-card-actions">
      <Text style={settingsStyles.rowTitle}>任务回答按钮</Text>
      <View style={styles.actions}>
        <Button
          size="sm"
          variant={!custom ? "default" : "outline"}
          disabled={locked}
          onPress={() => {
            if (value != null) setDraft(value);
            onChange(null);
          }}
        >
          沿用发送机器人
        </Button>
        <Button
          size="sm"
          variant={custom ? "default" : "outline"}
          disabled={locked}
          onPress={() => change(customTaskAnswerCardActions(draft, inheritedActions))}
        >
          本任务自定义
        </Button>
      </View>
      <Text style={settingsStyles.rowHint}>
        {custom ? "本任务独立配置" : "沿用发送机器人"}：
        {effective.length
          ? effective.map((action) => action.label).join(" · ")
          : "无按钮，使用普通消息"}
      </Text>
      <TaskAnswerCardHints
        supported={supported}
        personal={personal}
        bash={bash}
        evaluationEnabled={evaluationEnabled}
        allowVoice={allowVoice}
      />
      {custom ? (
        <LarkAnswerCardActionsField
          value={value}
          onChange={change}
          supported={supported}
          disabled={locked}
          allowVoice={allowVoice}
        />
      ) : null}
    </View>
  );
}

function TaskAnswerCardHints({
  supported,
  personal,
  bash,
  evaluationEnabled,
  allowVoice,
}: {
  supported: boolean;
  personal: boolean;
  bash: boolean;
  evaluationEnabled: boolean;
  allowVoice: boolean;
}) {
  return (
    <>
      {!supported ? (
        <Text style={settingsStyles.rowHint}>请更新主机端后自定义任务回答按钮。</Text>
      ) : null}
      {personal ? (
        <Text style={settingsStyles.rowHint}>
          用户身份回答使用普通消息，不支持机器人交互卡片；按钮草稿保留。
        </Text>
      ) : null}
      {bash ? (
        <Text style={settingsStyles.rowHint}>
          Bash 输出保存为日志，不应用自动回答按钮；AI 按钮草稿保留。
        </Text>
      ) : null}
      {!personal && !bash && !evaluationEnabled ? (
        <Text style={settingsStyles.rowHint}>
          开启回答评价卡片后，非空按钮列表才会用于最终回答。
        </Text>
      ) : null}
      {!allowVoice ? (
        <Text style={settingsStyles.rowHint}>
          定时结果通知仅支持评价和外部链接按钮；已有语音按钮不会发送。
        </Text>
      ) : null}
    </>
  );
}
const styles = StyleSheet.create((theme) => ({
  container: { gap: theme.spacing[3] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
}));

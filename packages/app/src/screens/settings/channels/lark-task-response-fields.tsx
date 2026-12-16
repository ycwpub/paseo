import type { ReactNode } from "react";
import { LarkTaskAnswerEvaluationField } from "./lark-task-answer-evaluation-field";
import { LarkBotAnswerEvaluationToggle } from "./lark-bot-answer-evaluation-toggle";
import { LarkVoiceMessageField } from "./lark-voice-message-field";
import { LarkReplyMentionField } from "./lark-reply-mention-field";

export function LarkTaskResponseFields({
  evaluationEnabled,
  onEvaluationToggle,
  evaluationSupported = true,
  mentionEnabled,
  onMentionToggle,
  mentionSupported = true,
  voiceEnabled,
  onVoiceToggle,
  voiceSupported = true,
  disabled,
  bot = false,
  children,
}: {
  evaluationEnabled?: boolean;
  onEvaluationToggle?: () => void;
  evaluationSupported?: boolean;
  mentionEnabled?: boolean;
  onMentionToggle?: () => void;
  mentionSupported?: boolean;
  voiceEnabled: boolean;
  onVoiceToggle: () => void;
  voiceSupported?: boolean;
  disabled: boolean;
  bot?: boolean;
  children?: ReactNode;
}) {
  let evaluationField: ReactNode = null;
  if (onEvaluationToggle) {
    evaluationField = bot ? (
      <LarkBotAnswerEvaluationToggle
        enabled={evaluationEnabled === true}
        onChange={onEvaluationToggle}
        supported={evaluationSupported}
        disabled={disabled}
      />
    ) : (
      <LarkTaskAnswerEvaluationField
        checked={evaluationEnabled === true}
        onToggle={onEvaluationToggle}
        supported={evaluationSupported}
        isSaving={disabled}
      />
    );
  }
  return (
    <>
      {evaluationField}
      {children}
      {onMentionToggle ? (
        <LarkReplyMentionField
          checked={mentionEnabled === true}
          onToggle={onMentionToggle}
          supported={mentionSupported}
          bot={bot}
          isSaving={disabled}
        />
      ) : null}
      <LarkVoiceMessageField
        checked={voiceEnabled}
        onToggle={onVoiceToggle}
        supported={voiceSupported}
        bot={bot}
        isSaving={disabled}
      />
    </>
  );
}

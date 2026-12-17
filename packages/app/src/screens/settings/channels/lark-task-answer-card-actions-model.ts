import {
  parseLarkAnswerCardActions,
  resolveLarkAnswerCardActions,
  type LarkAnswerCardAction,
} from "@getpaseo/protocol/channel/lark/answer-card-actions";
import type { LarkTaskIdentity } from "@getpaseo/protocol/channel/lark/task-identity";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";

export function taskAnswerCardBot(bots: readonly LarkChannelBotStatus[], reply: LarkTaskIdentity) {
  return bots.find((bot) => reply.type === "bot" && bot.id === reply.botId);
}

export function taskAnswerCardActionsInput(
  actions: LarkAnswerCardAction[] | null | undefined,
  supported = true,
) {
  if (!supported) {
    if (actions != null) throw new Error("请更新主机端后保存任务回答按钮。");
    return {};
  }
  return { answerCardActions: actions == null ? null : parseLarkAnswerCardActions(actions) };
}

export function customTaskAnswerCardActions(
  actions: LarkAnswerCardAction[] | null | undefined,
  botActions?: LarkAnswerCardAction[],
) {
  const selected = actions ?? botActions;
  // Editing may temporarily contain an empty URL or label. Validate on save;
  // preview/copy must retain that draft rather than throw during rendering.
  return selected == null ? resolveLarkAnswerCardActions() : structuredClone(selected);
}

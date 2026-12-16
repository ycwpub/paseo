import {
  LarkAnswerCardActionSchema,
  type LarkAnswerCardAction,
} from "@getpaseo/protocol/channel/lark/answer-card-actions";

export function answerCardActionErrors(
  actions: readonly LarkAnswerCardAction[],
): (string | null)[] {
  const ids = new Set<string>();
  const ratings = new Set<string>();
  const operations = new Set<string>();
  return actions.map((action) => {
    let error: string | null = null;
    if (!LarkAnswerCardActionSchema.safeParse(action).success)
      error =
        action.type === "link"
          ? "填写名称（最多 80 字）和有效的 HTTP/HTTPS 链接。"
          : "填写按钮名称（最多 80 字）。";
    if (ids.has(action.id)) error = "按钮 ID 不能重复。";
    if (action.type === "rating" && ratings.has(action.rating)) error = "同一种评价只能配置一次。";
    if (action.type === "voice" && operations.has(action.operation))
      error = "同一种语音操作只能配置一次。";
    if (actions.length > 12) error = "最多配置 12 个按钮。";
    ids.add(action.id);
    if (action.type === "rating") ratings.add(action.rating);
    if (action.type === "voice") operations.add(action.operation);
    return error;
  });
}

export function canSaveAnswerCardActions(
  supported: boolean,
  actions: readonly LarkAnswerCardAction[],
): boolean {
  return !supported || !answerCardActionErrors(actions).some(Boolean);
}

export function isAnswerCardSaveDisabled(
  locked: boolean,
  supported: boolean,
  actions: readonly LarkAnswerCardAction[],
): boolean {
  return locked || !canSaveAnswerCardActions(supported, actions);
}

export function addAnswerCardAction(
  actions: readonly LarkAnswerCardAction[],
  type: "rating" | "link" | "voice",
  id: string,
): LarkAnswerCardAction[] {
  if (actions.length >= 12) return [...actions];
  if (type === "link") return [...actions, { id, type, label: "外部链接", url: "" }];
  if (type === "voice") {
    const operation = (["generate", "query", "cancel"] as const).find(
      (value) => !actions.some((a) => a.type === "voice" && a.operation === value),
    );
    if (!operation) return [...actions];
    const labels = { generate: "生成朗读摘要", query: "查询语音状态", cancel: "取消语音任务" };
    return [...actions, { id, type, operation, label: labels[operation] }];
  }
  const rating = (["positive", "progress", "negative"] as const).find(
    (value) => !actions.some((a) => a.type === "rating" && a.rating === value),
  );
  if (!rating) return [...actions];
  const labels = { positive: "满意", progress: "基本有帮助", negative: "不满意" };
  return [...actions, { id, type, rating, label: labels[rating] }];
}

export function moveAnswerCardAction(
  actions: readonly LarkAnswerCardAction[],
  index: number,
  direction: -1 | 1,
): LarkAnswerCardAction[] {
  const next = [...actions];
  const target = index + direction;
  if (index < 0 || target < 0 || index >= next.length || target >= next.length) return next;
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

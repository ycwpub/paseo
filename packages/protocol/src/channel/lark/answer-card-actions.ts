import { z } from "zod";

const fields = {
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9_-]+$/),
  label: z.string().min(1).max(80).regex(/\S/),
};
export const LarkAnswerCardActionSchema = z.discriminatedUnion("type", [
  z.object({
    ...fields,
    type: z.literal("rating"),
    rating: z.enum(["positive", "progress", "negative"]),
  }),
  z.object({
    ...fields,
    type: z.literal("link"),
    url: z
      .string()
      .max(2048)
      .url()
      .regex(/^https?:\/\//i),
  }),
  z.object({
    ...fields,
    type: z.literal("voice"),
    operation: z.enum(["generate", "query", "cancel"]),
  }),
]);
export const LarkAnswerCardActionsSchema = z.array(LarkAnswerCardActionSchema).max(12);
export type LarkAnswerCardAction = z.infer<typeof LarkAnswerCardActionSchema>;

/** Semantic validation stays outside generated wire schemas. */
export function parseLarkAnswerCardActions(value: unknown): LarkAnswerCardAction[] {
  const actions = LarkAnswerCardActionsSchema.parse(value);
  const ids = new Set<string>();
  const ratings = new Set<string>();
  const operations = new Set<string>();
  for (const action of actions) {
    if (ids.has(action.id)) throw new Error("按钮 ID 不能重复");
    ids.add(action.id);
    if (action.type === "rating") {
      if (ratings.has(action.rating)) throw new Error("同一种评价只能配置一次");
      ratings.add(action.rating);
    }
    if (action.type === "voice") {
      if (operations.has(action.operation)) throw new Error("同一种语音操作只能配置一次");
      operations.add(action.operation);
    }
  }
  return actions;
}

export function resolveLarkAnswerCardActions(
  actions?: readonly LarkAnswerCardAction[],
): LarkAnswerCardAction[] {
  if (actions !== undefined) return parseLarkAnswerCardActions(actions);
  return [
    { id: "positive", type: "rating", rating: "positive", label: "满意" },
    { id: "progress", type: "rating", rating: "progress", label: "基本有帮助" },
    { id: "negative", type: "rating", rating: "negative", label: "不满意" },
    { id: "voice-generate", type: "voice", operation: "generate", label: "生成朗读摘要" },
    { id: "voice-query", type: "voice", operation: "query", label: "查询语音状态" },
    { id: "voice-cancel", type: "voice", operation: "cancel", label: "取消语音任务" },
  ];
}

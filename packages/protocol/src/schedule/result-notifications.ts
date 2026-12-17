import { z } from "zod";
import {
  LarkAnswerCardActionsSchema,
  parseLarkAnswerCardActions,
} from "../channel/lark/answer-card-actions.js";

export const ScheduleNotificationDestinationSchema = z.discriminatedUnion("channel", [
  z.object({
    channel: z.literal("lark"),
    identity: z.discriminatedUnion("type", [
      z.object({ type: z.literal("user"), accountId: z.string().min(1) }),
      z.object({ type: z.literal("bot"), botId: z.string().min(1) }),
    ]),
    chatId: z.string().trim().min(1),
    label: z.string().optional(),
  }),
  z.object({
    channel: z.literal("wecom"),
    botId: z.string().min(1),
    chatId: z.string().trim().min(1),
    label: z.string().optional(),
  }),
]);
export type ScheduleNotificationDestination = z.infer<typeof ScheduleNotificationDestinationSchema>;

export const ScheduleResultNotificationSchema = z.object({
  destination: ScheduleNotificationDestinationSchema,
  condition: z.enum(["always", "matches", "does-not-match"]),
  pattern: z.string().max(2000).optional(),
  flags: z.string().max(4).optional(),
  content: z.enum(["result", "match", "template"]),
  template: z.string().max(20000).optional(),
  // COMPAT(scheduleNotificationCards): omitted/null inherits the sending bot's
  // answer evaluation and button settings; [] disables buttons explicitly.
  answerEvaluationEnabled: z.boolean().nullable().optional(),
  answerCardActions: LarkAnswerCardActionsSchema.nullable().optional(),
});
export type ScheduleResultNotification = z.infer<typeof ScheduleResultNotificationSchema>;

export const ScheduleNotificationReceiptSchema = z.object({
  status: z.enum(["sending", "sent", "skipped", "failed", "unknown"]),
  destination: ScheduleNotificationDestinationSchema,
  text: z.string(),
  reason: z.string().nullable(),
  attemptedAt: z.string(),
  completedAt: z.string().nullable(),
  messageId: z.string().nullable(),
});
export type ScheduleNotificationReceipt = z.infer<typeof ScheduleNotificationReceiptSchema>;

export interface ScheduleNotificationContext {
  taskName: string;
  result: string;
  status: "succeeded" | "failed";
  error: string;
}

export const ScheduleNotificationEvaluationSchema = z.object({
  shouldNotify: z.boolean(),
  text: z.string(),
  reason: z.string().nullable(),
  match: z.string(),
  captures: z.array(z.string()),
  groups: z.record(z.string(), z.string()),
});
export type ScheduleNotificationEvaluation = z.infer<typeof ScheduleNotificationEvaluationSchema>;

export function validateScheduleNotification(config: ScheduleResultNotification): void {
  const parsed = ScheduleResultNotificationSchema.parse(config);
  if (parsed.answerCardActions != null) parseLarkAnswerCardActions(parsed.answerCardActions);
  const flags = config.flags ?? "";
  if (!/^[imsu]*$/.test(flags) || new Set(flags).size !== flags.length) {
    throw new Error("正则标志仅支持 i、m、s、u，且不可重复");
  }
  if ((config.condition !== "always" || config.content === "match") && !config.pattern) {
    throw new Error("请填写正则表达式");
  }
  try {
    void new RegExp(config.pattern ?? "", flags);
  } catch {
    throw new Error("正则表达式无效");
  }
  if (config.content === "template") {
    if (!config.template?.trim()) throw new Error("请填写通知模板");
    for (const token of config.template.matchAll(/\$\{([^}]*)\}/g)) {
      if (
        !/^(taskName|result|status|error|match|[1-9]\d*|groups\.[A-Za-z_$][\w$]*)$/.test(token[1])
      ) {
        throw new Error(`未知模板变量：${token[1]}`);
      }
    }
  }
}

// Self-contained so the server can run this deterministic calculation in a bounded worker.
export function computeScheduleNotification(
  config: ScheduleResultNotification,
  context: ScheduleNotificationContext,
): ScheduleNotificationEvaluation {
  const match = config.pattern
    ? new RegExp(config.pattern, config.flags ?? "").exec(context.result)
    : null;
  const captures = match?.slice(1).map((value) => value ?? "") ?? [];
  const groups = Object.fromEntries(
    Object.entries(match?.groups ?? {}).map(([key, value]) => [key, value ?? ""]),
  );
  const matchedText = match?.[0] ?? "";
  const meetsCondition =
    config.condition === "always" ||
    (config.condition === "matches" ? match !== null : match === null);
  const variables: Record<string, string> = { ...context, match: matchedText };
  let text = context.result;
  if (config.content === "match") text = matchedText;
  if (config.content === "template") {
    text = (config.template ?? "").replace(/\$\{([^}]*)\}/g, (_, name: string) => {
      if (/^[1-9]\d*$/.test(name)) return captures[Number(name) - 1] ?? "";
      if (name.startsWith("groups.")) return groups[name.slice(7)] ?? "";
      return variables[name] ?? "";
    });
  }
  const shouldNotify = meetsCondition && text.trim().length > 0;
  let reason: string | null = null;
  if (!meetsCondition) reason = "最终结果未满足通知条件";
  else if (!text.trim()) reason = "通知内容为空";
  return {
    shouldNotify,
    text,
    reason,
    match: matchedText,
    captures,
    groups,
  };
}

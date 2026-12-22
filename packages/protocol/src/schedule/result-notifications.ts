import { z } from "zod";
import {
  LarkAnswerCardActionsSchema,
  parseLarkAnswerCardActions,
} from "../channel/lark/answer-card-actions.js";

export const ScheduleNotificationMentionSchema = z.object({
  id: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(100),
});
export type ScheduleNotificationMention = z.infer<typeof ScheduleNotificationMentionSchema>;

// COMPAT(scheduleNotificationTargets): added in v0.19.2; optional target metadata.
const ScheduleNotificationTargetOptionsShape = {
  chatType: z.enum(["private", "group"]).optional(),
  mentions: z.array(ScheduleNotificationMentionSchema).max(50).optional(),
};

export const ScheduleNotificationDestinationSchema = z.discriminatedUnion("channel", [
  z.object({
    channel: z.literal("lark"),
    identity: z.discriminatedUnion("type", [
      z.object({ type: z.literal("user"), accountId: z.string().min(1) }),
      z.object({ type: z.literal("bot"), botId: z.string().min(1) }),
    ]),
    chatId: z.string().trim().min(1),
    label: z.string().optional(),
    ...ScheduleNotificationTargetOptionsShape,
  }),
  z.object({
    channel: z.literal("wecom"),
    botId: z.string().min(1),
    chatId: z.string().trim().min(1),
    label: z.string().optional(),
    ...ScheduleNotificationTargetOptionsShape,
  }),
]);
export type ScheduleNotificationDestination = z.infer<typeof ScheduleNotificationDestinationSchema>;

export const ScheduleResultNotificationSchema = z.object({
  destination: ScheduleNotificationDestinationSchema,
  // COMPAT(scheduleNotificationTargets): omitted means the single destination above.
  targets: z.array(ScheduleNotificationDestinationSchema).min(1).max(20).optional(),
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

export const ScheduleNotificationTargetReceiptSchema = z.object({
  destination: ScheduleNotificationDestinationSchema,
  status: z.enum(["sending", "sent", "skipped", "failed", "unknown"]),
  reason: z.string().nullable(),
  messageId: z.string().nullable(),
});
export type ScheduleNotificationTargetReceipt = z.infer<
  typeof ScheduleNotificationTargetReceiptSchema
>;

export const ScheduleNotificationReceiptSchema = z.object({
  status: z.enum(["sending", "sent", "skipped", "failed", "unknown"]),
  destination: ScheduleNotificationDestinationSchema,
  // COMPAT(scheduleNotificationTargets): added in v0.19.2; legacy receipts use destination only.
  targets: z.array(ScheduleNotificationTargetReceiptSchema).optional(),
  text: z.string(),
  reason: z.string().nullable(),
  attemptedAt: z.string(),
  completedAt: z.string().nullable(),
  messageId: z.string().nullable(),
});
export type ScheduleNotificationReceipt = z.infer<typeof ScheduleNotificationReceiptSchema>;

export function scheduleNotificationTargets(config: {
  destination: ScheduleNotificationDestination;
  targets?: ScheduleNotificationDestination[];
}): ScheduleNotificationDestination[] {
  return config.targets?.length ? config.targets : [config.destination];
}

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

function destinationIdentityKey(destination: ScheduleNotificationDestination): string {
  if (destination.channel === "wecom") return `wecom:${destination.botId}`;
  if (destination.identity.type === "user") {
    return `lark:user:${destination.identity.accountId}`;
  }
  return `lark:bot:${destination.identity.botId}`;
}

function destinationKey(destination: ScheduleNotificationDestination): string {
  return `${destinationIdentityKey(destination)}:${destination.chatId}`;
}

function validateScheduleNotificationTarget(destination: ScheduleNotificationDestination): void {
  const mentions = destination.mentions ?? [];
  if (destination.chatType === "private" && mentions.length > 0) {
    throw new Error("私聊通知方不能 @ 用户");
  }
  if (destination.chatType !== "group" && mentions.length > 0) {
    throw new Error("只有群聊通知方可以 @ 用户");
  }
  if (destination.channel === "wecom") {
    if (mentions.length > 0) throw new Error("企业微信暂不支持 @ 用户");
    return;
  }
  if (destination.identity.type === "user") {
    if (!/^\d+$/u.test(destination.chatId)) {
      throw new Error(
        destination.chatType === "private"
          ? "飞书用户身份私聊请选择用户"
          : "飞书用户身份请选择接收对象",
      );
    }
    if (mentions.some((mention) => !/^\d+$/u.test(mention.id))) {
      throw new Error("飞书用户身份 @ 用户需选择个人目录中的数字用户 ID");
    }
    return;
  }
  if (destination.chatType === "private" && !destination.chatId.startsWith("ou_")) {
    throw new Error("飞书机器人私聊请选择用户或填写 ou_ 开头的 open_id");
  }
  if (destination.chatType === "group" && !destination.chatId.startsWith("oc_")) {
    throw new Error("飞书机器人使用 oc_ 开头的 chat_id");
  }
  if (mentions.some((mention) => !mention.id.startsWith("ou_"))) {
    throw new Error("飞书机器人 @ 用户需为 ou_ 开头的 open_id");
  }
}

function validateScheduleNotificationTargets(parsed: ScheduleResultNotification): void {
  const targets = scheduleNotificationTargets(parsed);
  if (
    targets.some((target) => destinationIdentityKey(target) !== destinationIdentityKey(targets[0]!))
  ) {
    throw new Error("所有通知方必须使用同一发送身份");
  }
  if (parsed.targets?.length) {
    if (destinationKey(parsed.targets[0]!) !== destinationKey(parsed.destination)) {
      throw new Error("通知方列表第一项必须与默认接收对象一致");
    }
    const keys = new Set<string>();
    for (const target of targets) {
      const key = destinationKey(target);
      if (keys.has(key)) throw new Error("通知方不能重复");
      keys.add(key);
    }
  }
  for (const target of targets) validateScheduleNotificationTarget(target);
}

function validateNotificationTemplate(template: string | undefined): void {
  if (!template?.trim()) throw new Error("请填写通知模板");
  for (const token of template.matchAll(/\$\{([^}]*)\}/g)) {
    if (
      !/^(taskName|result|status|error|match|[1-9]\d*|groups\.[A-Za-z_$][\w$]*)$/.test(token[1])
    ) {
      throw new Error(`未知模板变量：${token[1]}`);
    }
  }
}

export function validateScheduleNotification(config: ScheduleResultNotification): void {
  const parsed = ScheduleResultNotificationSchema.parse(config);
  if (parsed.answerCardActions != null) parseLarkAnswerCardActions(parsed.answerCardActions);
  validateScheduleNotificationTargets(parsed);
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
  if (config.content === "template") validateNotificationTemplate(config.template);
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

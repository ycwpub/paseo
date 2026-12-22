import {
  scheduleNotificationTargets,
  validateScheduleNotification,
  type ScheduleNotificationDestination,
  type ScheduleNotificationMention,
  type ScheduleResultNotification,
} from "@getpaseo/protocol/schedule/result-notifications";
import type { LarkAnswerCardAction } from "@getpaseo/protocol/channel/lark/answer-card-actions";

export type ScheduleNotificationChatType = "private" | "group";

export interface ScheduleNotificationTargetDraft {
  id: string;
  chatType: ScheduleNotificationChatType;
  chatId: string;
  label: string;
  mentions: ScheduleNotificationMention[];
}

export interface ScheduleNotificationDraft {
  channel: "none" | "lark-user" | "lark-bot" | "wecom";
  identityId: string;
  targets: ScheduleNotificationTargetDraft[];
  condition: ScheduleResultNotification["condition"];
  pattern: string;
  flags: string;
  content: ScheduleResultNotification["content"];
  template: string;
  /** null inherits the sending bot; kept while switching identity so drafts survive. */
  answerEvaluationEnabled: boolean | null;
  answerCardActions: LarkAnswerCardAction[] | null;
}

let targetSequence = 0;

export function createScheduleNotificationTarget(
  patch: Partial<Omit<ScheduleNotificationTargetDraft, "id">> = {},
): ScheduleNotificationTargetDraft {
  targetSequence += 1;
  return {
    id: `notification-target-${targetSequence}`,
    chatType: patch.chatType ?? "private",
    chatId: patch.chatId ?? "",
    label: patch.label ?? "",
    mentions: patch.mentions ? structuredClone(patch.mentions) : [],
  };
}

function inferChatType(destination: ScheduleNotificationDestination): ScheduleNotificationChatType {
  if (destination.chatType) return destination.chatType;
  if (
    destination.channel === "lark" &&
    destination.identity.type === "bot" &&
    destination.chatId.startsWith("oc_")
  )
    return "group";
  return "private";
}

function notificationIdentity(
  destination?: ScheduleNotificationDestination,
): Pick<ScheduleNotificationDraft, "channel" | "identityId"> {
  let channel: ScheduleNotificationDraft["channel"] = "none";
  let identityId = "";
  if (destination?.channel === "wecom") {
    channel = "wecom";
    identityId = destination.botId;
  } else if (destination?.channel === "lark") {
    if (destination.identity.type === "user") {
      channel = "lark-user";
      identityId = destination.identity.accountId;
    } else {
      channel = "lark-bot";
      identityId = destination.identity.botId;
    }
  }
  return { channel, identityId };
}

function notificationCardDraft(
  config?: ScheduleResultNotification | null,
): Pick<ScheduleNotificationDraft, "answerEvaluationEnabled" | "answerCardActions"> {
  return {
    answerEvaluationEnabled: config?.answerEvaluationEnabled ?? null,
    answerCardActions: config?.answerCardActions ? structuredClone(config.answerCardActions) : null,
  };
}

function destinationDraft(
  destination: ScheduleNotificationDestination,
): ScheduleNotificationTargetDraft {
  return createScheduleNotificationTarget({
    chatType: inferChatType(destination),
    chatId: destination.chatId,
    label: destination.label ?? "",
    mentions: destination.mentions ?? [],
  });
}

export function scheduleNotificationDraft(
  config?: ScheduleResultNotification | null,
): ScheduleNotificationDraft {
  const destination = config?.destination;
  return {
    ...notificationIdentity(destination),
    targets: config ? scheduleNotificationTargets(config).map(destinationDraft) : [],
    condition: config?.condition ?? "always",
    pattern: config?.pattern ?? "",
    flags: config?.flags ?? "",
    content: config?.content ?? "result",
    template: config?.template ?? "",
    ...notificationCardDraft(config),
  };
}

function normalizeMentions(
  mentions: readonly ScheduleNotificationMention[],
): ScheduleNotificationMention[] {
  const seen = new Set<string>();
  const normalized: ScheduleNotificationMention[] = [];
  for (const mention of mentions) {
    const id = mention.id.trim();
    const name = mention.name.trim();
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    normalized.push({ id, name });
  }
  return normalized;
}

function buildTargetDestination(
  draft: ScheduleNotificationDraft,
  target: ScheduleNotificationTargetDraft,
  index: number,
): ScheduleNotificationDestination {
  const chatId = target.chatId.trim();
  const label = target.label.trim();
  const mentions = target.chatType === "group" ? normalizeMentions(target.mentions) : [];
  if (!chatId) throw new Error(`请选择第 ${index + 1} 个通知方的接收对象`);
  if (draft.channel === "lark-user") {
    if (!/^\d+$/.test(chatId))
      throw new Error(
        target.chatType === "private"
          ? `第 ${index + 1} 个通知方私聊请选择用户`
          : `第 ${index + 1} 个通知方群聊请选择群`,
      );
    return {
      channel: "lark",
      identity: { type: "user", accountId: draft.identityId },
      chatId,
      label,
      chatType: target.chatType,
      ...(mentions.length > 0 ? { mentions } : {}),
    };
  }
  if (draft.channel === "lark-bot") {
    if (target.chatType === "private" && !chatId.startsWith("ou_"))
      throw new Error(`第 ${index + 1} 个通知方私聊请选择用户或填写 ou_ 开头的 open_id`);
    if (target.chatType === "group" && !chatId.startsWith("oc_"))
      throw new Error(`第 ${index + 1} 个通知方群聊使用 oc_ 开头的 chat_id`);
    return {
      channel: "lark",
      identity: { type: "bot", botId: draft.identityId },
      chatId,
      label,
      chatType: target.chatType,
      ...(mentions.length > 0 ? { mentions } : {}),
    };
  }
  return {
    channel: "wecom",
    botId: draft.identityId,
    chatId,
    label,
    chatType: target.chatType,
  };
}

export function buildScheduleNotification(
  draft: ScheduleNotificationDraft,
): ScheduleResultNotification | null {
  if (draft.channel === "none") return null;
  if (!draft.identityId) throw new Error("请选择发送身份");
  if (draft.targets.length === 0) throw new Error("请添加至少一个通知方");
  const destinations = draft.targets.map((target, index) =>
    buildTargetDestination(draft, target, index),
  );
  const config: ScheduleResultNotification = {
    destination: destinations[0]!,
    ...(destinations.length > 1 ? { targets: destinations } : {}),
    condition: draft.condition,
    pattern: draft.pattern,
    flags: draft.flags,
    content: draft.content,
    template: draft.template,
    ...(draft.channel === "lark-bot"
      ? {
          ...(draft.answerEvaluationEnabled !== null
            ? { answerEvaluationEnabled: draft.answerEvaluationEnabled }
            : {}),
          ...(draft.answerCardActions !== null
            ? { answerCardActions: draft.answerCardActions }
            : {}),
        }
      : {}),
  };
  validateScheduleNotification(config);
  return config;
}

export function scheduleNotificationError(draft: ScheduleNotificationDraft): string | null {
  try {
    buildScheduleNotification(draft);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function resetScheduleNotificationIdentity(
  draft: ScheduleNotificationDraft,
): ScheduleNotificationDraft {
  return { ...draft, identityId: "", targets: [] };
}

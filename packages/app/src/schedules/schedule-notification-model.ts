import {
  validateScheduleNotification,
  type ScheduleResultNotification,
} from "@getpaseo/protocol/schedule/result-notifications";

export interface ScheduleNotificationDraft {
  channel: "none" | "lark-user" | "lark-bot" | "wecom";
  identityId: string;
  chatId: string;
  label: string;
  condition: ScheduleResultNotification["condition"];
  pattern: string;
  flags: string;
  content: ScheduleResultNotification["content"];
  template: string;
}
function notificationIdentity(
  destination?: ScheduleResultNotification["destination"],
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
export function scheduleNotificationDraft(
  config?: ScheduleResultNotification | null,
): ScheduleNotificationDraft {
  const destination = config?.destination;
  return {
    ...notificationIdentity(destination),
    chatId: destination?.chatId ?? "",
    label: destination?.label ?? "",
    condition: config?.condition ?? "always",
    pattern: config?.pattern ?? "",
    flags: config?.flags ?? "",
    content: config?.content ?? "result",
    template: config?.template ?? "",
  };
}
export function buildScheduleNotification(
  draft: ScheduleNotificationDraft,
): ScheduleResultNotification | null {
  if (draft.channel === "none") return null;
  if (!draft.identityId) throw new Error("请选择发送身份");
  if (!draft.chatId.trim()) throw new Error("请选择或填写接收对象");
  if (draft.channel === "lark-user" && !/^\d+$/.test(draft.chatId))
    throw new Error("飞书用户身份使用个人目录中的数字会话 ID");
  if (draft.channel === "lark-bot" && !draft.chatId.startsWith("oc_"))
    throw new Error("飞书机器人使用 oc_ 开头的 chat_id");
  const destination: ScheduleResultNotification["destination"] =
    draft.channel === "wecom"
      ? {
          channel: "wecom",
          botId: draft.identityId,
          chatId: draft.chatId.trim(),
          label: draft.label,
        }
      : {
          channel: "lark",
          identity:
            draft.channel === "lark-user"
              ? { type: "user", accountId: draft.identityId }
              : { type: "bot", botId: draft.identityId },
          chatId: draft.chatId.trim(),
          label: draft.label,
        };
  const config = {
    destination,
    condition: draft.condition,
    pattern: draft.pattern,
    flags: draft.flags,
    content: draft.content,
    template: draft.template,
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
  return { ...draft, identityId: "", chatId: "", label: "" };
}

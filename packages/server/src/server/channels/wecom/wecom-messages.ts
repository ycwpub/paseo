import { wecomRecord, wecomToken } from "./wecom-async.js";
import { WecomUserIdSchema } from "./wecom-channel-store.js";
import type { WecomExecutionIdentity } from "./wecom-execution-port.js";

export interface WecomMessage extends WecomExecutionIdentity {
  messageId: string;
  requestId: string;
  text: string;
  pureText: boolean;
  rawMessage?: Record<string, unknown>;
}
export interface WecomCardEvent extends WecomExecutionIdentity {
  messageId: string;
  requestId: string;
  taskId: string;
  eventKey: string;
  receivedAt: number;
}
function identity(body: Record<string, unknown>, botId: string): WecomExecutionIdentity | null {
  const userId = wecomRecord(body.from).userid;
  const chatType = body.chattype;
  if (
    !WecomUserIdSchema.safeParse(userId).success ||
    (chatType !== "single" && chatType !== "group") ||
    (body.aibotid !== undefined && body.aibotid !== botId)
  )
    return null;
  const conversationId = chatType === "single" ? userId : body.chatid;
  if (!wecomToken(conversationId)) return null;
  return { botId, userId: userId as string, conversationId, chatType };
}
export function normalizeWecomMessage(
  raw: unknown,
  requestId: string,
  botId: string,
): WecomMessage | null {
  const body = wecomRecord(raw);
  const who = identity(body, botId);
  if (!who || !wecomToken(body.msgid) || !wecomToken(requestId) || body.msgtype !== "text")
    return null;
  const text = wecomRecord(body.text).content;
  if (typeof text !== "string" || !text || Buffer.byteLength(text, "utf8") > 20480) return null;
  return {
    ...who,
    messageId: body.msgid,
    requestId,
    text,
    rawMessage: body,
    pureText: !["quote", "image", "file", "voice", "mixed", "attachments"].some(
      (key) => key in body,
    ),
  };
}
export function normalizeWecomCardEvent(
  raw: unknown,
  requestId: string,
  botId: string,
  now: number,
): WecomCardEvent | null {
  const body = wecomRecord(raw);
  const who = identity(body, botId);
  const event = wecomRecord(body.event);
  if (
    !who ||
    body.aibotid !== botId ||
    event.eventtype !== "template_card_event" ||
    !wecomToken(event.task_id) ||
    !wecomToken(event.event_key) ||
    !wecomToken(body.msgid) ||
    !wecomToken(requestId)
  )
    return null;
  return {
    ...who,
    messageId: body.msgid,
    requestId,
    taskId: event.task_id,
    eventKey: event.event_key,
    receivedAt: now,
  };
}

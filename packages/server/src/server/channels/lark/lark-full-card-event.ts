import { resolveLarkMessageRuleInput } from "@getpaseo/protocol/messages";
import {
  enrichLarkMessageEventFromApiMessage,
  normalizeLarkApiMessage,
  type NormalizedLarkMessageEvent,
} from "./lark-message-format.js";

export function enrichLarkFullCardEvent(
  event: NormalizedLarkMessageEvent,
  message: unknown,
): NormalizedLarkMessageEvent {
  const enriched = enrichLarkMessageEventFromApiMessage(event, message);
  const card = normalizeLarkApiMessage(message, event.chatId);
  if (!card || card.text === "[interactive]" || card.text.includes("请升级至最新版本客户端")) {
    return enriched;
  }
  const content = resolveLarkMessageRuleInput({
    input: { type: "raw_message", path: "message_content" },
    text: card.text,
    rawMessage: card.rawMessage,
  });
  return {
    ...enriched,
    text: card.text,
    resources: card.resources ?? event.resources,
    rawMessage: {
      ...event.rawMessage,
      ...card.rawMessage,
      ...(event.rawMessage && Object.hasOwn(event.rawMessage, "content") && content !== null
        ? { content }
        : {}),
    },
  };
}

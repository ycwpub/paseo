import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

function escapeLarkMentionAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

export function buildLarkSubstitutePrivateRelayMessage(event: NormalizedLarkMessageEvent): string {
  const sender = event.openId
    ? `<at user_id="${escapeLarkMentionAttribute(event.openId)}"></at>`
    : event.displayName.trim() || "飞书用户";
  return [`【替身私聊转发】${sender}`, event.text, "", `来源消息：${event.messageId}`].join("\n");
}

export function buildLarkSubstitutePrivateRelayPost(
  event: NormalizedLarkMessageEvent,
  imageKeys: readonly string[],
): string {
  const attribution = event.openId
    ? [
        { tag: "text", text: "【替身私聊转发】" },
        { tag: "at", user_id: event.openId },
      ]
    : [{ tag: "text", text: `【替身私聊转发】${event.displayName.trim() || "飞书用户"}` }];
  return JSON.stringify({
    zh_cn: {
      title: "",
      content: [
        attribution,
        [{ tag: "text", text: event.text }],
        ...imageKeys.map((image_key) => [{ tag: "img", image_key }]),
        [{ tag: "text", text: `来源消息：${event.messageId}` }],
      ],
    },
  });
}

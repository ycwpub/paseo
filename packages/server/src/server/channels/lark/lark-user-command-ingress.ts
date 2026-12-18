import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { personalTaskEvent } from "./lark-task-identity-adapter.js";
import { personalCommandHuman, personalCommandResources } from "./lark-user-command-source.js";
import { commandIdentityKey } from "./lark-command-config.js";
import { personalCommandHistoryScope } from "./lark-command-personal-history.js";

export function personalCommandEvent(message: LarkIncomingMessage): NormalizedLarkMessageEvent {
  const event = personalTaskEvent(message);
  const scope = personalCommandHistoryScope(message);
  event.rootMessageId = scope.rootMessageId;
  event.threadId = scope.threadId;
  event.parentMessageId = scope.parentMessageId;
  event.resources = personalCommandResources(message).map(({ url: _url, ...resource }) => resource);
  return event;
}

export function isTrustedPersonalCommandMessage(input: {
  userId: string;
  message: LarkIncomingMessage;
}): boolean {
  const { userId, message } = input;
  return Boolean(
    userId &&
    message.fromId &&
    userId === message.fromId &&
    personalCommandHuman(message.raw) &&
    message.raw.status !== 2 &&
    !message.raw.cardStreaming &&
    [2, 4, 14].includes(message.type),
  );
}

export async function handleLarkUserCommandIncoming(input: {
  accountId: string;
  userId: string;
  message: LarkIncomingMessage;
  configs: LarkCommandConfig[];
  execute: (config: LarkCommandConfig, event: NormalizedLarkMessageEvent) => Promise<void>;
  reply: (event: NormalizedLarkMessageEvent, text: string) => Promise<unknown>;
}): Promise<boolean> {
  const text = input.message.content.trimStart();
  if (!text.startsWith("/")) return false;
  // Every personal slash message is consumed, even when its source cannot be trusted.
  if (!isTrustedPersonalCommandMessage({ userId: input.userId, message: input.message }))
    return true;
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/u.exec(text);
  if (!match) return true;
  const command = match[1]!.toLowerCase();
  const configs = input.configs.filter(
    (config) => commandIdentityKey(config) === `user:${input.accountId}`,
  );
  const event = personalCommandEvent(input.message);
  if (command === "help") {
    await input.reply(
      event,
      configs.length
        ? `可用指令：\n${configs.map((config) => `/${config.command} ${config.name}：${config.description}${config.enabled ? "" : "（已停用）"}`).join("\n")}\n/指令 你的请求`
        : "暂无注册指令。",
    );
    return true;
  }
  const config = configs.find((entry) => entry.command === command && entry.enabled);
  if (!config) return true;
  event.text = (match[2] ?? "").trim();
  if (!event.text && !event.resources?.length)
    await input.reply(event, `请在 /${config.command} 后填写请求，或附上附件。`);
  else await input.execute(config, event);
  return true;
}

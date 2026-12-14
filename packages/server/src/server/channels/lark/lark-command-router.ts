import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import type { LarkBotMentionIdentity, NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { commandIdentityKey } from "./lark-command-config.js";

export type LarkCommandRoute =
  | { kind: "help" }
  | { kind: "task"; config: LarkCommandConfig; request: string; event: NormalizedLarkMessageEvent };
export function routeLarkCommand(
  botId: string,
  event: NormalizedLarkMessageEvent,
  identity: LarkBotMentionIdentity | null,
  configs: LarkCommandConfig[],
): LarkCommandRoute | null {
  if (
    !identity ||
    !(event.mentions ?? []).some(
      (mention) =>
        Boolean(identity.openId && identity.openId === mention.openId) ||
        Boolean(identity.appId && identity.appId === mention.appId),
    )
  )
    return null;
  let text = event.text.trimStart();
  const tokens = (event.mentions ?? [])
    .flatMap((mention) => [mention.key, mention.name ? `@${mention.name}` : null])
    .filter((token): token is string => Boolean(token))
    .sort((a, b) => b.length - a.length);
  for (;;) {
    const richMention = /^<at\b[^>]*>[\s\S]*?<\/at>/iu.exec(text)?.[0];
    const token =
      richMention ??
      tokens.find(
        (candidate) =>
          text.startsWith(candidate) &&
          (!text[candidate.length] || /[\s/]/u.test(text[candidate.length]!)),
      );
    if (!token) break;
    text = text.slice(token.length).trimStart();
  }
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/u.exec(text);
  if (!match) return null;
  const command = match[1]!.toLowerCase();
  if (command === "help") return { kind: "help" };
  const config = configs.find(
    (entry) =>
      commandIdentityKey(entry) === `bot:${botId}` && entry.command === command && entry.enabled,
  );
  if (!config) return null;
  const request = (match[2] ?? "").trim();
  return { kind: "task", config, request, event: { ...event, text: request } };
}
export function formatLarkCommandHelp(botId: string, configs: LarkCommandConfig[]): string {
  const entries = configs
    .filter((config) => commandIdentityKey(config) === `bot:${botId}`)
    .sort((a, b) => a.command.localeCompare(b.command));
  return entries.length
    ? `可用指令：\n${entries.map((config) => `/${config.command} ${config.name}：${config.description}${config.enabled ? "" : "（已停用）"}`).join("\n")}\n@机器人 /指令 你的请求`
    : "暂无注册指令。";
}

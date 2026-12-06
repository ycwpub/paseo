import type { StoredLarkChannelBot } from "./lark-channel-store.js";

export interface LarkTaskBotIdentity {
  botId: string;
  botAppId?: string;
}

type LarkTaskBot = Pick<StoredLarkChannelBot, "id" | "config">;

export function requireLarkTaskBotIdentity(input: {
  task: LarkTaskBotIdentity;
  configuredBotId: string;
  bot: LarkTaskBot | null;
}): LarkTaskBot {
  if (input.task.botId !== input.configuredBotId) {
    throw new Error("任务对应的飞书机器人已改绑，请使用当前配置创建新任务");
  }
  const bot = input.bot;
  if (
    !bot ||
    bot.id !== input.task.botId ||
    !bot.config.enabled ||
    !bot.config.appId ||
    !bot.config.appSecret
  ) {
    throw new Error("任务对应的飞书机器人不存在、已停用或缺少凭证");
  }
  if (input.task.botAppId && input.task.botAppId !== bot.config.appId) {
    throw new Error("任务对应的飞书机器人 App ID 已变更，请使用当前配置创建新任务");
  }
  return bot;
}

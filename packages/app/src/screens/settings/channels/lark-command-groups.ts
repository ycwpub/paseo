import type { LarkTaskIdentity } from "@getpaseo/protocol/channel/lark/task-identity";

interface IdentityConfig {
  botId?: string;
  identity?: LarkTaskIdentity;
}
interface NamedIdentity {
  id: string;
  name?: string | null;
}

export function groupLarkCommands<T extends IdentityConfig>(
  configs: readonly T[],
  bots: readonly NamedIdentity[],
  accounts: readonly NamedIdentity[],
) {
  const botNames = new Map(bots.map((bot) => [bot.id, bot.name?.trim()]));
  const userNames = new Map(accounts.map((account) => [account.id, account.name?.trim()]));
  const groups = new Map<string, { key: string; label: string; configs: T[] }>();
  for (const config of configs) {
    // Older bot commands predate the explicit identity field.
    const identity = config.identity ?? { type: "bot", botId: config.botId ?? "" };
    const id = identity.type === "user" ? identity.accountId : identity.botId;
    const key = `${identity.type}:${id}`;
    const existing = groups.get(key);
    if (existing) {
      existing.configs.push(config);
      continue;
    }
    const label =
      identity.type === "user"
        ? `用户：${userNames.get(id) || "姓名暂不可用"}`
        : `机器人：${botNames.get(id) || "名称暂不可用"}`;
    groups.set(key, { key, label, configs: [config] });
  }
  return Array.from(groups.values());
}

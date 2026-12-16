import type { LarkTaskIdentity } from "@getpaseo/protocol/channel/lark/task-identity";
import type { LarkUserAccount } from "@getpaseo/protocol/channel/lark/user-identity";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";

export function larkTaskIdentityName(
  identity: LarkTaskIdentity,
  accounts: readonly LarkUserAccount[],
  bots: readonly LarkChannelBotStatus[],
) {
  if (identity.type === "user") {
    const name = accounts.find((account) => account.id === identity.accountId)?.name.trim();
    return `用户 ${name || identity.accountId}`;
  }
  const bot = bots.find((entry) => entry.id === identity.botId);
  return `机器人 ${bot?.bot?.name?.trim() || bot?.name?.trim() || identity.botId}`;
}

import type {
  LarkCommandConfig,
  LarkCommandConfigCreateInput,
  LarkCommandConfigUpdateInput,
} from "@getpaseo/protocol/channel/lark/command-types";
import { DEFAULT_LARK_COMMAND_REPLY_SIGNATURE } from "@getpaseo/protocol/channel/lark/command-types";
import {
  larkTaskIdentityKey,
  type LarkTaskIdentity,
} from "@getpaseo/protocol/channel/lark/task-identity";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";

export function commandIdentity(
  config: Pick<LarkCommandConfigCreateInput, "identity" | "botId">,
): LarkTaskIdentity {
  if (config.identity) {
    if (config.botId && (config.identity.type !== "bot" || config.identity.botId !== config.botId))
      throw new Error("指令任务身份与机器人不一致");
    return config.identity;
  }
  if (!config.botId) throw new Error("请选择指令任务身份");
  return { type: "bot", botId: config.botId };
}

export function mergeLarkCommandConfigUpdate(
  current: LarkCommandConfig,
  input: LarkCommandConfigUpdateInput,
): LarkCommandConfig {
  const updated = {
    ...current,
    ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)),
  };
  if (input.identity) {
    // Check explicit conflicts before replacing the previous identity's legacy botId.
    commandIdentity(input);
    updated.botId = input.identity.type === "bot" ? input.identity.botId : undefined;
  } else if (input.botId !== undefined && current.identity) {
    updated.identity = { type: "bot", botId: input.botId };
  }
  return updated;
}

export function commandIdentityKey(
  config: Pick<LarkCommandConfigCreateInput, "identity" | "botId">,
): string {
  return larkTaskIdentityKey(commandIdentity(config));
}

export function commandSourceKey(config: LarkCommandConfig, messageId: string): string {
  const identity = commandIdentity(config);
  return JSON.stringify(
    identity.type === "bot"
      ? [identity.botId, messageId]
      : [larkTaskIdentityKey(identity), config.id, messageId],
  );
}

export function effectiveLarkCommandConfig<T extends LarkCommandConfigCreateInput>(
  command: T,
  bot: StoredLarkChannelConfig | null | undefined,
): T {
  const identity = commandIdentity(command);
  if (command.targetMode === "inherit" && identity.type !== "bot")
    throw new Error("用户身份指令任务不能沿用机器人配置");
  const settings = command.targetMode === "inherit" ? bot : command;
  if (!settings) throw new Error("指令任务机器人不可用");
  if (settings.autoArchiveAgent && settings.autoDeleteAgent)
    throw new Error("自动归档与自动删除只能选择一个");
  return structuredClone({
    ...command,
    identity,
    targetMode: command.targetMode ?? "custom",
    target: settings.target,
    replyMode: settings.replyMode ?? (identity.type === "user" ? "direct" : "thread"),
    replyMentionSender: command.replyMentionSender ?? true,
    replySignature: (command.replySignature ?? DEFAULT_LARK_COMMAND_REPLY_SIGNATURE).trim(),
    voiceMessageEnabled: settings.voiceMessageEnabled ?? false,
    answerEvaluationEnabled: identity.type === "bot" && (settings.answerEvaluationEnabled ?? false),
    autoArchiveAgent: settings.autoArchiveAgent ?? false,
    autoDeleteAgent: settings.autoDeleteAgent ?? false,
    autoArchiveDays: settings.autoArchiveDays ?? 1,
  });
}

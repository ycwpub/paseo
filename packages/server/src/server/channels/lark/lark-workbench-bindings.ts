import type { LarkWorkbenchConversationSettings } from "@getpaseo/protocol/channel/lark/workbench-types";
import type { LarkChannelTarget } from "@getpaseo/protocol/channel/lark/types";
import { LarkSubstituteModeCreateInputSchema } from "@getpaseo/protocol/channel/lark/substitute-types";
import type { LarkSubstituteModeStore } from "./lark-substitute-mode-store.js";
import { LarkUserError } from "./user-session/errors.js";
import { workbenchModeName } from "./lark-workbench-mode-key.js";

export { workbenchModeName } from "./lark-workbench-mode-key.js";

export async function disableWorkbenchConversation(input: {
  accountId: string;
  chatId: string;
  settings: LarkWorkbenchConversationSettings;
  modes: LarkSubstituteModeStore;
}): Promise<LarkWorkbenchConversationSettings> {
  const mode = await input.modes.upsertWorkbenchMode(
    input.accountId,
    input.chatId,
    null,
    new Date().toISOString(),
  );
  return { ...input.settings, substituteModeId: mode?.id ?? input.settings.substituteModeId };
}
// oxlint-disable-next-line complexity -- Template defaults and account/chat fencing belong to the same mode binding.
export async function bindWorkbenchConversation(input: {
  accountId: string;
  chatId: string;
  settings: LarkWorkbenchConversationSettings;
  modes: LarkSubstituteModeStore;
  target: LarkChannelTarget;
}): Promise<LarkWorkbenchConversationSettings> {
  const { accountId, chatId, settings, modes } = input;
  const name = workbenchModeName(accountId, chatId);
  if (!settings.substitute?.enabled) {
    return disableWorkbenchConversation(input);
  }
  const template = settings.substituteModeId ? modes.get(settings.substituteModeId) : null;
  if (settings.substituteModeId && !template) throw new LarkUserError("所选替身模板不可用。");
  const identity = { type: "user" as const, accountId };
  const modeInput = LarkSubstituteModeCreateInputSchema.parse({
    ...template,
    name,
    enabled: true,
    botId: "",
    readIdentity: identity,
    replyIdentity: identity,
    identityBindings: [],
    replyChatBindings: [],
    listenChats: [chatId],
    target: input.target,
    sendMode: settings.substitute.sendMode ?? template?.sendMode ?? "review",
    customPrompt: settings.substitute.customPrompt ?? template?.customPrompt,
    delaySeconds: template?.delaySeconds ?? 0,
    disclosure: template?.disclosure ?? {},
    privateScan: { ...template?.privateScan, enabled: false },
    groupScan: { ...template?.groupScan, enabled: false },
    audienceRuleTree: undefined,
    audienceAllowlist: [],
    audienceDenylist: [],
    audienceAllowRuleGroups: [],
    audienceDenyRuleGroups: [],
    audienceAllowTree: {
      id: "workbench-chat",
      type: "leaf",
      scope: "conversation",
      rule: {
        id: "workbench-chat-rule",
        type: "python",
        script: `result = value == ${JSON.stringify(chatId)}`,
      },
    },
  });
  const mode = await modes.upsertWorkbenchMode(
    accountId,
    chatId,
    modeInput,
    new Date().toISOString(),
  );
  if (!mode) throw new LarkUserError("工作台替身绑定不可用。");
  return { ...settings, substituteModeId: mode.id };
}

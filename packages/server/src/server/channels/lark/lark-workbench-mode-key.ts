import type { LarkSubstituteMode } from "@getpaseo/protocol/channel/lark/substitute-types";

export function workbenchModeName(accountId: string, chatId: string) {
  return `Workbench ${accountId} ${chatId}`;
}

export function isWorkbenchConversationMode(
  mode: LarkSubstituteMode,
  accountId: string,
  chatId: string,
): boolean {
  return (
    mode.name === workbenchModeName(accountId, chatId) &&
    mode.readIdentity?.type === "user" &&
    mode.readIdentity.accountId === accountId
  );
}

export function workbenchModeChatId(mode: LarkSubstituteMode): string | undefined {
  if (mode.readIdentity?.type !== "user") return undefined;
  // listenChats is cleared by trigger-rule migration; the reserved binding name retains its key.
  const prefix = workbenchModeName(mode.readIdentity.accountId, "");
  return mode.name.startsWith(prefix) ? mode.name.slice(prefix.length) || undefined : undefined;
}

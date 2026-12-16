import { ARK_AGENTS } from "@getpaseo/protocol/ark-models";
import type { TerminalProfile } from "@getpaseo/protocol/messages";
import { getTerminalProfileIcon as getCommandIcon } from "@getpaseo/protocol/terminal-profiles";

export function getTerminalProfileIcon(profile: TerminalProfile): string | undefined {
  if (profile.icon !== undefined) return profile.icon;
  const owner = profile.arkConnectionId;
  const managed = typeof owner === "string" && profile.id.endsWith("-terminal");
  if (managed) {
    const agent = ARK_AGENTS.find((value) => profile.id.startsWith(`${owner}-${value}-`));
    if (agent) return agent;
  }
  return getCommandIcon(profile);
}

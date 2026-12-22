import type { AgentPendingPrompt } from "@getpaseo/protocol/messages";
import type { StreamItem } from "@/types/stream";

export function visiblePendingPrompt(
  pendingPrompt: AgentPendingPrompt | null | undefined,
  items: readonly StreamItem[],
): AgentPendingPrompt | null {
  if (!pendingPrompt) return null;
  const alreadyShown = items.some(
    (item) =>
      item.kind === "user_message" &&
      ((pendingPrompt.clientMessageId !== undefined &&
        item.clientMessageId === pendingPrompt.clientMessageId) ||
        item.text === pendingPrompt.text),
  );
  return alreadyShown ? null : pendingPrompt;
}

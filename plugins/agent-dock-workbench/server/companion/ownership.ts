import type { z } from "zod";
import type { CompanionState, transferItemSchema } from "../../shared/companion.js";

type Item = z.infer<typeof transferItemSchema>;
export function ownershipPlan(
  state: CompanionState,
  from: string,
  to: string,
  packed?: NonNullable<CompanionState["handoffs"][number]["package"]>,
): Item[] {
  return (
    [
      ["task", state.tasks, packed?.taskIds],
      ["watch", state.watches, packed?.watchIds],
      ["draft", state.drafts, packed?.draftIds],
      ["chat", state.sideChats, packed?.chatIds],
    ] as const
  ).flatMap(([kind, list, ids]) =>
    (ids ?? list.filter((item) => item.ownerAgentId === from).map((item) => item.id)).map((id) => ({
      kind,
      id,
      fromAgentId: from,
      toAgentId: to,
      state: "pending" as const,
    })),
  );
}

// Domain ownership moves atomically; native parents must not be fabricated via metadata.
export function transferOwnership(state: CompanionState, items: Item[], at: string) {
  for (const entry of items) {
    if (entry.state !== "pending") continue;
    const lists = {
      task: state.tasks,
      watch: state.watches,
      draft: state.drafts,
      chat: state.sideChats,
    };
    const item = lists[entry.kind].find((candidate) => candidate.id === entry.id);
    if (!item || ![entry.fromAgentId, entry.toAgentId].includes(item.ownerAgentId)) {
      entry.state = "skipped";
      entry.detail = "Item removed or ownership changed before commit";
    } else {
      item.ownerAgentId = entry.toAgentId;
      entry.state = "transferred";
    }
    entry.at = at;
  }
}

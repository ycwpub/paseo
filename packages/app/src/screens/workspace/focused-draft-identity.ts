import { buildDraftStoreKey } from "@/stores/draft-keys";
import type { WorkspaceTab } from "@/workspace-tabs/model";

export function resolveFocusedDraftIdentity(
  tab: Pick<WorkspaceTab, "target"> | null,
  serverId: string,
): { id: string | null; key: string | null } {
  const id = tab?.target.kind === "draft" ? tab.target.draftId : null;
  const key = id ? buildDraftStoreKey({ serverId, agentId: "", draftId: id }) : null;
  return { id, key };
}

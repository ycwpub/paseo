import type { WorkspaceTab } from "@/workspace-tabs/model";

export function previewSessionTarget(
  tabs: readonly WorkspaceTab[],
  parentId: string | null | undefined,
  focusedId: string | null | undefined,
): string | null {
  for (const id of [parentId ?? focusedId]) {
    const tab = tabs.find((entry) => entry.tabId === id);
    if (tab?.target.kind === "agent") return tab.target.agentId;
    if (tab?.target.kind === "draft") return tab.tabId;
  }
  return null;
}

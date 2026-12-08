import { expect, it } from "vitest";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { createDefaultBulkArchiveDeps } from "./archive-selected";

it("retains the original file and terminal tabs when an archive commits", () => {
  const previous = useWorkspaceLayoutStore.getState();
  const workspaceKey = "srv:archive-retention";
  try {
    const store = useWorkspaceLayoutStore.getState();
    const fileId = store.openTab({
      workspaceKey,
      target: { kind: "file", path: "/repo/notes.md" },
      intent: "reveal",
    })!;
    store.setTabState(workspaceKey, fileId, { treeVisible: true, treeWidth: 320 });
    store.openTab({
      workspaceKey,
      target: { kind: "terminal", terminalId: "original-terminal" },
      intent: "background",
    });
    const original = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
    createDefaultBulkArchiveDeps(() => null).purgeWorkspaceState({
      serverId: "srv",
      workspaceId: "archive-retention",
    });
    expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey]).toEqual(original);
  } finally {
    useWorkspaceLayoutStore.setState(previous);
  }
});

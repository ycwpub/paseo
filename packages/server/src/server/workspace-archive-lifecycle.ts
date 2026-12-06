import { describeHookWorkspace, type PluginLifecycle } from "./plugins/lifecycle/index.js";
import type { WorkspaceRegistry } from "./workspace-registry.js";

export function subscribeWorkspaceArchiveLifecycle(
  registry: Pick<WorkspaceRegistry, "subscribeToMutations">,
  lifecycle: Pick<PluginLifecycle, "emit">,
): () => void {
  // Registry archive mutations represent committed active-to-archived transitions only.
  return (
    registry.subscribeToMutations?.(({ kind, workspace }) => {
      if (kind !== "archive" || !workspace) return;
      lifecycle.emit("workspace.archive.after", {
        workspace: describeHookWorkspace(workspace),
      });
    }) ?? (() => {})
  );
}

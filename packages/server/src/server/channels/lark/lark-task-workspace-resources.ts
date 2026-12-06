import type { TerminalManager } from "../../../terminal/terminal-manager.js";
import type { WorkspaceScriptRuntimeStore } from "../../workspace-script-runtime-store.js";
import type { ProjectBrowserProxyLeases } from "../../project-call-permissions/project-browser-proxy-leases.js";

export async function hasLarkTaskWorkspaceResources(
  input: {
    terminalManager: Pick<TerminalManager, "listDirectories" | "getTerminals"> | null;
    scriptRuntimeStore: Pick<WorkspaceScriptRuntimeStore, "listForWorkspace">;
    browserProxyLeases: Pick<ProjectBrowserProxyLeases, "hasWorkspace">;
  },
  workspaceId: string,
): Promise<boolean> {
  const hasRuntime = () =>
    input.browserProxyLeases.hasWorkspace(workspaceId) ||
    input.scriptRuntimeStore
      .listForWorkspace(workspaceId)
      .some((entry) => entry.lifecycle === "running");
  if (hasRuntime()) return true;
  if (input.terminalManager) {
    for (const cwd of input.terminalManager.listDirectories()) {
      const terminals = await input.terminalManager.getTerminals(cwd, { workspaceId });
      if (terminals.some((terminal) => terminal.workspaceId === workspaceId)) return true;
    }
  }
  return hasRuntime();
}

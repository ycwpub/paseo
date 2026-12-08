import type { WorkspaceDescriptor } from "@/stores/session-store";
import type { WorkspaceRouteState } from "./workspace-route-state";

/** Keep workspace-dependent hooks unmounted until descriptor restoration is ready. */
export function shouldMountWorkspaceContent(input: {
  workspace: WorkspaceDescriptor | null;
  state: WorkspaceRouteState;
}): boolean {
  return input.workspace !== null && input.state.kind === "ready";
}

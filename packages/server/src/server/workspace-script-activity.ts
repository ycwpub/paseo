import { WorkspaceScriptRuntimeStore } from "./workspace-script-runtime-store.js";
import type { WorkspaceActivityRunner } from "./workspace-activity-operations.js";
import {
  createWorkspaceScriptsService,
  type WorkspaceScriptsService,
} from "./session/workspace-scripts/workspace-scripts-service.js";

const runners = new WeakMap<WorkspaceScriptRuntimeStore, WorkspaceActivityRunner>();

export function createWorkspaceScriptRuntimeStore(run: WorkspaceActivityRunner) {
  const store = new WorkspaceScriptRuntimeStore();
  runners.set(store, run);
  return store;
}

/** Protect the entire launch, including config reads/port planning before terminal creation. */
export function createWorkspaceScriptsServiceWithActivity(
  deps: Parameters<typeof createWorkspaceScriptsService>[0],
): WorkspaceScriptsService {
  const service = createWorkspaceScriptsService(deps);
  const run = deps.scriptRuntimeStore ? runners.get(deps.scriptRuntimeStore) : undefined;
  if (!run) return service;
  return {
    ...service,
    launch: (input) => run(input.workspaceId, () => service.launch(input)),
    start: (input) => run(input.workspaceId, () => service.start(input)),
    openTunnel: (input) => run(input.workspaceId, () => service.openTunnel(input)),
  };
}

import {
  createWorkspaceProvisioningService,
  type WorkspaceProvisioningService,
} from "./session/workspace-provisioning/workspace-provisioning-service.js";
import type { WorkspaceActivityRunner } from "./workspace-activity-operations.js";

/** Protect placement, native restore, stored membership, runtime loading and rollback together. */
export function createWorkspaceProvisioningServiceWithActivity(
  deps: Parameters<typeof createWorkspaceProvisioningService>[0] & {
    runWorkspaceActivity: WorkspaceActivityRunner;
  },
): WorkspaceProvisioningService {
  const service = createWorkspaceProvisioningService(deps);
  return {
    ...service,
    runInImportWorkspace: (input, operation) => {
      const run = () =>
        service.runInImportWorkspace(input, (workspace) =>
          deps.runWorkspaceActivity(workspace.workspaceId, () => operation(workspace)),
        );
      return input.requestedWorkspaceId
        ? deps.runWorkspaceActivity(input.requestedWorkspaceId, run)
        : run();
    },
  };
}

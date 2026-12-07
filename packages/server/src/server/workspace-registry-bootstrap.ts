import path from "node:path";

import type { Logger } from "pino";

import type { StoredAgentRecord } from "./agent/agent-storage.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import { classifyDirectoryForProjectMembership } from "./workspace-registry-bootstrap-legacy.js";
import { generateWorkspaceId } from "./workspace-registry-model.js";
import { backfillWorkspaceIdForLegacyAgents } from "./migrations/backfill-workspace-id.migration.js";
import type { WorkspaceGitService } from "./workspace-git-service.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
  type ProjectRegistry,
  type WorkspaceRegistry,
} from "./workspace-registry.js";
import {
  collectRecoverableWorkspaceAgents,
  resolveRecoveredWorkspaceId,
  shouldRecoverEmptyWorkspaceRegistries,
} from "./workspace-registry-recovery.js";
import { pinPaseoWorktreeBranchIdentityIfMissing } from "../utils/worktree-metadata.js";

function minIsoDate(left: string | null, right: string | null): string | null {
  if (!left) {
    return right;
  }
  if (!right) {
    return left;
  }
  return Date.parse(left) <= Date.parse(right) ? left : right;
}

function maxIsoDate(left: string | null, right: string | null): string | null {
  if (!left) {
    return right;
  }
  if (!right) {
    return left;
  }
  return Date.parse(left) >= Date.parse(right) ? left : right;
}

function resolveAgentCreatedAt(record: StoredAgentRecord): string {
  return record.createdAt || record.updatedAt || new Date(0).toISOString();
}

function resolveAgentUpdatedAt(record: StoredAgentRecord): string {
  return record.lastActivityAt || record.updatedAt || record.createdAt || new Date(0).toISOString();
}

export async function bootstrapWorkspaceRegistries(options: {
  serverId?: string;
  paseoHome: string;
  agentStorage: AgentStorage;
  projectRegistry: ProjectRegistry;
  workspaceRegistry: WorkspaceRegistry;
  workspaceGitService: WorkspaceGitService;
  logger: Logger;
}): Promise<void> {
  const [projectsExists, workspacesExists] = await Promise.all([
    options.projectRegistry.existsOnDisk(),
    options.workspaceRegistry.existsOnDisk(),
  ]);

  await Promise.all([options.projectRegistry.initialize(), options.workspaceRegistry.initialize()]);
  const [existingProjects, existingWorkspaces, records] = await Promise.all([
    options.projectRegistry.list(),
    options.workspaceRegistry.listAll(),
    options.agentStorage.listAll(),
  ]);
  const activeRecords = await collectRecoverableWorkspaceAgents(records);

  // COMPAT(worktree-branch-identity): added in v0.4.0 on 2026-08-15; remove after
  // 2027-02-15. Older worktrees did not pin branch-off/check-out branch identity.
  // Seed it from the registry value clients already display, never from live Git.
  for (const workspace of existingWorkspaces) {
    if (
      workspace.archivedAt ||
      !workspace.isPaseoOwnedWorktree ||
      !workspace.worktreeRoot ||
      !workspace.branch
    ) {
      continue;
    }
    try {
      await pinPaseoWorktreeBranchIdentityIfMissing(workspace.worktreeRoot, workspace.branch);
    } catch (error) {
      options.logger.warn(
        { err: error, workspaceId: workspace.workspaceId },
        "Failed to pin legacy worktree branch identity; PR association remains disabled",
      );
    }
  }

  if (
    !shouldRecoverEmptyWorkspaceRegistries({
      projectsFileExists: projectsExists,
      workspacesFileExists: workspacesExists,
      projectCount: existingProjects.length,
      workspaceCount: existingWorkspaces.length,
      recoverableAgentCount: activeRecords.length,
    })
  ) {
    await backfillWorkspaceIdForLegacyAgents(options);
    return;
  }

  const existingWorkspaceIdsByCwd = new Map(
    existingWorkspaces.map((workspace) => [path.resolve(workspace.cwd), workspace.workspaceId]),
  );
  if (projectsExists && workspacesExists) {
    options.logger.warn(
      { recoverableAgents: activeRecords.length },
      "Empty Project and Workspace registries detected; rebuilding them from active Agent records",
    );
  }
  const recordsByDirectoryKey = new Map<
    string,
    {
      membership: ReturnType<typeof classifyDirectoryForProjectMembership>;
      records: StoredAgentRecord[];
    }
  >();
  const placements = await Promise.all(
    activeRecords.map(async (record) => {
      const normalizedCwd = path.resolve(record.cwd);
      const checkout = await options.workspaceGitService.getCheckout(normalizedCwd);
      const membership = classifyDirectoryForProjectMembership({
        cwd: normalizedCwd,
        checkout,
        serverId: options.serverId,
      });
      return { record, membership, directoryKey: membership.workspaceDirectoryKey };
    }),
  );
  for (const { record, membership, directoryKey } of placements) {
    const existing = recordsByDirectoryKey.get(directoryKey) ?? { membership, records: [] };
    existing.records.push(record);
    recordsByDirectoryKey.set(directoryKey, existing);
  }

  const projectRanges = new Map<string, { createdAt: string | null; updatedAt: string | null }>();
  const workspaceUpsertInputs: {
    workspaceId: string;
    membership: ReturnType<typeof classifyDirectoryForProjectMembership>;
    workspaceCwd: string;
    createdAt: string;
    updatedAt: string;
  }[] = [];

  for (const entry of recordsByDirectoryKey.values()) {
    const { membership, records: workspaceRecords } = entry;
    const workspaceCwd = membership.checkout.cwd;
    let workspaceCreatedAt: string | null = null;
    let workspaceUpdatedAt: string | null = null;
    for (const record of workspaceRecords) {
      workspaceCreatedAt = minIsoDate(workspaceCreatedAt, resolveAgentCreatedAt(record));
      workspaceUpdatedAt = maxIsoDate(workspaceUpdatedAt, resolveAgentUpdatedAt(record));
    }

    const createdAt = workspaceCreatedAt ?? new Date().toISOString();
    const updatedAt = workspaceUpdatedAt ?? createdAt;

    const existingProjectRange = projectRanges.get(membership.projectKey) ?? {
      createdAt: null,
      updatedAt: null,
    };
    existingProjectRange.createdAt = minIsoDate(existingProjectRange.createdAt, createdAt);
    existingProjectRange.updatedAt = maxIsoDate(existingProjectRange.updatedAt, updatedAt);
    projectRanges.set(membership.projectKey, existingProjectRange);

    workspaceUpsertInputs.push({
      workspaceId: resolveRecoveredWorkspaceId(
        workspaceRecords,
        existingWorkspaceIdsByCwd.get(workspaceCwd),
        generateWorkspaceId,
      ),
      membership,
      workspaceCwd,
      createdAt,
      updatedAt,
    });
  }

  await Promise.all(
    workspaceUpsertInputs.flatMap(
      ({ workspaceId, membership, workspaceCwd, createdAt, updatedAt }) => {
        const projectRange = projectRanges.get(membership.projectKey) ?? {
          createdAt: null,
          updatedAt: null,
        };
        return [
          options.workspaceRegistry.upsert(
            createPersistedWorkspaceRecord({
              workspaceId,
              projectId: membership.projectId,
              cwd: workspaceCwd,
              kind: membership.workspaceKind,
              displayName: membership.workspaceDisplayName,
              createdAt,
              updatedAt,
            }),
          ),
          options.projectRegistry.upsert(
            createPersistedProjectRecord({
              projectId: membership.projectId,
              rootPath: membership.projectRootPath,
              kind: membership.projectKind,
              displayName: membership.projectName,
              projectKey: membership.projectKey,
              createdAt: projectRange.createdAt ?? createdAt,
              updatedAt: projectRange.updatedAt ?? updatedAt,
            }),
          ),
        ];
      },
    ),
  );

  await backfillWorkspaceIdForLegacyAgents(options);

  options.logger.info(
    {
      projectsFile: path.join(options.paseoHome, "projects", "projects.json"),
      workspacesFile: path.join(options.paseoHome, "projects", "workspaces.json"),
      materializedProjects: projectRanges.size,
      materializedWorkspaces: recordsByDirectoryKey.size,
    },
    "Workspace registries bootstrapped from existing agent storage",
  );
}

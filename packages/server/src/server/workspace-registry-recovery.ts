import { stat } from "node:fs/promises";
import pLimit from "p-limit";

import type { StoredAgentRecord } from "./agent/agent-storage.js";

export async function collectRecoverableWorkspaceAgents(
  records: readonly StoredAgentRecord[],
): Promise<StoredAgentRecord[]> {
  const limit = pLimit(8);
  const recoverable = await Promise.all(
    records.map((record) =>
      limit(async () => {
        if (record.archivedAt) return false;
        try {
          return (await stat(record.cwd)).isDirectory();
        } catch {
          return false;
        }
      }),
    ),
  );
  return records.filter((_, index) => recoverable[index]);
}

export function shouldRecoverEmptyWorkspaceRegistries(input: {
  projectsFileExists: boolean;
  workspacesFileExists: boolean;
  projectCount: number;
  workspaceCount: number;
  recoverableAgentCount: number;
}): boolean {
  if (!input.projectsFileExists || !input.workspacesFileExists) return true;
  return input.projectCount === 0 && input.workspaceCount === 0 && input.recoverableAgentCount > 0;
}

export function resolveRecoveredWorkspaceId(
  records: readonly StoredAgentRecord[],
  existingWorkspaceId: string | undefined,
  generateWorkspaceId: () => string,
): string {
  if (existingWorkspaceId) return existingWorkspaceId;
  const persistedWorkspaceId = records.find((record) => record.workspaceId)?.workspaceId;
  return persistedWorkspaceId ?? generateWorkspaceId();
}

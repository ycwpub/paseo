import {
  archiveWorkspaceContents,
  type ArchiveWorkspaceContentsDependencies,
} from "../workspace-archive-service.js";
import type { TerminalManager } from "../../terminal/terminal-manager.js";
import { readdir, unlink } from "node:fs/promises";
import path from "node:path";

export async function removeProjectAgentRecordFiles(
  paseoHome: string,
  agentId: string,
): Promise<void> {
  const root = path.join(paseoHome, "agents");
  async function removeFrom(directory: string, nested: boolean): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory() && !nested) await removeFrom(filename, true);
      else if (entry.isFile() && entry.name === `${agentId}.json`) {
        await unlink(filename).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
    }
  }
  await removeFrom(root, false);
}

export async function archiveProjectWorkspaceContents(
  dependencies: ArchiveWorkspaceContentsDependencies,
  workspaceId: string,
  archivedAt: string,
): Promise<void> {
  const records = await dependencies.agentStorage.listByWorkspace(workspaceId);
  const failures: unknown[] = [];
  async function checked<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      failures.push(error);
      throw error;
    }
  }
  // Reuse archive's Agent cascade and stamp rules, but propagate its best-effort failures.
  await archiveWorkspaceContents(
    {
      ...dependencies,
      agentStorage: { listByWorkspace: async () => records },
      agentManager: {
        listAgents: (options) => dependencies.agentManager.listAgents(options),
        getAgent: (id) => dependencies.agentManager.getAgent(id),
        archiveAgent: (id, stamp) =>
          checked(() => dependencies.agentManager.archiveAgent(id, stamp)),
        archiveSnapshot: (id, stamp) =>
          checked(() => dependencies.agentManager.archiveSnapshot(id, stamp)),
      },
      killTerminalsForWorkspace: (id) => checked(() => dependencies.killTerminalsForWorkspace(id)),
    },
    workspaceId,
    archivedAt,
  );
  if (failures.length) throw failures[0];
}

export async function stopProjectWorkspaceTerminals(
  manager: TerminalManager | null,
  workspaceId: string,
): Promise<void> {
  if (!manager) return;
  const terminals = (
    await Promise.all(
      manager.listDirectories().map((cwd) => manager.getTerminals(cwd, { workspaceId })),
    )
  ).flat();
  const results = await Promise.allSettled(
    terminals
      .filter((terminal) => terminal.workspaceId === workspaceId)
      .map((terminal) =>
        manager.killTerminalAndWait(terminal.id, {
          gracefulTimeoutMs: 2000,
          forceTimeoutMs: 1500,
        }),
      ),
  );
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

import { describe, expect, it } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import type { WorkspaceRecoveryModel } from "@/workspace-recovery/model";
import {
  resolveArchivedWorkspaceHistoryAgentId,
  resolveWorkspaceRouteState,
  shouldMountWorkspaceContent,
} from "./workspace-route-state";

function createWorkspaceDescriptor(): WorkspaceDescriptor {
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id: "workspace-1",
    projectId: "project-1",
    projectDisplayName: "Project",
    projectRootPath: "/repo/project",
    workspaceDirectory: "/repo/project",
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "main",
    status: "running",
    diffStat: null,
    scripts: [],
    archivingAt: null,
    statusEnteredAt: null,
  };
}

function resolve(input: {
  workspace?: WorkspaceDescriptor | null;
  connectionStatus?: "online" | "offline" | "connecting" | "idle" | "error";
  helloRejection?: { reason: string; accepts: readonly string[]; message?: string } | null;
  hasHydratedWorkspaces?: boolean;
  hasRestoredCachedDirectory?: boolean;
  recovery?: WorkspaceRecoveryModel;
}) {
  return resolveWorkspaceRouteState({
    hostName: "Laptop",
    connectionStatus: input.connectionStatus ?? "online",
    lastError:
      input.connectionStatus === "offline" || input.connectionStatus === "error"
        ? "transport closed"
        : null,
    helloRejection: input.helloRejection ?? null,
    workspace: input.workspace ?? null,
    hasHydratedWorkspaces: input.hasHydratedWorkspaces ?? true,
    hasRestoredCachedDirectory: input.hasRestoredCachedDirectory ?? true,
    recovery: input.recovery ?? { kind: "checking" },
  });
}

const recoverable = {
  kind: "recoverable",
  recovery: {
    kind: "recoverable",
    workspaceId: "workspace-1",
    workspaceName: "Feature branch",
    action: "restore",
    branch: "feature",
  },
  phase: "ready",
  error: null,
} as const satisfies WorkspaceRecoveryModel;

describe("archived workspace history routing", () => {
  it("opens explicit history inside the archived gate without mounting writable workspace content", () => {
    const state = resolve({ recovery: recoverable });
    expect(
      resolveArchivedWorkspaceHistoryAgentId({
        state,
        target: { kind: "agent", agentId: "closed-by-workspace-archive" },
      }),
    ).toBe("closed-by-workspace-archive");
    expect(shouldMountWorkspaceContent({ workspace: null, state })).toBe(false);
    expect(
      resolveArchivedWorkspaceHistoryAgentId({
        state,
        target: { kind: "file", path: "/repo/notes.md" },
      }),
    ).toBeNull();
    expect(resolveArchivedWorkspaceHistoryAgentId({ state, target: null })).toBeNull();
  });

  it("keeps history navigation out of active, offline, and restoring workspace gates", () => {
    const target = { kind: "agent", agentId: "history" } as const;
    const states = [
      resolve({ workspace: createWorkspaceDescriptor() }),
      resolve({ connectionStatus: "offline", recovery: recoverable }),
      resolve({ recovery: { ...recoverable, phase: "restoring" } }),
      resolve({ recovery: { kind: "checking" } }),
    ];
    for (const state of states) {
      expect(resolveArchivedWorkspaceHistoryAgentId({ state, target })).toBeNull();
    }
    expect(
      resolveArchivedWorkspaceHistoryAgentId({
        state: resolve({ recovery: { ...recoverable, phase: "failed", error: "Cannot restore" } }),
        target,
      }),
    ).toBe("history");
  });
});

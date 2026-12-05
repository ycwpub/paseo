import { describe, expect, it } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { shouldMountWorkspaceContent, type WorkspaceRouteState } from "./workspace-route-state";

function createWorkspaceDescriptor(): WorkspaceDescriptor {
  return {
    id: "workspace-1",
    createdAt: null,
    lastUserMessageAt: null,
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

describe("shouldMountWorkspaceContent", () => {
  it("only mounts the workspace-dependent tree after the route is ready", () => {
    const ready: WorkspaceRouteState = { kind: "ready" };
    const reconnecting: WorkspaceRouteState = {
      kind: "reconnecting",
      hostName: "Laptop",
      connectionStatus: "offline",
      lastError: "transport closed",
      helloRejection: null,
    };
    const loading: WorkspaceRouteState = {
      kind: "loading",
      hostName: "Laptop",
      waitingFor: "cache",
    };

    expect(
      shouldMountWorkspaceContent({ workspace: createWorkspaceDescriptor(), state: ready }),
    ).toBe(true);
    expect(
      shouldMountWorkspaceContent({ workspace: createWorkspaceDescriptor(), state: reconnecting }),
    ).toBe(false);
    expect(shouldMountWorkspaceContent({ workspace: null, state: loading })).toBe(false);
  });
});

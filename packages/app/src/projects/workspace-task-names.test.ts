import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import { clearWorkspaceArchivePending } from "@/contexts/session-workspace-upserts";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { archiveWorkspaceOptimistically } from "@/workspace/workspace-archive";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

// Keep archive intents and the real Session Store; isolate host transports and plugin startup.
vi.mock("@/runtime/host-runtime", async () => {
  const { useSessionStore: sessionStore } = await import("@/stores/session-store");
  const runtime = {
    acceptWorkspaceSnapshots: (serverId: string, snapshots: readonly WorkspaceDescriptor[]) => {
      sessionStore.getState().setWorkspaces(serverId, (previous) => {
        const next = new Map(previous);
        for (const snapshot of snapshots) next.set(snapshot.id, snapshot);
        return next;
      });
    },
    removeWorkspaceSnapshot: (serverId: string, workspaceId: string) => {
      sessionStore.getState().setWorkspaces(serverId, (previous) => {
        const next = new Map(previous);
        next.delete(workspaceId);
        return next;
      });
    },
  };
  return { getHostRuntimeStore: () => runtime };
});

const PROJECT_ID = "prj_task_project";
const SERVER_ID = "task-workspaces";
const FIRST_ID = "e73171d0-6bfe-4c3c-ae27-78cc078f5481";
const SECOND_ID = "1d64f71d-9837-43bb-9d64-9558ec986d52";

function legacyWorkspace(id: string): WorkspaceDescriptor {
  return {
    id,
    projectId: PROJECT_ID,
    projectDisplayName: "任务项目",
    projectRootPath: `/projects/${PROJECT_ID}`,
    workspaceDirectory: `/projects/${PROJECT_ID}`,
    projectKind: "directory",
    workspaceKind: "directory",
    name: PROJECT_ID,
    title: null,
    createdAt: null,
    lastUserMessageAt: null,
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

const sidebarEntry = (workspace: WorkspaceDescriptor) =>
  createSidebarWorkspaceEntry({ serverId: SERVER_ID, workspace });

describe("legacy managed workspace names", () => {
  it("distinguishes untitled workspaces without changing their identity or stored names", () => {
    const first = legacyWorkspace(FIRST_ID);
    const second = legacyWorkspace(SECOND_ID);
    const entries = [first, second].map(sidebarEntry);

    expect(entries.map((entry) => entry.name)).toEqual([
      "任务项目 · e73171d0",
      "任务项目 · 1d64f71d",
    ]);
    expect(entries.map((entry) => entry.workspaceId)).toEqual([first.id, second.id]);
    expect(entries.map((entry) => entry.title)).toEqual([null, null]);
    expect(first.name).toBe(PROJECT_ID);
    expect(sidebarEntry(first).name).toBe(entries[0]!.name);
  });

  it("uses a custom project name when the project has been renamed", () => {
    expect(sidebarEntry({ ...legacyWorkspace(FIRST_ID), projectCustomName: "告警排查" }).name).toBe(
      "告警排查 · e73171d0",
    );
  });

  it("preserves explicit workspace titles even when they equal the project ID", () => {
    expect(sidebarEntry({ ...legacyWorkspace(FIRST_ID), title: PROJECT_ID })).toMatchObject({
      name: PROJECT_ID,
      title: PROJECT_ID,
    });
  });

  it("preserves task summaries and ordinary directory names", () => {
    const named = { ...legacyWorkspace(FIRST_ID), name: "排查支付超时" };
    const ordinary = { ...legacyWorkspace(SECOND_ID), name: "paseo", projectId: "paseo" };
    expect(sidebarEntry(named).name).toBe(named.name);
    expect(sidebarEntry(ordinary).name).toBe(ordinary.name);
  });
});

describe("archiving identical legacy workspaces", () => {
  beforeEach(() => {
    useSessionStore.getState().initializeSession(SERVER_ID, {} as DaemonClient);
  });

  afterEach(() => {
    for (const workspaceId of [FIRST_ID, SECOND_ID]) {
      clearWorkspaceArchivePending({ serverId: SERVER_ID, workspaceId });
    }
    useSessionStore.setState({ sessions: {} });
  });

  it("removes only the selected ID and leaves a distinguishable sibling after the host confirms", async () => {
    const first = legacyWorkspace(FIRST_ID);
    const sibling = legacyWorkspace(SECOND_ID);
    getHostRuntimeStore().acceptWorkspaceSnapshots(SERVER_ID, [first, sibling]);
    let releaseArchive!: () => void;
    const response = new Promise<{ error: null }>((resolve) => {
      releaseArchive = () => resolve({ error: null });
    });
    const archiveWorkspace = vi.fn(async (_id: string) => response);
    const storedWorkspaces = () => useSessionStore.getState().sessions[SERVER_ID]!.workspaces;

    const archive = archiveWorkspaceOptimistically({
      client: { archiveWorkspace },
      workspace: { serverId: SERVER_ID, workspaceId: first.id },
    });
    expect(archiveWorkspace).toHaveBeenCalledExactlyOnceWith(first.id);
    expect(storedWorkspaces().get(first.id)).toBeUndefined();
    expect(storedWorkspaces().get(sibling.id)).toEqual(sibling);

    releaseArchive();
    await archive;
    getHostRuntimeStore().acceptWorkspaceSnapshots(SERVER_ID, [sibling]);
    expect(storedWorkspaces().get(first.id)).toBeUndefined();
    expect(
      [...storedWorkspaces().values()].map((workspace) => sidebarEntry(workspace).name),
    ).toEqual(["任务项目 · 1d64f71d"]);
  });
});

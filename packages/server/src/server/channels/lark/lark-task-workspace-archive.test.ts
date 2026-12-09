import pino from "pino";
import { expect, test, vi } from "vitest";
import {
  archiveLarkTaskWorkspace,
  type LarkTaskWorkspaceArchiveHost,
} from "./lark-task-workspace-archive.js";

function harness() {
  const host: LarkTaskWorkspaceArchiveHost = {
    getWorkspace: vi.fn(async () => ({ archivedAt: null, pinnedAt: null, kind: "directory" })),
    listLiveAgents: vi.fn(() => [{ id: "task-agent", workspaceId: "task-workspace" }]),
    listStoredAgents: vi.fn(async () => [{ id: "task-agent" }]),
    hasResources: vi.fn(async () => false),
    archiveWorkspace: vi.fn(async () => undefined),
  };
  const input = {
    agentId: "task-agent",
    createdWorkspaceId: "task-workspace",
    host,
    logger: pino({ level: "silent" }),
  };
  return { host, input };
}

test("archives a task-created workspace through the normal workspace archive entry", async () => {
  const { host, input } = harness();
  await archiveLarkTaskWorkspace(input);
  expect(host.archiveWorkspace).toHaveBeenCalledWith("task-workspace", undefined);
});

test("retains a workspace when the task policy changes after agent archival", async () => {
  const { host, input } = harness();
  const revalidate = vi.fn(async () => false);
  await archiveLarkTaskWorkspace({ ...input, revalidate });
  expect(revalidate).toHaveBeenCalledOnce();
  expect(host.archiveWorkspace).not.toHaveBeenCalled();
});

test("does not archive a workspace the processor was explicitly bound to", async () => {
  const { host, input } = harness();
  await archiveLarkTaskWorkspace({ ...input, createdWorkspaceId: null });
  expect(host.getWorkspace).not.toHaveBeenCalled();
  expect(host.archiveWorkspace).not.toHaveBeenCalled();
});

test.each(["live", "stored"])(
  "preserves a workspace with another %s agent, including archived history",
  async (source) => {
    const { host, input } = harness();
    if (source === "live") {
      vi.mocked(host.listLiveAgents).mockReturnValue([
        { id: "task-agent", workspaceId: "task-workspace" },
        { id: "other-agent", workspaceId: "task-workspace" },
      ]);
    } else {
      vi.mocked(host.listStoredAgents).mockResolvedValue([{ id: "other-agent" }]);
    }
    await archiveLarkTaskWorkspace(input);
    expect(host.archiveWorkspace).not.toHaveBeenCalled();
  },
);

test("ignores agents in a sibling workspace sharing the directory", async () => {
  const { host, input } = harness();
  vi.mocked(host.listLiveAgents).mockReturnValue([{ id: "other-agent", workspaceId: "sibling" }]);
  await archiveLarkTaskWorkspace(input);
  expect(host.archiveWorkspace).toHaveBeenCalledOnce();
});

test("preserves a workspace with another terminal, service or browser connection", async () => {
  const { host, input } = harness();
  vi.mocked(host.hasResources).mockResolvedValue(true);
  await archiveLarkTaskWorkspace(input);
  expect(host.archiveWorkspace).not.toHaveBeenCalled();
});

test.each([
  null,
  { archivedAt: "date", pinnedAt: null, kind: "directory" },
  { archivedAt: null, pinnedAt: "date", kind: "directory" },
  { archivedAt: null, pinnedAt: null, kind: "worktree" },
])(
  "does not archive missing, pinned, already archived or worktree records: %j",
  async (workspace) => {
    const { host, input } = harness();
    vi.mocked(host.getWorkspace).mockResolvedValue(workspace);
    await archiveLarkTaskWorkspace(input);
    expect(host.archiveWorkspace).not.toHaveBeenCalled();
  },
);

test("an enumeration failure retains the workspace without failing an already delivered task", async () => {
  const { host, input } = harness();
  vi.mocked(host.listStoredAgents).mockRejectedValue(new Error("unavailable"));
  await expect(archiveLarkTaskWorkspace(input)).resolves.toBeUndefined();
  expect(host.archiveWorkspace).not.toHaveBeenCalled();
});

test("rechecks a pin changed during resource enumeration", async () => {
  const { host, input } = harness();
  vi.mocked(host.hasResources).mockImplementation(async () => {
    vi.mocked(host.getWorkspace).mockResolvedValue({
      archivedAt: null,
      pinnedAt: "just-pinned",
      kind: "directory",
    });
    return false;
  });
  await archiveLarkTaskWorkspace(input);
  expect(host.archiveWorkspace).not.toHaveBeenCalled();
});

test("preserves a stored-only agent imported during resource enumeration", async () => {
  const { host, input } = harness();
  vi.mocked(host.hasResources).mockImplementation(async () => {
    vi.mocked(host.listStoredAgents).mockResolvedValue([{ id: "other-agent" }]);
    return false;
  });
  await archiveLarkTaskWorkspace(input);
  expect(host.archiveWorkspace).not.toHaveBeenCalled();
});

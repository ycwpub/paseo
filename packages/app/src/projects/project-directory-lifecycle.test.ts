import { expect, it, vi } from "vitest";
import { listLifecycleProjectDirectory } from "./project-directory-lifecycle";

it("explicitly requests archived projects on capable hosts and preserves incremental sync", async () => {
  const payload = { projects: [{ projectId: "empty", projectArchivedAt: "2026-12-09T00:00:00Z" }] };
  const client = {
    getLastServerInfoMessage: () => ({ features: { projectLifecycle: true } }),
    listProjects: vi.fn(async (_options?: unknown) => payload),
  };
  const sync = { generation: "all-projects", afterSeq: 5 };
  expect(await listLifecycleProjectDirectory(client, { sync })).toBe(payload);
  expect(client.listProjects).toHaveBeenCalledExactlyOnceWith({ includeArchived: true, sync });
});

it("keeps established project-list requests unchanged on older hosts", async () => {
  const client = {
    getLastServerInfoMessage: () => ({
      features: { projectLifecycle: false, projectRemove: true },
    }),
    listProjects: vi.fn(async (_options?: unknown) => ({ projects: [] })),
  };
  await listLifecycleProjectDirectory(client);
  expect(client.listProjects).toHaveBeenCalledExactlyOnceWith(undefined);
});

import { expect, it } from "vitest";
import { buildLifecycleProjects } from "./project-summaries";
import type { ProjectDescriptor } from "@/stores/session-store";

it("hides archived placements by default but preserves empty archived projects for history", () => {
  const active: ProjectDescriptor = {
    projectId: "active",
    projectKey: "shared",
    projectDisplayName: "Example",
    projectCustomName: null,
    projectRootPath: "/active",
    projectKind: "git",
  };
  const archived = { ...active, projectId: "archived", projectArchivedAt: "2026-12-09T00:00:00Z" };
  const hosts = [
    { serverId: "a", serverName: "A", isOnline: true, workspaces: [], projects: [active] },
    { serverId: "b", serverName: "B", isOnline: true, workspaces: [], projects: [archived] },
  ];
  expect(
    buildLifecycleProjects({ hosts }).projects[0]?.hosts.map((host) => host.projectId),
  ).toEqual(["active"]);
  const history = buildLifecycleProjects({ hosts, includeArchived: true });
  expect(history.projects[0]?.hosts).toHaveLength(2);
  expect(history.projects[0]?.hosts.find((host) => host.projectId === "archived")).toMatchObject({
    projectArchivedAt: archived.projectArchivedAt,
    workspaceCount: 0,
  });
});

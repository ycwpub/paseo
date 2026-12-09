import { expect, it } from "vitest";
import { buildFeatureWorkspaceStructureProjects } from "./feature-workspace-structure";
import type { ProjectDescriptor } from "@/stores/session-store";

it("keeps archived project placements out of active shared selectors, including empty projects", () => {
  const base: ProjectDescriptor = {
    projectId: "active",
    projectKey: "shared",
    projectDisplayName: "Example",
    projectCustomName: null,
    projectRootPath: "/active",
    projectKind: "git",
  };
  const projects = buildFeatureWorkspaceStructureProjects({
    sessions: [
      { serverId: "a", projects: [base], workspaces: [] },
      {
        serverId: "b",
        projects: [{ ...base, projectId: "archived", projectArchivedAt: "2026-12-09T00:00:00Z" }],
        workspaces: [],
      },
    ],
  });
  expect(projects[0]?.hosts.map((host) => host.projectId)).toEqual(["active"]);
});

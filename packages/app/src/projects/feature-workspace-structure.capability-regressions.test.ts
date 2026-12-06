import { describe, expect, test } from "vitest";
import type { ProjectDescriptor } from "@/stores/session-store";
import { selectWorkspaceStructureProjects } from "@/stores/session-store-hooks/selectors";
import { buildFeatureWorkspaceStructureProjects } from "./feature-workspace-structure";
import { getHostProjectSourceDirectory } from "./host-project-model";

describe("Project source projection", () => {
  test("keeps the registered Git directory when the store supplies a one-shot iterator", () => {
    const descriptor: ProjectDescriptor = {
      projectId: "prj_git",
      projectKey: null,
      projectDisplayName: "Existing Git Project",
      projectCustomName: null,
      projectRootPath: "/home/user/.paseo/projects/prj_git",
      projectSourceDirectory: "/repos/app/packages/api",
      projectKind: "git",
    };
    const projects = new Map([[descriptor.projectId, descriptor]]);
    const [project] = buildFeatureWorkspaceStructureProjects({
      sessions: [{ serverId: "host-a", projects: projects.values(), workspaces: [] }],
    });

    expect(getHostProjectSourceDirectory(project!, "host-a")).toBe("/repos/app/packages/api");
    expect(project!.hosts[0]!.iconWorkingDir).toBe(descriptor.projectRootPath);
  });

  test("projects host-local sources and hierarchy through the real store selector", () => {
    const parent: ProjectDescriptor = {
      projectId: "prj_parent",
      projectKey: null,
      projectDisplayName: "Multiple directories",
      projectCustomName: null,
      projectRootPath: "/home/user/.paseo/projects/prj_parent",
      projectSourceDirectory: "/home/user/.paseo/projects/prj_parent",
      projectDirectoryless: true,
      projectKind: "non_git",
    };
    const child: ProjectDescriptor = {
      projectId: "prj_child",
      parentProjectId: parent.projectId,
      projectKey: "remote:example/app",
      projectDisplayName: "App",
      projectCustomName: null,
      projectRootPath: "/home/user/.paseo/projects/prj_child",
      projectSourceDirectory: "/repos/app/packages/api",
      projectKind: "git",
    };
    const remote: ProjectDescriptor = {
      ...child,
      projectId: "prj_remote",
      parentProjectId: null,
      projectRootPath: "/remote/.paseo/projects/prj_remote",
      projectSourceDirectory: "/remote/repos/app/packages/api",
    };
    const projects = selectWorkspaceStructureProjects(
      {
        sessions: {
          "host-a": {
            projects: new Map([
              [parent.projectId, parent],
              [child.projectId, child],
            ]),
            workspaces: new Map(),
          },
          "host-b": {
            projects: new Map([[remote.projectId, remote]]),
            workspaces: new Map(),
          },
        },
      },
      ["host-a", "host-b"],
    );
    const parentProject = projects.find(
      (project) => project.projectName === parent.projectDisplayName,
    )!;
    const childProject = projects.find((project) => project.projectKey === child.projectKey)!;

    expect(getHostProjectSourceDirectory(parentProject, "host-a")).toBe(parent.projectRootPath);
    expect(getHostProjectSourceDirectory(childProject, "host-a")).toBe(
      child.projectSourceDirectory,
    );
    expect(getHostProjectSourceDirectory(childProject, "host-b")).toBe(
      remote.projectSourceDirectory,
    );
    expect(childProject).toMatchObject({ parentViewKey: parentProject.viewKey });
    expect(parentProject.hosts[0]!.worktreeSupport).toBe("unsupported");
    expect(childProject.hosts.map((host) => host.worktreeSupport)).toEqual([
      "supported",
      "supported",
    ]);
  });
});

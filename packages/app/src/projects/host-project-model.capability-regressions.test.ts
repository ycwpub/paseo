import { describe, expect, test } from "vitest";
import { normalizeWorkspaceDescriptor } from "@/stores/session-store";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import {
  getHostProjectSourceDirectory,
  getProjectDescriptorSourceDirectory,
  hostProjectFromRoute,
  hostProjectFromWorkspace,
} from "./host-project-model";

describe("Workspace Project source projection", () => {
  test("uses the registered source directory before the Project list is hydrated", () => {
    const workspace = normalizeWorkspaceDescriptor({
      id: "wks_a",
      projectId: "prj_a",
      projectDisplayName: "App",
      projectRootPath: "/home/user/.paseo/projects/prj_a",
      projectSourceDirectory: "/repos/app/packages/api",
      workspaceDirectory: "/home/user/.paseo/worktrees/app/task/packages/api",
      projectKind: "git",
      workspaceKind: "worktree",
      name: "task",
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    });
    const project = hostProjectFromWorkspace({ serverId: "host-a", workspace });

    expect(getHostProjectSourceDirectory(project!, "host-a")).toBe("/repos/app/packages/api");
    expect(project!.hosts[0]!.iconWorkingDir).toBe(workspace.projectRootPath);
  });

  test.each([
    {
      name: "single-directory Git subproject",
      projectRootPath: "/home/user/.paseo/projects/prj_a",
      projectSourceDirectory: "/repos/app/packages/api",
      expected: "/repos/app/packages/api",
    },
    {
      name: "multiple-directory Project managed cwd",
      projectRootPath: "/home/user/.paseo/projects/prj_a",
      projectSourceDirectory: "/home/user/.paseo/projects/prj_a",
      expected: "/home/user/.paseo/projects/prj_a",
    },
    {
      name: "legacy repository path",
      projectRootPath: "/repos/legacy/packages/api",
      projectSourceDirectory: undefined,
      expected: "/repos/legacy/packages/api",
    },
  ])("keeps $name in the added Project's new-workspace route", (input) => {
    const route = buildNewWorkspaceRoute({
      serverId: "host-a",
      projectId: "prj_a",
      sourceDirectory: getProjectDescriptorSourceDirectory(input),
    });
    const params = new URL(route, "https://paseo.test").searchParams;
    const project = hostProjectFromRoute({
      serverId: "host-a",
      projectId: params.get("projectId")!,
      sourceDirectory: params.get("dir")!,
    });

    expect(params.get("dir")).toBe(input.expected);
    expect(getHostProjectSourceDirectory(project!, "host-a")).toBe(input.expected);
  });
});

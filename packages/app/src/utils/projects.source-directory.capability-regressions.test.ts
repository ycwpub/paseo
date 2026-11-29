import { describe, expect, test } from "vitest";
import { buildProjects } from "./projects";

describe("Project source directory", () => {
  test("uses a single-directory Project's selected source directory instead of its artifact path", () => {
    const result = buildProjects({
      hosts: [
        {
          serverId: "host-a",
          serverName: "Host A",
          isOnline: true,
          projects: [
            {
              projectId: "prj_a",
              projectKey: "local-a",
              projectDisplayName: "acme/app",
              projectCustomName: null,
              projectRootPath: "/home/user/.paseo/projects/prj_a",
              projectSourceDirectory: "/workspace/selected-project",
              projectKind: "git",
            },
          ],
          workspaces: [],
        },
      ],
    });

    expect(result.projects[0]?.hosts[0]).toMatchObject({
      projectPath: "/home/user/.paseo/projects/prj_a",
      repoRoot: "/workspace/selected-project",
    });
  });
});

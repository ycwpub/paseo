import { describe, expect, it } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import {
  resolveFilesPanelDirectoryScopes,
  resolveFilesPanelPath,
} from "./files-panel-directory-scopes";

function workspace(overrides: Partial<WorkspaceDescriptor> = {}): WorkspaceDescriptor {
  return {
    id: "wks_test",
    projectId: "prj_test",
    projectDisplayName: "Paseo",
    projectCustomName: null,
    projectRootPath: "/Users/test/.paseo/projects/prj_test",
    workspaceDirectory: "/Users/test/code/paseo",
    projectKind: "directory",
    workspaceKind: "directory",
    name: "main",
    status: "done",
    createdAt: null,
    lastUserMessageAt: null,
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
    ...overrides,
  };
}

describe("resolveFilesPanelDirectoryScopes", () => {
  it("uses the single project directory for project-directory and Agent knowledge scopes", () => {
    const scopes = resolveFilesPanelDirectoryScopes({
      workspace: workspace(),
      projectConfig: {
        directoryMode: "single",
        directories: {
          project: ["～/python/code.byted.org/life_service/com4settle_python"],
          indexSkill: ["agents"],
        },
      },
    });

    expect(scopes.find((scope) => scope.id === "project")?.roots).toEqual([
      "/Users/test/.paseo/projects/prj_test",
    ]);
    expect(scopes.find((scope) => scope.id === "projectDirectories")?.roots).toEqual([
      "~/python/code.byted.org/life_service/com4settle_python",
    ]);
    expect(scopes.find((scope) => scope.id === "agentKnowledge")?.roots).toEqual([
      "~/python/code.byted.org/life_service/com4settle_python/agents",
      "~/python/code.byted.org/life_service/com4settle_python/.agents",
      "~/python/code.byted.org/life_service/com4settle_python/.agent",
      "~/python/code.byted.org/life_service/com4settle_python/.claude",
      "~/python/code.byted.org/life_service/com4settle_python/.codex",
      "~/python/code.byted.org/life_service/com4settle_python/.trae",
    ]);
  });

  it("shows the default single project directory from Project configuration semantics", () => {
    const scopes = resolveFilesPanelDirectoryScopes({
      workspace: workspace(),
      projectConfig: undefined,
    });

    expect(scopes.find((scope) => scope.id === "projectDirectories")?.roots).toEqual([
      "/Users/test/code/paseo",
    ]);
  });

  it("uses the registered single project directory when the workspace path is empty", () => {
    const scopes = resolveFilesPanelDirectoryScopes({
      workspace: workspace({
        workspaceDirectory: "",
        projectSourceDirectory: "/Users/test/code/single-project",
      }),
      projectConfig: undefined,
    });

    expect(scopes.find((scope) => scope.id === "projectDirectories")?.roots).toEqual([
      "/Users/test/code/single-project",
    ]);
  });

  it("splits the explorer into the five Project-aware directory scopes", () => {
    expect(
      resolveFilesPanelDirectoryScopes({
        workspace: workspace(),
        projectConfig: {
          directoryMode: "multiple",
          directories: {
            project: ["/Users/test/code/api", "/Users/test/code/web"],
            knowledge: ["/Users/test/docs"],
            indexSkill: ["/Users/test/indexes"],
          },
          knowledge: {
            general: [
              { type: "local-directory", source: "/Users/test/shared-knowledge" },
              { type: "cloud-document", source: "https://example.com/doc" },
            ],
          },
        },
      }),
    ).toEqual([
      {
        id: "project",
        label: "Project 产物目录",
        roots: ["/Users/test/.paseo/projects/prj_test"],
      },
      {
        id: "workspace",
        label: "Workspace 目录",
        roots: ["/Users/test/.paseo/projects/prj_test/workspaces/wks_test"],
      },
      {
        id: "projectDirectories",
        label: "项目目录",
        roots: ["/Users/test/code/api", "/Users/test/code/web"],
      },
      {
        id: "projectKnowledge",
        label: "Project 知识",
        roots: [
          "/Users/test/.paseo/projects/prj_test/knowledge",
          "/Users/test/docs",
          "/Users/test/shared-knowledge",
        ],
      },
      {
        id: "agentKnowledge",
        label: "Agent 知识",
        roots: [
          "/Users/test/indexes",
          "/Users/test/.paseo/projects/prj_test/.agents",
          "/Users/test/.paseo/projects/prj_test/.agent",
          "/Users/test/.paseo/projects/prj_test/.claude",
          "/Users/test/.paseo/projects/prj_test/.codex",
          "/Users/test/.paseo/projects/prj_test/.trae",
        ],
      },
    ]);
  });

  it("keeps every configured multiple-project directory with a full-width home prefix", () => {
    const scopes = resolveFilesPanelDirectoryScopes({
      workspace: workspace({
        workspaceDirectory: "/Users/test/go/src",
      }),
      projectConfig: {
        directoryMode: "multiple",
        directories: {
          project: ["～/go/src", "～/python"],
        },
      },
    });

    expect(scopes.find((scope) => scope.id === "projectDirectories")?.roots).toEqual([
      "~/go/src",
      "~/python",
    ]);
  });

  it("uses the absolute managed Workspace path for the default directory", () => {
    const scopes = resolveFilesPanelDirectoryScopes({
      workspace: workspace(),
      projectConfig: {
        directories: {
          workspaceData: [
            "~/.paseo/projects/{{projectId}}/workspaces/{{workspaceId}}",
            "~/.paseo/projects/{{projectId}}/workspaces/{{workspaceId}}",
          ],
        },
      },
    });

    expect(scopes.find((scope) => scope.id === "workspace")?.roots).toEqual([
      "/Users/test/.paseo/projects/prj_test/workspaces/wks_test",
    ]);
  });

  it("does not use the managed Project path when no project directory is configured", () => {
    const scopes = resolveFilesPanelDirectoryScopes({
      workspace: workspace(),
      projectConfig: {
        directoryMode: "multiple",
        directories: {
          project: [],
        },
      },
    });

    expect(scopes.find((scope) => scope.id === "project")?.roots).toEqual([
      "/Users/test/.paseo/projects/prj_test",
    ]);
    expect(scopes.find((scope) => scope.id === "projectDirectories")?.roots).toEqual([]);
  });

  it("resolves configured Git project directories under the managed repos directory", () => {
    const scopes = resolveFilesPanelDirectoryScopes({
      workspace: workspace(),
      projectConfig: {
        directoryMode: "multiple",
        directories: {
          project: [
            {
              type: "git-repository",
              repository: "git@example.com:team/service.git",
              branch: "main",
              directory: "service-main",
            },
          ],
        },
      },
    });

    expect(scopes.find((scope) => scope.id === "projectDirectories")?.roots).toEqual([
      "/Users/test/.paseo/projects/prj_test/repos/service-main",
    ]);
  });
});

describe("resolveFilesPanelPath", () => {
  const buildAbsolutePath = ({
    workspaceRoot,
    entryPath,
  }: {
    workspaceRoot: string;
    entryPath: string;
  }) => `${workspaceRoot}/${entryPath}`;

  it("keeps workspace-relative paths for the active project directory", () => {
    expect(
      resolveFilesPanelPath({
        root: "/repo/app",
        workspaceDirectory: "/repo/app",
        entryPath: "src/index.ts",
        buildAbsolutePath,
      }),
    ).toBe("src/index.ts");
  });

  it("uses absolute paths for files outside the active project directory", () => {
    expect(
      resolveFilesPanelPath({
        root: "/repo/docs",
        workspaceDirectory: "/repo/app",
        entryPath: "README.md",
        buildAbsolutePath,
      }),
    ).toBe("/repo/docs/README.md");
  });
});

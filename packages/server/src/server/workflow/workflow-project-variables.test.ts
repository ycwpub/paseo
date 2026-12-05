import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveWorkflowProjectVariables } from "./workflow-project-variables.js";
import { resolveGlobalProjectConfigPath } from "../project/project-config-storage.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("resolveWorkflowProjectVariables", () => {
  it("loads variables from the most specific active Project containing the Agent cwd", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-workflow-project-"));
    tempDirs.push(home);
    const projectRoot = join(home, "project");
    const nestedProjectRoot = join(projectRoot, "services", "checkout");
    const cwd = join(nestedProjectRoot, "src");
    await mkdir(cwd, { recursive: true });
    await writeFile(
      join(projectRoot, "paseo.json"),
      JSON.stringify({ project: { variables: { serviceName: "root" } } }),
    );
    await writeFile(
      join(nestedProjectRoot, "paseo.json"),
      JSON.stringify({
        project: {
          variables: {
            serviceName: "checkout",
            owner: "payments",
          },
        },
      }),
    );

    const variables = await resolveWorkflowProjectVariables({
      cwd,
      projectRegistry: {
        list: async () =>
          [
            {
              projectId: "root",
              rootPath: projectRoot,
              archivedAt: null,
            },
            {
              projectId: "checkout",
              rootPath: nestedProjectRoot,
              archivedAt: null,
            },
          ] as never,
      },
    });

    expect(variables).toEqual({
      serviceName: "checkout",
      owner: "payments",
    });
  });

  it("falls back to the Agent cwd when it is not registered yet", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "paseo-workflow-project-"));
    tempDirs.push(projectRoot);
    await writeFile(
      join(projectRoot, "paseo.json"),
      JSON.stringify({ project: { variables: { environment: "test" } } }),
    );

    await expect(
      resolveWorkflowProjectVariables({
        cwd: projectRoot,
        projectRegistry: { list: async () => [] },
      }),
    ).resolves.toEqual({ environment: "test" });
  });

  it("loads variables for a directoryless multiple-directory Project from PASEO_HOME", async () => {
    const paseoHome = await mkdtemp(join(tmpdir(), "paseo-workflow-home-"));
    tempDirs.push(paseoHome);
    const projectRoot = await mkdtemp(join(tmpdir(), "paseo-workflow-source-"));
    tempDirs.push(projectRoot);
    const cwd = join(projectRoot, "src");
    await mkdir(cwd, { recursive: true });
    const project = {
      projectId: "prj_multiple",
      rootPath: null,
      archivedAt: null,
    };
    const configPath = resolveGlobalProjectConfigPath(paseoHome, project.projectId);
    await mkdir(join(configPath, ".."), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        project: {
          directoryMode: "multiple",
          directories: { project: [projectRoot] },
          variables: { serviceName: "checkout" },
        },
      }),
    );

    const variables = await resolveWorkflowProjectVariables({
      cwd,
      paseoHome,
      projectRegistry: {
        list: async () => [project] as never,
      },
    });

    expect(variables).toEqual({ serviceName: "checkout" });
  });

  it("uses managed config across repositories and selects the most specific active configured root", async () => {
    const paseoHome = await mkdtemp(join(tmpdir(), "paseo-workflow-multi-roots-"));
    tempDirs.push(paseoHome);
    const firstRepo = join(paseoHome, "repo-a");
    const secondRepo = join(paseoHome, "repo-b");
    const nestedRoot = join(secondRepo, "services", "checkout");
    await Promise.all([firstRepo, nestedRoot].map((root) => mkdir(root, { recursive: true })));
    await writeFile(
      join(secondRepo, "paseo.json"),
      JSON.stringify({ project: { variables: { owner: "wrong-repository-config" } } }),
    );
    const projects = [
      { projectId: "shared", rootPath: null, archivedAt: null },
      { projectId: "nested", rootPath: null, archivedAt: null },
      { projectId: "disabled", rootPath: null, archivedAt: null },
      { projectId: "archived", rootPath: null, archivedAt: "2026-12-01T00:00:00.000Z" },
    ];
    const configs = [
      { directories: { project: [firstRepo, secondRepo] }, variables: { owner: "shared" } },
      { directories: { project: [nestedRoot] }, variables: { owner: "nested" } },
      {
        directories: { project: [{ path: nestedRoot, enabled: false }] },
        variables: { owner: "disabled" },
      },
      { directories: { project: [nestedRoot] }, variables: { owner: "archived" } },
    ];
    await Promise.all(
      projects.map(async (project, index) => {
        const configPath = resolveGlobalProjectConfigPath(paseoHome, project.projectId);
        await mkdir(join(configPath, ".."), { recursive: true });
        await writeFile(
          configPath,
          JSON.stringify({
            project: { directoryMode: "multiple", ...configs[index] },
          }),
        );
      }),
    );
    const projectRegistry = { list: async () => projects as never };

    await expect(
      resolveWorkflowProjectVariables({
        cwd: firstRepo,
        paseoHome,
        projectRegistry,
      }),
    ).resolves.toEqual({ owner: "shared" });
    await expect(
      resolveWorkflowProjectVariables({
        cwd: secondRepo,
        paseoHome,
        projectRegistry,
      }),
    ).resolves.toEqual({ owner: "shared" });
    await expect(
      resolveWorkflowProjectVariables({
        cwd: nestedRoot,
        paseoHome,
        projectRegistry,
      }),
    ).resolves.toEqual({ owner: "nested" });
  });
});

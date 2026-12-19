import { describe, expect, it, vi } from "vitest";
import { ProjectQuietCompletionResolver } from "./project-quiet-completion.js";

const mocks = vi.hoisted(() => ({ read: vi.fn(), subscribe: vi.fn() }));
vi.mock("./project-config-storage.js", () => ({
  readProjectConfigForProject: mocks.read,
  subscribeProjectQuietCompletionChanges: mocks.subscribe,
}));

function configResult(quietCompletion: boolean) {
  return {
    ok: true as const,
    config: { project: { quietCompletion } },
    revision: null,
    configPath: "",
    mode: "single" as const,
  };
}

describe("ProjectQuietCompletionResolver", () => {
  it("maps workspace and cwd to Project config and reacts to quietCompletion changes", async () => {
    const project = { projectId: "p1", rootPath: "/repo", archivedAt: null };
    const workspacesMutation = vi.fn(() => () => {});
    const projectsMutation = vi.fn(() => () => {});
    let onConfigChange: ((projectId: string) => void) | undefined;
    mocks.read.mockResolvedValue(configResult(true));
    mocks.subscribe.mockImplementation((_home: string, listener: (projectId: string) => void) => {
      onConfigChange = listener;
      return () => {};
    });
    const resolver = new ProjectQuietCompletionResolver({
      paseoHome: "/tmp/paseo-quiet-test",
      workspaces: {
        listAll: async () => [
          { workspaceId: "w1", cwd: "/repo/sub", projectId: "p1", archivedAt: null },
        ],
        get: async () => null,
        subscribeToMutations: workspacesMutation,
      } as never,
      projects: {
        list: async () => [project],
        get: async (projectId: string) => (projectId === "p1" ? project : null),
        subscribeToMutations: projectsMutation,
      } as never,
    });
    await resolver.initialize();
    expect(resolver.isSuppressed({ workspaceId: "w1" })).toBe(true);
    expect(resolver.isSuppressed({ cwd: "/repo/sub/deeper" })).toBe(true);
    expect(resolver.isSuppressed({ cwd: "/other" })).toBe(false);
    expect(workspacesMutation).toHaveBeenCalledOnce();
    expect(projectsMutation).toHaveBeenCalledOnce();

    mocks.read.mockResolvedValue(configResult(false));
    onConfigChange?.("p1");
    await vi.waitFor(() => expect(resolver.isSuppressed({ workspaceId: "w1" })).toBe(false));

    mocks.read.mockResolvedValue(configResult(true));
    onConfigChange?.("p1");
    await vi.waitFor(() => expect(resolver.isSuppressed({ cwd: "/repo/sub" })).toBe(true));
  });
});

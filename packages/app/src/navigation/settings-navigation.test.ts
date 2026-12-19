import { beforeEach, describe, expect, test, vi } from "vitest";
import { returnFromSettings } from "./settings-feature-navigation";

const mocks = vi.hoisted(() => ({
  dismissTo: vi.fn(),
  replace: vi.fn(),
  navigateToLastWorkspace: vi.fn(() => false),
}));

vi.mock("expo-router", () => ({
  router: {
    dismissTo: mocks.dismissTo,
    push: vi.fn(),
    replace: mocks.replace,
  },
}));

vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToLastWorkspace: mocks.navigateToLastWorkspace,
}));

describe("returnFromSettings", () => {
  beforeEach(() => {
    mocks.dismissTo.mockReset();
    mocks.replace.mockReset();
    mocks.navigateToLastWorkspace.mockReset();
    mocks.navigateToLastWorkspace.mockReturnValue(false);
  });

  test.each([
    {
      apiPage: { kind: "agent" as const, modelId: "team/model", agent: "claude" as const },
      parent: "/settings/hosts/host-1/providers/ark-1?apiPage=model&modelId=team%2Fmodel",
    },
    {
      apiPage: { kind: "model" as const, modelId: "team/model" },
      parent: "/settings/hosts/host-1/providers/ark-1?apiPage=provider",
    },
    {
      apiPage: undefined,
      parent: "/settings/hosts/host-1/providers",
    },
  ])("returns provider details to their parent: $parent", ({ apiPage, parent }) => {
    returnFromSettings({ kind: "provider", serverId: "host-1", providerId: "ark-1", apiPage });
    expect(mocks.dismissTo).toHaveBeenCalledWith(parent);
  });

  test.each(["model-gateway", "model-aggregator", "model-api"] as const)(
    "returns %s to the Agent 与模型 host section",
    (kind) => {
      returnFromSettings({ kind, serverId: "host-1" });
      expect(mocks.dismissTo).toHaveBeenCalledWith("/settings/hosts/host-1/providers");
    },
  );

  test("returns a host memory detail to the memory content list", () => {
    returnFromSettings({
      kind: "memory",
      serverId: "host-1",
      memoryId: "memory-1",
    });

    expect(mocks.dismissTo).toHaveBeenCalledWith("/settings/hosts/host-1/memories");
  });

  test("returns Assistant memory to its Assistant editor", () => {
    returnFromSettings({
      kind: "assistant-memory",
      serverId: "host-1",
      assistantId: "assistant-1",
    });

    expect(mocks.dismissTo).toHaveBeenCalledWith("/settings/hosts/host-1/assistants/assistant-1");
  });

  test("returns a Project memory detail to its Project memory content list", () => {
    returnFromSettings({
      kind: "memory",
      serverId: "host-1",
      projectId: "project-1",
      memoryId: "memory-1",
    });

    expect(mocks.dismissTo).toHaveBeenCalledWith(
      "/settings/hosts/host-1/projects/project-1/memories",
    );
  });

  test("returns the host memory content list to the first-level memory page", () => {
    returnFromSettings({
      kind: "memory",
      serverId: "host-1",
    });

    expect(mocks.dismissTo).toHaveBeenCalledWith("/settings/hosts/host-1/memory");
  });

  test("returns an instruction template detail to the template list", () => {
    returnFromSettings({
      kind: "instruction-template",
      serverId: "host-1",
      templateId: "template-1",
    });

    expect(mocks.dismissTo).toHaveBeenCalledWith("/settings/hosts/host-1/instruction-templates");
  });

  test("returns the instruction template list to the Agent page", () => {
    returnFromSettings({
      kind: "instruction-templates",
      serverId: "host-1",
    });

    expect(mocks.dismissTo).toHaveBeenCalledWith("/settings/hosts/host-1/agents");
  });

  test("returns the Project 飞书群上下文 page to Project settings", () => {
    returnFromSettings({
      kind: "project-lark-groups",
      serverId: "host-1",
      projectId: "project-1",
    });

    expect(mocks.dismissTo).toHaveBeenCalledWith("/settings/hosts/host-1/projects/project-1");
  });

  test("returns Project 飞书群 create and edit pages to Project settings", () => {
    returnFromSettings({
      kind: "project-lark-group",
      serverId: "host-1",
      projectId: "project-1",
      groupId: "group-1",
    });

    expect(mocks.dismissTo).toHaveBeenCalledWith("/settings/hosts/host-1/projects/project-1");
  });

  test("returns the Project 知识 page to Project settings", () => {
    returnFromSettings({
      kind: "project-knowledge",
      serverId: "host-1",
      projectId: "project-1",
    });

    expect(mocks.dismissTo).toHaveBeenCalledWith("/settings/hosts/host-1/projects/project-1");
  });

  test("returns MCP and Skill editors to their first-level pages", () => {
    returnFromSettings({
      kind: "mcp-server",
      serverId: "host-1",
      mcpServerId: "mcp-1",
    });
    expect(mocks.dismissTo).toHaveBeenLastCalledWith("/settings/hosts/host-1/mcp");

    returnFromSettings({
      kind: "skill",
      serverId: "host-1",
      skillId: "skill-1",
    });
    expect(mocks.dismissTo).toHaveBeenLastCalledWith("/settings/hosts/host-1/skills");
  });

  test("returns custom tool creation and editing to the Host tools list", () => {
    returnFromSettings({ kind: "script-tool", serverId: "host-1" });
    expect(mocks.dismissTo).toHaveBeenLastCalledWith("/settings/hosts/host-1/tools");
    returnFromSettings({ kind: "script-tool", serverId: "host-1", toolId: "new" });
    expect(mocks.dismissTo).toHaveBeenLastCalledWith("/settings/hosts/host-1/tools");
  });
});

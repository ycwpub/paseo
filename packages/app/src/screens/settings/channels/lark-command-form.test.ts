import { describe, expect, it, vi } from "vitest";
import {
  createLarkCommandForm,
  buildLarkCommandInput,
  changeLarkCommandProvider,
  saveLarkCommandForm,
} from "./lark-command-form";

function valid() {
  return {
    ...createLarkCommandForm(null, "bot"),
    name: "日报",
    command: "/report",
    provider: "codex",
    model: "m",
    cwd: "/project",
  };
}
describe("Lark command form", () => {
  it.each([null, "", "   "])(
    "requires a concrete model before creating a Project: %s",
    async (model) => {
      const form = { ...valid(), model };
      expect(() => buildLarkCommandInput(form, "project")).toThrow("请选择具体模型");
      const client = { createDirectorylessProject: vi.fn(), removeProject: vi.fn() };
      const registerProject = vi.fn();
      const persist = vi.fn();
      await expect(
        saveLarkCommandForm({
          form: { ...form, projectMode: "create" },
          projectId: null,
          client,
          supportsDirectorylessProjects: true,
          registerProject,
          unregisterProject: vi.fn(),
          persist,
        }),
      ).rejects.toThrow("请选择具体模型");
      expect(client.createDirectorylessProject).not.toHaveBeenCalled();
      expect(registerProject).not.toHaveBeenCalled();
      expect(persist).not.toHaveBeenCalled();
    },
  );
  it.each([
    { kind: "workspace" as const },
    { kind: "assistant" as const, assistantId: "assistant" },
    { kind: "team" as const, teamId: "team" },
  ])("clears a pinned workspace when creating a Project for $kind", async (target) => {
    const client = {
      createDirectorylessProject: vi.fn().mockResolvedValue({
        error: null,
        project: { projectId: "created", projectRootPath: "/created" },
      }),
      removeProject: vi.fn(),
    };
    const persist = vi.fn().mockResolvedValue(undefined);
    const form = {
      ...valid(),
      target: {
        ...target,
        cwd: "/project",
        projectId: "old-project",
        workspaceId: "old-workspace",
      },
    };
    const args = {
      projectId: "old-project",
      client,
      supportsDirectorylessProjects: true,
      registerProject: vi.fn(),
      unregisterProject: vi.fn(),
      persist,
    };
    await saveLarkCommandForm({ ...args, form });
    expect(persist).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({ ...form.target, model: "m" }),
      }),
    );
    await saveLarkCommandForm({ ...args, form: { ...form, projectMode: "create" } });
    expect(persist).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({
          ...target,
          cwd: "/created",
          projectId: "created",
          workspaceId: null,
          provider: "codex",
          model: "m",
        }),
      }),
    );
    expect(client.createDirectorylessProject).toHaveBeenCalledOnce();
    expect(client.removeProject).not.toHaveBeenCalled();
    expect(form.target.workspaceId).toBe("old-workspace");
  });
  it.each(["c1", "/c1", " /C1 "])("accepts and canonicalizes %s", (command) => {
    expect(buildLarkCommandInput({ ...valid(), command }, "project").command).toBe("c1");
  });
  it("roundtrips description-only edits from canonical server snapshots across repeated reopens", async () => {
    let config = {
      ...buildLarkCommandInput({ ...valid(), command: "/C1" }, "project"),
      command: "c1",
      id: "config",
      createdAt: "2026-12-14T00:00:00.000Z",
      updatedAt: "2026-12-14T00:00:00.000Z",
    };
    const target = config.target;
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      const form = createLarkCommandForm(config, "other-bot");
      expect(form.command).toBe("/c1");
      const description = `说明 ${cycle}`;
      const persist = vi.fn().mockImplementation((input) => {
        Object.assign(config, input);
        return Promise.resolve();
      });
      await saveLarkCommandForm({
        form: { ...form, description },
        projectId: "project",
        client: null,
        supportsDirectorylessProjects: false,
        registerProject: vi.fn(),
        unregisterProject: vi.fn(),
        persist,
      });
      expect(persist).toHaveBeenCalledWith(
        expect.objectContaining({ command: "c1", description, target }),
      );
      expect(config).toMatchObject({ command: "c1", description, botId: "bot", target });
    }
  });
  it.each([
    ["name", 201, "配置名称不能超过 200 个字符"],
    ["description", 2001, "描述不能超过 2000 个字符"],
    ["prompt", 64001, "自定义提示词不能超过 64000 个字符"],
  ] as const)(
    "reports a Chinese %s length error before creating a Project",
    async (field, length, message) => {
      const createDirectorylessProject = vi.fn();
      const persist = vi.fn();
      await expect(
        saveLarkCommandForm({
          form: { ...valid(), [field]: "x".repeat(length), projectMode: "create" },
          projectId: null,
          client: { createDirectorylessProject, removeProject: vi.fn() },
          supportsDirectorylessProjects: true,
          registerProject: vi.fn(),
          unregisterProject: vi.fn(),
          persist,
        }),
      ).rejects.toThrow(message);
      expect(createDirectorylessProject).not.toHaveBeenCalled();
      expect(persist).not.toHaveBeenCalled();
    },
  );
  it("requires explicit bot, provider and project independently of bot defaults", () => {
    expect(() => buildLarkCommandInput(createLarkCommandForm(null, ""), "project")).toThrow("名称");
    expect(() => buildLarkCommandInput({ ...valid(), provider: "" }, "project")).toThrow(
      "Provider",
    );
    expect(() => buildLarkCommandInput({ ...valid(), cwd: "" }, null)).toThrow("项目");
    expect(() => buildLarkCommandInput({ ...valid(), command: "hello world" }, "project")).toThrow(
      "指令",
    );
    expect(buildLarkCommandInput(valid(), "project").target).toMatchObject({
      kind: "workspace",
      projectId: "project",
      provider: "codex",
      workspaceId: null,
    });
  });
  it("preserves edit target and old settings, only clears settings on provider switch", () => {
    const input = buildLarkCommandInput(valid(), "project");
    const config = {
      ...input,
      id: "config",
      createdAt: "now",
      updatedAt: "now",
      target: { ...input.target, model: "old", modeId: "admin", thinkingOptionId: "high" },
    };
    const form = createLarkCommandForm(config, "other-bot");
    expect(form.projectMode).toBe("existing");
    expect(form.botId).toBe("bot");
    expect(changeLarkCommandProvider(form, "codex")).toEqual(form);
    expect(changeLarkCommandProvider(form, "claude")).toMatchObject({
      model: null,
      modeId: null,
      thinkingOptionId: null,
      cwd: "/project",
    });
    expect(buildLarkCommandInput(form, "project").target).toEqual(config.target);
  });
  it("does not create projects when editing an existing binding", async () => {
    const client = { createDirectorylessProject: vi.fn(), removeProject: vi.fn() };
    const persist = vi.fn().mockResolvedValue(undefined);
    await saveLarkCommandForm({
      form: valid(),
      projectId: "project",
      client,
      supportsDirectorylessProjects: true,
      registerProject: vi.fn(),
      unregisterProject: vi.fn(),
      persist,
    });
    expect(client.createDirectorylessProject).not.toHaveBeenCalled();
    expect(persist).toHaveBeenCalledWith(buildLarkCommandInput(valid(), "project"));
  });
  it("validates before project creation and rolls back failed config saves", async () => {
    const client = {
      createDirectorylessProject: vi.fn().mockResolvedValue({
        error: null,
        project: { projectId: "created", projectRootPath: "/created" },
      }),
      removeProject: vi.fn().mockResolvedValue({ removedWorkspaceIds: [] }),
    };
    const registerProject = vi.fn();
    const unregisterProject = vi.fn();
    const persist = vi.fn().mockRejectedValue(new Error("save failed"));
    const args = {
      form: { ...valid(), projectMode: "create" as const, newProjectName: "新项目" },
      projectId: null,
      client,
      supportsDirectorylessProjects: true,
      registerProject,
      unregisterProject,
      persist,
    };
    await expect(
      saveLarkCommandForm({ ...args, form: { ...args.form, name: "" } }),
    ).rejects.toThrow("名称");
    expect(client.createDirectorylessProject).not.toHaveBeenCalled();
    await expect(saveLarkCommandForm(args)).rejects.toThrow("save failed");
    expect(registerProject).toHaveBeenCalledOnce();
    expect(persist.mock.calls[0][0].target).toMatchObject({
      projectId: "created",
      cwd: "/created",
    });
    expect(client.removeProject).toHaveBeenCalledWith("created");
    expect(unregisterProject).toHaveBeenCalledWith("created");
    client.removeProject.mockRejectedValueOnce(new Error("offline"));
    await expect(saveLarkCommandForm(args)).rejects.toThrow("created");
  });
});

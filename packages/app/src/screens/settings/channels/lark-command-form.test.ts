import { describe, expect, it, vi } from "vitest";
import {
  createLarkCommandForm,
  buildLarkCommandInput,
  changeLarkCommandProvider,
  changeLarkCommandTargetMode,
  effectiveLarkCommandConfig,
  openLarkCommandForm,
  saveLarkCommandForm,
} from "./lark-command-form";

function valid() {
  return {
    ...createLarkCommandForm(null, "bot"),
    targetMode: "custom" as const,
    name: "日报",
    command: "/report",
    provider: "codex",
    model: "m",
    cwd: "/project",
  };
}

it("roundtrips task buttons independently of target inheritance and retains identity/Bash drafts", () => {
  const bot = { id: "bot", target: valid().target };
  const model = openLarkCommandForm({ config: null, botId: "bot", bots: [bot] });
  const link = { id: "docs", type: "link" as const, label: "任务文档", url: "https://example.com" };
  for (const actions of [null, [], [link]]) {
    const input = buildLarkCommandInput(
      { ...valid(), targetMode: "inherit", answerCardActions: actions },
      null,
    );
    expect(input.answerCardActions).toEqual(actions);
    expect(
      createLarkCommandForm({ ...input, id: "saved", createdAt: "now", updatedAt: "now" }, "bot")
        .answerCardActions,
    ).toEqual(actions);
  }
  model.setField("answerCardActions", [link]);
  model.setField("processingType", "bash");
  model.setIdentity({ type: "user", accountId: "user" }, { label: "用户" });
  model.setIdentity({ type: "bot", botId: "bot" }, { label: "机器人" });
  model.setField("processingType", "ai");
  expect(model.getState().form.answerCardActions).toEqual([link]);
  expect(() =>
    buildLarkCommandInput({ ...valid(), answerCardActions: [link, link] }, "project"),
  ).toThrow("ID");
  expect(() =>
    buildLarkCommandInput({ ...valid(), answerCardActions: [] }, "project", false),
  ).toThrow("更新主机");
  expect(buildLarkCommandInput(valid(), "project", false)).not.toHaveProperty("answerCardActions");
});

it("roundtrips task review mode and preserves it when switching target", () => {
  const review = {
    enabled: true,
    mode: 1 as const,
    provider: "openai",
    model: "gpt-5",
    maxRounds: 2,
  };
  const input = buildLarkCommandInput(
    { ...valid(), target: { ...valid().target, review } },
    "project",
  );
  expect(input.target.review).toEqual(review);
  const reopened = createLarkCommandForm(
    { ...input, id: "config", createdAt: "now", updatedAt: "now" },
    "bot",
  );
  expect(reopened.target.review).toEqual(review);
  const model = openLarkCommandForm({ config: null, botId: "bot", bots: [] });
  model.setTargetReview(review);
  expect(model.getState().form.target.review).toEqual(review);
  model.setTarget("assistant:a1", { label: "助手" });
  expect(model.getState().form.target.review).toEqual(review);
});

it("saves Bash without requiring a Provider and preserves both processing drafts", () => {
  const form = {
    ...valid(),
    processingType: "bash" as const,
    provider: "",
    prompt: "AI draft",
    bashScript: "  printf '%s' {{message_text}}\n",
  };
  const input = buildLarkCommandInput(form, "project");
  expect(input).toMatchObject({
    processingType: "bash",
    bashScript: form.bashScript,
    prompt: "AI draft",
  });
  expect(input.target.provider).toBeNull();
  const reopened = createLarkCommandForm(
    { ...input, id: "config", createdAt: "now", updatedAt: "now" },
    "bot",
  );
  expect(reopened).toMatchObject({
    processingType: "bash",
    bashScript: form.bashScript,
    prompt: "AI draft",
  });
});

it.each(["", " \t\n"])("rejects empty Bash script %j before saving", (bashScript) => {
  expect(() =>
    buildLarkCommandInput({ ...valid(), processingType: "bash", bashScript }, "project"),
  ).toThrow("请输入 Bash 脚本");
});

it("roundtrips disabled prompt inputs and defaults legacy settings to enabled", () => {
  const input = buildLarkCommandInput(
    { ...valid(), includeCurrentMessage: false, includeInvocationContext: false },
    "project",
  );
  expect(input).toMatchObject({ includeCurrentMessage: false, includeInvocationContext: false });
  expect(
    createLarkCommandForm({ ...input, id: "config", createdAt: "now", updatedAt: "now" }, "bot"),
  ).toMatchObject({ includeCurrentMessage: false, includeInvocationContext: false });
  expect(createLarkCommandForm(null, "bot")).toMatchObject({
    includeCurrentMessage: true,
    includeInvocationContext: true,
  });
});

it("persists validated prompt variables for either processing type", () => {
  const promptVariables = [{ name: "order_id", type: "regex" as const, pattern: "order=(\\w+)" }];
  expect(buildLarkCommandInput({ ...valid(), promptVariables }, "project").promptVariables).toEqual(
    promptVariables,
  );
  expect(() =>
    buildLarkCommandInput(
      { ...valid(), promptVariables: [{ ...promptVariables[0], name: "message_text" }] },
      "project",
    ),
  ).toThrow();
});
describe("Lark command form", () => {
  it.each(["bot", "user"] as const)("%s owns and roundtrips its answer label", (type) => {
    const identity = type === "bot" ? { type, botId: "bot" } : { type, accountId: "account" };
    const form = { ...valid(), identity };
    expect(form.replySignature).toBe("【机器人代答】");
    for (const replySignature of ["【值班助手】", "", "   "]) {
      const input = buildLarkCommandInput({ ...form, replySignature }, "project");
      expect(input.replySignature).toBe(replySignature.trim());
      const reopened = createLarkCommandForm(
        { ...input, id: "saved", createdAt: "now", updatedAt: "now" },
        "bot",
      );
      expect(reopened.replySignature).toBe(replySignature.trim());
      if (type === "bot") {
        const inherited = { ...reopened, targetMode: "inherit" as const };
        const bots = [{ id: "bot", target: form.target }];
        expect(effectiveLarkCommandConfig(inherited, bots)?.replySignature).toBe(
          replySignature.trim(),
        );
        expect(changeLarkCommandTargetMode(inherited, "custom", bots).replySignature).toBe(
          replySignature.trim(),
        );
      }
    }
  });
  it("seeds edit displays from the snapshot without requiring live options", () => {
    const config = {
      ...buildLarkCommandInput(valid(), "project"),
      id: "edit",
      createdAt: "now",
      updatedAt: "now",
    };
    const model = openLarkCommandForm({ config, botId: "bot", bots: [] });
    expect(model.getState().displays).toMatchObject({
      project: { label: "/project" },
      provider: { label: "codex" },
      model: { label: "m" },
      identity: { label: "bot:bot" },
    });
    model.applyBots([
      { id: "bot", target: { kind: "workspace", cwd: "/other", workspaceId: null } },
    ]);
    expect(model.getState().displays.project?.label).toBe("/project");
  });
  it("defaults new bot commands to inheritance without requiring independent targets", () => {
    const form = { ...createLarkCommandForm(null, "bot"), name: "日报", command: "/report" };
    expect(form).toMatchObject({ targetMode: "inherit", identity: { type: "bot", botId: "bot" } });
    expect(buildLarkCommandInput(form, null)).toMatchObject({ targetMode: "inherit" });
  });
  it("creates user commands without a bot and preserves assistant defaults", () => {
    const form = createLarkCommandForm(null, "", { type: "user", accountId: "account" });
    expect(form.targetMode).toBe("custom");
    const input = buildLarkCommandInput(
      {
        ...form,
        name: "日报",
        command: "/report",
        cwd: "/project",
        target: { kind: "assistant", assistantId: "assistant", cwd: "/project", workspaceId: null },
      },
      "project",
    );
    expect(input).toMatchObject({
      identity: { type: "user", accountId: "account" },
      targetMode: "custom",
      target: { provider: null, model: null },
    });
    expect(input.botId).toBeUndefined();
    expect(input.answerEvaluationEnabled).toBeUndefined();
  });
  it("copies current bot defaults on inherit to custom and uses the latest bot on return", () => {
    const bot = {
      id: "bot",
      target: {
        kind: "team" as const,
        teamId: "team",
        cwd: "/bot",
        projectId: "bp",
        workspaceId: null,
        provider: "claude",
        model: null,
        modeId: "admin",
        thinkingOptionId: "high",
      },
      replyMode: "quote" as const,
      replyMentionSender: false,
      voiceMessageEnabled: true,
      answerEvaluationEnabled: true,
      autoArchiveAgent: true,
      autoDeleteAgent: false,
      autoArchiveDays: 0,
    };
    const inherited = createLarkCommandForm(null, "bot");
    const custom = changeLarkCommandTargetMode(inherited, "custom", [bot]);
    expect(custom).toMatchObject({
      targetMode: "custom",
      cwd: "/bot",
      provider: "claude",
      model: null,
      target: bot.target,
      replyMode: "quote",
      replyMentionSender: true,
      voiceMessageEnabled: true,
      answerEvaluationEnabled: true,
      autoArchiveAgent: true,
      autoArchiveDays: 0,
    });
    const latest = {
      ...bot,
      target: { ...bot.target, model: "new" },
      replyMode: "direct" as const,
    };
    const back = changeLarkCommandTargetMode(custom, "inherit", [latest]);
    expect(effectiveLarkCommandConfig(back, [latest])).toMatchObject({
      target: latest.target,
      replyMode: "direct",
    });
    expect(custom.model).toBeNull();
    expect(
      createLarkCommandForm(
        {
          ...buildLarkCommandInput(valid(), "project"),
          targetMode: undefined,
          id: "legacy",
          createdAt: "now",
          updatedAt: "now",
        },
        "bot",
      ).targetMode,
    ).toBe("custom");
  });
  it("owns form displays and input across late bot snapshots and fresh reopens", () => {
    const model = openLarkCommandForm({ config: null, botId: "bot", bots: [] });
    model.setField("name", "未保存输入");
    model.setProject("/project", { label: "原项目" }, "project");
    model.applyBots([{ id: "bot", target: { kind: "workspace", cwd: "/new", workspaceId: null } }]);
    expect(model.getState().form.name).toBe("未保存输入");
    expect(model.getState().displays.project).toEqual({ label: "原项目" });
    model.setTargetMode("custom");
    expect(model.getState().form.cwd).toBe("/new");
    model.setIdentity({ type: "user", accountId: "account" }, { label: "本人" });
    expect(model.getState().form.targetMode).toBe("custom");
    model.close();
    expect(openLarkCommandForm({ config: null, botId: "bot", bots: [] }).getState().form.name).toBe(
      "",
    );
  });
  it.each([null, "", "   "])(
    "preserves default models when creating a Project: %s",
    async (model) => {
      const form = { ...valid(), model };
      expect(buildLarkCommandInput(form, "project").target.model).toBeNull();
      const client = {
        createDirectorylessProject: vi.fn().mockResolvedValue({
          error: null,
          project: { projectId: "created", projectRootPath: "/created" },
        }),
        removeProject: vi.fn(),
      };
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
      ).resolves.toBeUndefined();
      expect(client.createDirectorylessProject).toHaveBeenCalledOnce();
      expect(persist).toHaveBeenCalledWith(
        expect.objectContaining({ target: expect.objectContaining({ model: null }) }),
      );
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
    ["replySignature", 1001, "回答提示不能超过 1000 个字符"],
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
  it("requires identity and project while allowing Provider defaults", () => {
    expect(() => buildLarkCommandInput(createLarkCommandForm(null, ""), "project")).toThrow("名称");
    expect(buildLarkCommandInput({ ...valid(), provider: "" }, "project").target.provider).toBe(
      "claude",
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

import { describe, expect, it } from "vitest";
import type { LarkTaskIdentity } from "@getpaseo/protocol/channel/lark/task-identity";
import type { LarkCommandConfigCreateInput } from "@getpaseo/protocol/channel/lark/command-types";
import {
  buildLarkCommandInput,
  createLarkCommandForm,
  openLarkCommandForm,
  saveLarkCommandForm,
} from "./lark-command-form";

describe("Lark command default Provider save", () => {
  it.each<LarkTaskIdentity>([
    { type: "user", accountId: "offline-account" },
    { type: "bot", botId: "bot" },
  ])("saves a disabled custom workspace with UI defaults for $type", async (identity) => {
    const model = openLarkCommandForm({
      config: null,
      botId: "",
      identity,
      bots: [],
      enabled: false,
    });
    model.setField("targetMode", "custom");
    model.setField("name", "Default Provider command");
    model.setField("command", "/c1");
    model.setProject("/selected-project", { label: "Selected Project" }, "selected-project");
    const before = model.getState();
    expect(before.form.provider).toBe("");
    expect(before.displays.provider).toEqual({ label: "默认" });
    const saved: LarkCommandConfigCreateInput[] = [];
    await saveLarkCommandForm({
      form: before.form,
      projectId: "selected-project",
      client: null,
      supportsDirectorylessProjects: false,
      registerProject: () => {
        throw new Error("Existing Project must not be created");
      },
      unregisterProject: () => {
        throw new Error("Existing Project must not be removed");
      },
      persist: async (input) => {
        saved.push(input);
      },
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      identity,
      targetMode: "custom",
      enabled: false,
      command: "c1",
      target: {
        kind: "workspace",
        cwd: "/selected-project",
        projectId: "selected-project",
        workspaceId: null,
        provider: "claude",
        model: null,
        modeId: null,
        thinkingOptionId: null,
      },
    });
    expect(model.getState()).toBe(before);
    model.close();
  });
});

describe("default Provider normalization boundaries", () => {
  it.each([
    { kind: "assistant" as const, assistantId: "assistant" },
    { kind: "team" as const, teamId: "team" },
  ])("keeps $kind Provider, model and mode overrides empty", (target) => {
    const input = buildLarkCommandInput(
      {
        ...createLarkCommandForm(null, "", { type: "user", accountId: "U" }),
        name: "Target defaults",
        command: "/c1",
        cwd: "/project",
        target: { ...target, cwd: "/project", workspaceId: null },
      },
      "project",
    );
    expect(input.target).toEqual({
      ...target,
      cwd: "/project",
      projectId: "project",
      workspaceId: null,
      provider: null,
      model: null,
      modeId: null,
      thinkingOptionId: null,
    });
  });
  it("preserves an explicitly selected workspace Provider and all its overrides", () => {
    const input = buildLarkCommandInput(
      {
        ...createLarkCommandForm(null, "bot"),
        targetMode: "custom",
        name: "Explicit Provider",
        command: "/c1",
        cwd: "/project",
        provider: "codex",
        model: "selected-model",
        modeId: "selected-mode",
        thinkingOptionId: "selected-thinking",
      },
      "project",
    );
    expect(input.target).toEqual({
      kind: "workspace",
      cwd: "/project",
      projectId: "project",
      workspaceId: null,
      provider: "codex",
      model: "selected-model",
      modeId: "selected-mode",
      thinkingOptionId: "selected-thinking",
    });
  });
  it("does not inject a workspace Provider into an inherited target", () => {
    const form = { ...createLarkCommandForm(null, "bot"), name: "Inherited", command: "/c1" };
    expect(buildLarkCommandInput(form, null).target).toEqual(form.target);
  });
});

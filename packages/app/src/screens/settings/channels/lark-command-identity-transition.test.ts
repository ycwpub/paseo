import { describe, expect, it } from "vitest";
import {
  buildLarkCommandInput,
  createLarkCommandForm,
  openLarkCommandForm,
  type LarkCommandBot,
} from "./lark-command-form";

const botA: LarkCommandBot = {
  id: "A",
  target: { kind: "workspace", cwd: "/A", projectId: "PA", workspaceId: null, provider: "codex" },
  replyMode: "thread",
  voiceMessageEnabled: false,
  autoArchiveAgent: false,
  autoArchiveDays: 1,
};
const botB: LarkCommandBot = {
  id: "B",
  target: {
    kind: "team",
    teamId: "team-B",
    cwd: "/B",
    projectId: "PB",
    workspaceId: "WB",
    provider: "claude",
    model: "model-B",
    modeId: "mode-B",
    thinkingOptionId: "thinking-B",
  },
  replyMode: "quote",
  replyMentionSender: false,
  voiceMessageEnabled: true,
  autoArchiveAgent: true,
  autoDeleteAgent: false,
  autoArchiveDays: 2,
};

describe("Lark command identity transitions", () => {
  it("copies the latest inherited bot before switching to a personal custom target", () => {
    const config = {
      ...buildLarkCommandInput(
        {
          ...createLarkCommandForm(null, "A"),
          name: "Original command",
          command: "/c1",
          target: botA.target,
        },
        null,
      ),
      id: "inherited",
      createdAt: "now",
      updatedAt: "now",
    };
    const model = openLarkCommandForm({ config, botId: "A", bots: [botA, botB] });
    model.setField("description", "Unsaved description");
    model.setIdentity({ type: "bot", botId: "B" }, { label: "Bot B" });
    const latestB = { ...botB, target: { ...botB.target, model: "latest-B" } };
    model.applyBots([botA, latestB]);
    const inherited = model.getState().effective;
    expect(inherited?.target).toEqual(latestB.target);
    model.setIdentity({ type: "user", accountId: "U" }, { label: "Personal U" });
    const state = model.getState();
    expect(state.form).toMatchObject({
      name: "Original command",
      description: "Unsaved description",
      command: "/c1",
      identity: { type: "user", accountId: "U" },
      botId: "",
      targetMode: "custom",
      cwd: "/B",
      target: latestB.target,
      provider: "claude",
      model: "latest-B",
      modeId: "mode-B",
      thinkingOptionId: "thinking-B",
      replyMode: "quote",
      replyMentionSender: true,
      voiceMessageEnabled: true,
      autoArchiveAgent: true,
      autoDeleteAgent: false,
      autoArchiveDays: 2,
    });
    expect(state.displays).toMatchObject({
      identity: { label: "Personal U" },
      project: { label: "/B" },
      target: { label: "团队 · team-B" },
      provider: { label: "claude" },
      model: { label: "latest-B" },
    });
    expect(state.effective).toEqual(inherited);
    expect(buildLarkCommandInput(state.form, "PB").target).toEqual(latestB.target);
    model.close();
  });
  it("clears bot evaluation across personal identity without replacing a custom draft", () => {
    const model = openLarkCommandForm({
      config: null,
      botId: "B",
      bots: [botA, { ...botB, answerEvaluationEnabled: true }],
    });
    model.setTargetMode("custom");
    model.setField("name", "Custom command");
    model.setField("command", "/c1");
    model.setProject("/custom", { label: "Custom Project" }, "PC");
    model.setProvider("codex", { label: "Custom Provider" });
    model.setModel("custom-model", { label: "Custom Model" });
    const custom = model.getState();
    expect(custom.form.answerEvaluationEnabled).toBe(true);
    model.setIdentity({ type: "user", accountId: "U" }, { label: "Personal U" });
    const personal = model.getState();
    expect(personal.form).toEqual({
      ...custom.form,
      identity: { type: "user", accountId: "U" },
      botId: "",
      answerEvaluationEnabled: false,
    });
    expect(personal.displays).toEqual({ ...custom.displays, identity: { label: "Personal U" } });
    expect(buildLarkCommandInput(personal.form, "PC").answerEvaluationEnabled).toBeUndefined();
    model.setIdentity({ type: "bot", botId: "A" }, { label: "Bot A" });
    const back = model.getState();
    expect(back.form).toEqual({
      ...personal.form,
      identity: { type: "bot", botId: "A" },
      botId: "A",
    });
    expect(buildLarkCommandInput(back.form, "PC")).toMatchObject({
      identity: { type: "bot", botId: "A" },
      targetMode: "custom",
      answerEvaluationEnabled: false,
      target: {
        kind: "team",
        teamId: "team-B",
        cwd: "/custom",
        projectId: "PC",
        provider: "codex",
        model: "custom-model",
      },
    });
    model.close();
  });
});

describe("identity transition boundaries", () => {
  it("preserves a command opt-out across inherited bot and personal identity switches", () => {
    const model = openLarkCommandForm({ config: null, botId: "A", bots: [botA, botB] });
    model.setField("replyMentionSender", false);
    model.setIdentity({ type: "bot", botId: "B" }, { label: "Bot B" });
    expect(model.getState().effective?.replyMentionSender).toBe(false);
    model.setTargetMode("custom");
    model.setTargetMode("inherit");
    model.setIdentity({ type: "user", accountId: "U" }, { label: "Personal U" });
    expect(model.getState().form.replyMentionSender).toBe(false);
    model.setIdentity({ type: "bot", botId: "A" }, { label: "Bot A" });
    expect(model.getState().effective?.replyMentionSender).toBe(false);
    model.close();
  });
  it("uses currently inherited settings instead of an earlier custom draft", () => {
    const model = openLarkCommandForm({ config: null, botId: "A", bots: [botA, botB] });
    model.setTargetMode("custom");
    model.setProject("/old-custom", { label: "Old custom" }, "old-project");
    model.setField("autoDeleteAgent", true);
    model.setField("autoArchiveDays", 0);
    model.setTargetMode("inherit");
    model.setIdentity({ type: "bot", botId: "B" }, { label: "Bot B" });
    model.setIdentity({ type: "user", accountId: "U" }, { label: "Personal U" });
    expect(model.getState().form).toMatchObject({
      target: botB.target,
      cwd: "/B",
      projectMode: "existing",
      autoArchiveAgent: true,
      autoDeleteAgent: false,
      autoArchiveDays: 2,
    });
    model.close();
  });
  it("keeps the draft intact when the inherited bot is deleted and allows retry", () => {
    const model = openLarkCommandForm({ config: null, botId: "missing", bots: [botB] });
    model.setField("name", "Unsaved command");
    const before = model.getState();
    expect(() =>
      model.setIdentity({ type: "user", accountId: "U" }, { label: "Personal U" }),
    ).toThrow("所选机器人已删除，无法复制默认配置，请重新选择机器人");
    expect(model.getState()).toBe(before);
    model.setIdentity({ type: "bot", botId: "B" }, { label: "Bot B" });
    model.setIdentity({ type: "user", accountId: "U" }, { label: "Personal U" });
    expect(model.getState().form).toMatchObject({
      name: "Unsaved command",
      targetMode: "custom",
      target: botB.target,
    });
    model.close();
  });
});

import { expect, test } from "vitest";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import {
  buildLarkCommandInput,
  createLarkCommandForm,
} from "@/screens/settings/channels/lark-command-form";
import {
  buildProcessorInput,
  formFromProcessor,
  validateProcessorForm,
} from "@/screens/settings/channels/lark-group-message-processor-form-model";
import {
  buildSubstituteModeInput,
  createSubstituteModeFormState,
} from "@/screens/settings/channels/lark-substitute-mode-form-model";

test("three task forms round-trip provider/model priority arrays", () => {
  const models = [
    {
      provider: "claude",
      model: "m1",
      priority: 100,
      thinkingOptionId: "medium",
      speed: "default",
      planMode: false,
    },
    { provider: "codex", model: "m2", priority: 10, modelScenarioId: "saved" },
  ];
  const common = {
    name: "任务",
    botId: "bot",
    provider: "claude",
    model: "m1",
    models,
    cwd: "/repo",
  };
  const command = buildLarkCommandInput(
    { ...createLarkCommandForm(null, "bot"), ...common, command: "/report", targetMode: "custom" },
    "project",
  );
  const processorForm = { ...formFromProcessor(null, []), ...common };
  const processor = buildProcessorInput({
    form: processorForm,
    ...validateProcessorForm(processorForm, "existing"),
    cwd: "/repo",
    projectId: "project",
  });
  const mode = buildSubstituteModeInput({
    form: { ...createSubstituteModeFormState(null, []), ...common },
    selectedBot: { id: "bot", appId: "app" } as LarkChannelBotStatus,
  });
  const timestamps = { createdAt: "now", updatedAt: "now" };
  for (const input of [command, processor, mode]) expect(input.target.models).toEqual(models);
  expect(createLarkCommandForm({ ...command, id: "c", ...timestamps }, "bot").models).toEqual(
    models,
  );
  expect(formFromProcessor({ ...processor, id: "p", ...timestamps }, []).models).toEqual(models);
  expect(
    createSubstituteModeFormState({ ...mode, id: "m", ...timestamps, autoArchiveAgent: false }, [])
      .models,
  ).toEqual(models);
});

test.each([null, "high"])(
  "three task forms preserve the scene and intelligence override %s",
  (thinkingOptionId) => {
    const common = {
      name: "任务",
      botId: "bot",
      provider: "",
      model: "",
      cwd: "/repo",
      modelScenarioId: "scene",
      thinkingOptionId,
      speed: "default",
      planMode: false,
    };
    const command = buildLarkCommandInput(
      {
        ...createLarkCommandForm(null, "bot"),
        ...common,
        command: "/report",
        targetMode: "custom",
      },
      "project",
    );
    const processorForm = { ...formFromProcessor(null, []), ...common };
    const processor = buildProcessorInput({
      form: processorForm,
      ...validateProcessorForm(processorForm, "existing"),
      cwd: "/repo",
      projectId: "project",
    });
    const mode = buildSubstituteModeInput({
      form: { ...createSubstituteModeFormState(null, []), ...common },
      selectedBot: { id: "bot", appId: "app" } as LarkChannelBotStatus,
    });
    const timestamps = { createdAt: "now", updatedAt: "now" };
    for (const input of [command, processor, mode])
      expect(input.target).toMatchObject({
        modelScenarioId: "scene",
        thinkingOptionId,
        speed: "default",
        planMode: false,
      });
    expect(createLarkCommandForm({ ...command, id: "c", ...timestamps }, "bot")).toMatchObject({
      modelScenarioId: "scene",
      thinkingOptionId,
    });
    expect(createLarkCommandForm({ ...command, id: "c", ...timestamps }, "bot")).toMatchObject({
      speed: "default",
      planMode: false,
    });
    expect(formFromProcessor({ ...processor, id: "p", ...timestamps }, [])).toMatchObject({
      speed: "default",
      planMode: false,
    });
    expect(
      createSubstituteModeFormState(
        { ...mode, id: "m", ...timestamps, autoArchiveAgent: false },
        [],
      ),
    ).toMatchObject({ speed: "default", planMode: false });
    expect(formFromProcessor({ ...processor, id: "p", ...timestamps }, [])).toMatchObject({
      modelScenarioId: "scene",
      thinkingOptionId,
    });
    expect(
      createSubstituteModeFormState(
        { ...mode, id: "m", ...timestamps, autoArchiveAgent: false },
        [],
      ),
    ).toMatchObject({ modelScenarioId: "scene", thinkingOptionId });
  },
);

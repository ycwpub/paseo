import { expect, test } from "vitest";
import { ServerInfoStatusPayloadSchema } from "../../messages.js";
import {
  LarkCommandConfigCreateInputSchema,
  LarkCommandConfigUpdateInputSchema,
  LarkCommandConfigSchema,
} from "./command-types.js";
import {
  LarkSubstituteModeCreateInputSchema,
  LarkSubstituteModeUpdateInputSchema,
  LarkSubstituteModeSchema,
} from "./substitute-types.js";
import {
  LarkGroupMessageProcessorCreateInputSchema,
  LarkGroupMessageProcessorUpdateInputSchema,
  LarkGroupMessageProcessorSchema,
} from "./group-processor-types.js";

const input = {
  id: "task",
  name: "task",
  description: "",
  command: "task",
  prompt: "",
  enabled: true,
  botId: "bot",
  disclosure: { enabled: true, prompt: "" },
  target: { kind: "workspace", cwd: "/repo", workspaceId: null },
  createdAt: "2026-12-17",
  updatedAt: "2026-12-17",
};
test.each([
  LarkCommandConfigCreateInputSchema,
  LarkCommandConfigUpdateInputSchema,
  LarkCommandConfigSchema,
  LarkSubstituteModeCreateInputSchema,
  LarkSubstituteModeUpdateInputSchema,
  LarkSubstituteModeSchema,
  LarkGroupMessageProcessorCreateInputSchema,
  LarkGroupMessageProcessorUpdateInputSchema,
  LarkGroupMessageProcessorSchema,
])("task wire distinguishes inheritance, empty and custom buttons", (schema) => {
  expect(schema.parse(input)).not.toHaveProperty("answerCardActions");
  for (const actions of [
    null,
    [],
    [{ id: "docs", label: "文档", type: "link", url: "https://example.com" }],
  ]) {
    expect(schema.parse({ ...input, answerCardActions: actions })).toHaveProperty(
      "answerCardActions",
      actions,
    );
  }
  expect(
    schema.safeParse({
      ...input,
      answerCardActions: [{ id: "docs", label: "文档", type: "link", url: "javascript:alert(1)" }],
    }).success,
  ).toBe(false);
});
test("old hosts omit task button support while new hosts negotiate it", () => {
  const legacy = { status: "server_info", serverId: "host", features: {} };
  expect(ServerInfoStatusPayloadSchema.parse(legacy).features).not.toHaveProperty(
    "larkTaskAnswerCardActions",
  );
  expect(
    ServerInfoStatusPayloadSchema.parse({
      ...legacy,
      features: { larkTaskAnswerCardActions: true },
    }).features,
  ).toHaveProperty("larkTaskAnswerCardActions", true);
});

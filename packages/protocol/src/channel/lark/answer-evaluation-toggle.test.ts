import { expect, test } from "vitest";
import { ServerInfoStatusPayloadSchema } from "../../messages.js";
import {
  LarkGroupMessageProcessorCreateInputSchema,
  LarkGroupMessageProcessorUpdateInputSchema,
  LarkGroupMessageProcessorSchema,
} from "./group-processor-types.js";
import {
  LarkSubstituteModeCreateInputSchema,
  LarkSubstituteModeUpdateInputSchema,
  LarkSubstituteModeSchema,
} from "./substitute-types.js";

test.each([
  LarkSubstituteModeCreateInputSchema,
  LarkSubstituteModeUpdateInputSchema,
  LarkSubstituteModeSchema,
  LarkGroupMessageProcessorCreateInputSchema,
  LarkGroupMessageProcessorUpdateInputSchema,
  LarkGroupMessageProcessorSchema,
])("preserves optional task evaluation preferences and rejects non-booleans", (schema) => {
  const input = {
    id: "task",
    name: "task",
    enabled: true,
    botId: "bot",
    disclosure: { enabled: true, prompt: "" },
    target: { kind: "workspace", cwd: "/repo", workspaceId: null },
    createdAt: "2026-12-11",
    updatedAt: "2026-12-11",
  };
  expect(schema.parse(input).answerEvaluationEnabled).toBeUndefined();
  for (const enabled of [false, true]) {
    expect(
      schema.parse({ ...input, answerEvaluationEnabled: enabled }).answerEvaluationEnabled,
    ).toBe(enabled);
  }
  expect(schema.safeParse({ ...input, answerEvaluationEnabled: "true" }).success).toBe(false);
});

test("negotiates task evaluation editing without requiring newer hosts", () => {
  const legacy = { status: "server_info", serverId: "host", features: {} };
  expect(
    ServerInfoStatusPayloadSchema.parse(legacy).features?.larkTaskAnswerEvaluations,
  ).toBeUndefined();
  expect(
    ServerInfoStatusPayloadSchema.parse({
      ...legacy,
      features: { larkTaskAnswerEvaluations: true },
    }).features?.larkTaskAnswerEvaluations,
  ).toBe(true);
});

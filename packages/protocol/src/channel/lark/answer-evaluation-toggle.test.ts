import { expect, test } from "vitest";
import { ServerInfoStatusPayloadSchema } from "../../messages.js";
import { LarkChannelConfigureRequestSchema } from "./rpc-schemas.js";

test("preserves optional bot retention fields and rejects invalid days", () => {
  const input = { type: "channel.lark.configure.request", requestId: "retention", botId: "bot" };
  expect(LarkChannelConfigureRequestSchema.parse(input).autoArchiveDays).toBeUndefined();
  expect(
    LarkChannelConfigureRequestSchema.parse({
      ...input,
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 0,
    }),
  ).toMatchObject({ autoArchiveAgent: false, autoDeleteAgent: true, autoArchiveDays: 0 });
  for (const autoArchiveDays of [-1, 0.5, "1", Number.MAX_SAFE_INTEGER + 1]) {
    expect(LarkChannelConfigureRequestSchema.safeParse({ ...input, autoArchiveDays }).success).toBe(
      false,
    );
  }
});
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

test("preserves optional direct bot evaluation preferences and rejects non-booleans", () => {
  const input = { type: "channel.lark.configure.request", requestId: "request", botId: "bot" };
  expect(LarkChannelConfigureRequestSchema.parse(input).answerEvaluationEnabled).toBeUndefined();
  for (const enabled of [false, true]) {
    expect(
      LarkChannelConfigureRequestSchema.parse({ ...input, answerEvaluationEnabled: enabled })
        .answerEvaluationEnabled,
    ).toBe(enabled);
  }
  expect(
    LarkChannelConfigureRequestSchema.safeParse({ ...input, answerEvaluationEnabled: "true" })
      .success,
  ).toBe(false);
});

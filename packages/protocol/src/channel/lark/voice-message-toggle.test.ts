import { expect, test } from "vitest";
import { ServerInfoStatusPayloadSchema } from "../../messages.js";
import { LarkChannelConfigureRequestSchema } from "./rpc-schemas.js";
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

test.each([
  LarkChannelConfigureRequestSchema,
  LarkSubstituteModeCreateInputSchema,
  LarkSubstituteModeUpdateInputSchema,
  LarkSubstituteModeSchema,
  LarkGroupMessageProcessorCreateInputSchema,
  LarkGroupMessageProcessorUpdateInputSchema,
  LarkGroupMessageProcessorSchema,
])("voice is optional and independent of evaluation", (schema) => {
  const input = {
    type: "channel.lark.configure.request",
    requestId: "request",
    id: "task",
    name: "task",
    enabled: true,
    botId: "bot",
    disclosure: { enabled: true, prompt: "" },
    target: { kind: "workspace", cwd: null, workspaceId: null },
    createdAt: "today",
    updatedAt: "today",
  };
  expect(schema.parse(input).voiceMessageEnabled).toBeUndefined();
  for (const voice of [false, true])
    for (const evaluation of [false, true]) {
      expect(
        schema.parse({ ...input, voiceMessageEnabled: voice, answerEvaluationEnabled: evaluation }),
      ).toMatchObject({ voiceMessageEnabled: voice, answerEvaluationEnabled: evaluation });
    }
  expect(schema.safeParse({ ...input, voiceMessageEnabled: "true" }).success).toBe(false);
});

test("legacy hosts omit the toggle capability and new hosts can advertise it", () => {
  const input = { status: "server_info", serverId: "host", features: {} };
  expect(
    ServerInfoStatusPayloadSchema.parse(input).features?.larkVoiceMessageToggle,
  ).toBeUndefined();
  expect(
    ServerInfoStatusPayloadSchema.parse({ ...input, features: { larkVoiceMessageToggle: true } })
      .features?.larkVoiceMessageToggle,
  ).toBe(true);
});

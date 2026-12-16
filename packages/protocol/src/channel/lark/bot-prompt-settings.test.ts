import { expect, test } from "vitest";
import { LarkChannelConfigureRequestSchema } from "./rpc-schemas.js";

test("preserves bot prompt controls and variables without changing legacy defaults", () => {
  const base = { type: "channel.lark.configure.request", requestId: "request" };
  const settings = {
    customPrompt: "提取={{value}}",
    includeCurrentMessage: false,
    includeInvocationContext: false,
    promptVariables: [{ name: "value", type: "regex", pattern: "(.*)" }],
  };
  expect(LarkChannelConfigureRequestSchema.parse({ ...base, ...settings })).toMatchObject(settings);
  expect(LarkChannelConfigureRequestSchema.parse(base)).not.toHaveProperty("customPrompt");
});

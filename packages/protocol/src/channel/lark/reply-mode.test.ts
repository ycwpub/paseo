import { expect, test } from "vitest";
import { LarkChannelConfigureRequestSchema } from "./rpc-schemas.js";
import { LarkSubstituteModeCreateInputSchema } from "./substitute-types.js";
import { LarkGroupMessageProcessorCreateInputSchema } from "./group-processor-types.js";

test.each([
  LarkChannelConfigureRequestSchema,
  LarkSubstituteModeCreateInputSchema,
  LarkGroupMessageProcessorCreateInputSchema,
])("preserves reply mode without requiring legacy callers to send it", (schema) => {
  const input = {
    type: "channel.lark.configure.request",
    requestId: "reply",
    name: "回复",
    enabled: true,
    botId: "bot",
    disclosure: { enabled: true, prompt: "" },
    target: { kind: "workspace", cwd: "/repo", workspaceId: null },
  };
  expect(schema.parse(input).replyMode).toBeUndefined();
  for (const replyMode of ["thread", "direct", "quote"])
    expect(schema.parse({ ...input, replyMode }).replyMode).toBe(replyMode);
  expect(schema.safeParse({ ...input, replyMode: "unsupported" }).success).toBe(false);
});

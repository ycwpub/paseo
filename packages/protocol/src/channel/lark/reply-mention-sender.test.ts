import { expect, test } from "vitest";
import { LarkChannelConfigureRequestSchema } from "./rpc-schemas.js";
import { LarkSubstituteModeCreateInputSchema } from "./substitute-types.js";
import { LarkGroupMessageProcessorCreateInputSchema } from "./group-processor-types.js";

test.each([
  LarkChannelConfigureRequestSchema,
  LarkSubstituteModeCreateInputSchema,
  LarkGroupMessageProcessorCreateInputSchema,
])("preserves sender mention preferences while accepting legacy input", (schema) => {
  const input = {
    type: "channel.lark.configure.request",
    requestId: "mention",
    name: "回复",
    enabled: true,
    botId: "bot",
    disclosure: { enabled: true, prompt: "" },
    target: { kind: "workspace", cwd: "/repo", workspaceId: null },
  };
  expect(schema.parse(input).replyMentionSender).toBeUndefined();
  for (const replyMentionSender of [true, false])
    expect(schema.parse({ ...input, replyMentionSender }).replyMentionSender).toBe(
      replyMentionSender,
    );
  expect(schema.safeParse({ ...input, replyMentionSender: "false" }).success).toBe(false);
});

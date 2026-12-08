import { expect, test } from "vitest";
import * as messages from "../../messages.js";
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

const input = {
  id: "config",
  createdAt: "2026-12-09",
  updatedAt: "2026-12-09",
  name: "scope",
  enabled: true,
  botId: "bot",
  disclosure: { enabled: true, prompt: "" },
  target: { kind: "workspace", cwd: "/repo", workspaceId: null },
};

test.each([
  LarkSubstituteModeCreateInputSchema,
  LarkSubstituteModeUpdateInputSchema,
  LarkGroupMessageProcessorCreateInputSchema,
  LarkGroupMessageProcessorUpdateInputSchema,
  LarkSubstituteModeSchema,
  LarkGroupMessageProcessorSchema,
])("keeps task scope optional and preserves all supported recording scopes", (schema) => {
  expect(schema.parse(input).taskListScope).toBeUndefined();
  for (const scope of [
    "processed",
    "group_whitelist",
    "group_user_whitelist",
    "group_user_message_whitelist",
  ]) {
    expect(schema.parse({ ...input, taskListScope: scope }).taskListScope).toBe(scope);
  }
  expect(schema.safeParse({ ...input, taskListScope: "everything" }).success).toBe(false);
});

test("exports the task scope schema through messages", () => {
  expect(messages.LarkTaskListScopeSchema?.parse("processed")).toBe("processed");
});

test("old hosts remain parseable and new hosts advertise scope editing support", () => {
  const legacy = { status: "server_info", serverId: "host", features: {} };
  expect(
    messages.ServerInfoStatusPayloadSchema.parse(legacy).features?.larkTaskListScope,
  ).toBeUndefined();
  expect(
    messages.ServerInfoStatusPayloadSchema.parse({
      ...legacy,
      features: { larkTaskListScope: true },
    }).features?.larkTaskListScope,
  ).toBe(true);
});

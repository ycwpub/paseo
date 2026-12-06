import { describe, expect, test } from "vitest";
import { LarkSubstituteModeCreateInputSchema } from "./substitute-types.js";
import { LarkGroupMessageProcessorCreateInputSchema } from "./group-processor-types.js";
import {
  LarkSubstituteModeCreateRequestSchema,
  LarkSubstituteModeUpdateRequestSchema,
  LarkSubstituteModeListResponseSchema,
} from "./substitute-rpc-schemas.js";
import {
  LarkGroupMessageProcessorCreateRequestSchema,
  LarkGroupMessageProcessorUpdateRequestSchema,
  LarkGroupMessageProcessorListResponseSchema,
} from "./group-processor-rpc-schemas.js";

const common = {
  name: "回复",
  enabled: true,
  botId: "bot",
  target: { kind: "workspace", cwd: null, workspaceId: null },
  disclosure: { enabled: true, prompt: "代答" },
};
const schemas = [LarkSubstituteModeCreateInputSchema, LarkGroupMessageProcessorCreateInputSchema];

describe("Lark prompt settings", () => {
  test("retains settings through both create, update and list RPC schemas", () => {
    const settings = {
      includeCurrentMessage: false,
      includeInvocationContext: false,
      promptVariables: [{ name: "order_id", type: "regex", pattern: "(.*)" }],
    };
    for (const [kind, create, update, list, valueKey, listKey] of [
      [
        "substitute",
        LarkSubstituteModeCreateRequestSchema,
        LarkSubstituteModeUpdateRequestSchema,
        LarkSubstituteModeListResponseSchema,
        "mode",
        "modes",
      ],
      [
        "group_processor",
        LarkGroupMessageProcessorCreateRequestSchema,
        LarkGroupMessageProcessorUpdateRequestSchema,
        LarkGroupMessageProcessorListResponseSchema,
        "processor",
        "processors",
      ],
    ] as const) {
      const value = { ...common, ...settings, id: "id", createdAt: "", updatedAt: "" };
      expect(
        create.parse({
          type: `channel.lark.${kind}.create.request`,
          requestId: "create",
          [valueKey]: value,
        }),
      ).toMatchObject({ [valueKey]: settings });
      expect(
        update.parse({
          type: `channel.lark.${kind}.update.request`,
          requestId: "update",
          [`${valueKey}Id`]: "id",
          [valueKey]: value,
        }),
      ).toMatchObject({ [valueKey]: settings });
      expect(
        list.parse({
          type: `channel.lark.${kind}.list.response`,
          payload: { requestId: "list", error: null, [listKey]: [value] },
        }),
      ).toMatchObject({ payload: { [listKey]: [settings] } });
    }
  });
  test.each(schemas)("preserves independent switches and extraction settings", (schema) => {
    const settings = {
      includeCurrentMessage: false,
      includeInvocationContext: true,
      promptVariables: [
        {
          name: "order_id",
          type: "regex",
          pattern: "订单：(\\w+)",
          input: { type: "message_text" },
        },
        { name: "owner", type: "python", script: "result = message_content['owner']" },
      ],
    };
    expect(schema.parse({ ...common, ...settings })).toMatchObject(settings);
  });
  test.each(schemas)("rejects duplicate, reserved and invalid names", (schema) => {
    for (const names of [["id", "id"], ["message_text"], ["1bad"], ["toString"], ["__proto__"]]) {
      expect(
        schema.safeParse({
          ...common,
          promptVariables: names.map((name) => ({ name, type: "regex", pattern: "(.*)" })),
        }).success,
      ).toBe(false);
    }
  });
});

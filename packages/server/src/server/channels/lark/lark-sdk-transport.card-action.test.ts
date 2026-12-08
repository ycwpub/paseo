import { describe, expect, it } from "vitest";
import { normalizeLarkCardAction } from "./lark-sdk-transport.js";

function rawCardAction(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    header: { app_id: "app-a" },
    event: {
      app_id: "app-a",
      operator: { open_id: "ou-1", union_id: "on-1" },
      context: { open_chat_id: "oc-1", open_message_id: "om-1" },
      action: { value: { kind: "paseo_answer" }, form_value: { rating: "positive" } },
    },
    ...overrides,
  };
}

describe("normalizeLarkCardAction", () => {
  it("derives trusted operator identity from the official callback, including union id", () => {
    const action = normalizeLarkCardAction(rawCardAction(), "app-a");
    expect(action).toMatchObject({
      appId: "app-a",
      userOpenId: "ou-1",
      userUnionId: "on-1",
      chatId: "oc-1",
      messageId: "om-1",
      value: { kind: "paseo_answer" },
      formValue: { rating: "positive" },
    });
  });

  it("does not trust a self-reported operator in the button value and tolerates a missing union id", () => {
    const action = normalizeLarkCardAction(
      rawCardAction({
        event: {
          app_id: "app-a",
          operator: { open_id: "ou-real" },
          context: { open_chat_id: "oc-1", open_message_id: "om-1" },
          action: {
            value: { kind: "paseo_answer", operator_id: "ou-forged" },
            form_value: {},
          },
        },
      }),
      "app-a",
    );
    expect(action?.userOpenId).toBe("ou-real");
    expect(action?.userUnionId).toBeNull();
    expect(action?.value).toEqual({ kind: "paseo_answer", operator_id: "ou-forged" });
  });

  it("rejects an action whose app id does not match the credential", () => {
    expect(normalizeLarkCardAction(rawCardAction(), "app-other")).toBeNull();
  });
});

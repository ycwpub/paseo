import { expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../../messages.js";

it("accepts the workbench request and response in the session protocol", () => {
  expect(
    SessionInboundMessageSchema.safeParse({
      type: "channel.lark.workbench.manage.request",
      requestId: "r",
      action: { op: "list" },
    }).success,
  ).toBe(true);
  expect(
    SessionOutboundMessageSchema.safeParse({
      type: "channel.lark.workbench.manage.response",
      payload: { requestId: "r", error: null },
    }).success,
  ).toBe(true);
});

import { expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../../messages.js";
import { validateWSOutboundMessage } from "../../validation/ws-outbound.js";
import { LarkSubstituteTaskScanRangeSchema } from "./substitute-task-rpc-schemas.js";

const range = { lookbackMinutes: 60, excludeRecentMinutes: 10 };
it("preserves targeted-scan capability through both schema and generated outbound validation", () => {
  const message = {
    type: "status",
    payload: {
      status: "server_info",
      serverId: "host",
      features: { larkPersonalSubstituteScanTargets: true },
    },
  };
  expect(SessionOutboundMessageSchema.parse(message)).toEqual(message);
  expect(validateWSOutboundMessage({ type: "session", message })).toEqual({
    success: true,
    data: { type: "session", message },
    skipped: [],
  });
});
it("preserves precise explicit chat IDs through the inbound envelope", () => {
  const request = {
    type: "channel.lark.substitute_task.scan.request",
    requestId: "scan",
    modeId: "mode",
    scanRange: {
      ...range,
      targets: [
        { chatId: "7234567890123456789", kind: "private" },
        { chatId: "20", kind: "group" },
      ],
    },
  };
  expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
  expect(LarkSubstituteTaskScanRangeSchema.parse(range)).toEqual(range);
});
it.each(
  [
    [],
    [
      { chatId: "10", kind: "private" },
      { chatId: "10", kind: "group" },
    ],
    [{ chatId: "oc_group", kind: "group" }],
    [{ chatId: "10", kind: "unknown" }],
    Array.from({ length: 101 }, (_, index) => ({ chatId: String(index + 1), kind: "private" })),
  ].map((targets) => ({ targets })),
)("rejects invalid targets without removing the explicit restriction (%#)", ({ targets }) => {
  expect(LarkSubstituteTaskScanRangeSchema.safeParse({ ...range, targets }).success).toBe(false);
  expect(
    SessionInboundMessageSchema.safeParse({
      type: "channel.lark.substitute_task.scan.request",
      requestId: "scan",
      scanRange: { ...range, targets },
    }).success,
  ).toBe(false);
});

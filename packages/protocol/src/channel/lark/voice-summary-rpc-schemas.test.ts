import { describe, expect, it } from "vitest";
import {
  LarkVoiceSummaryRecordSchema,
  LarkVoiceSummaryListRequestSchema,
  LarkVoiceSummaryListResponseSchema,
  LarkVoiceSummaryGetRequestSchema,
  LarkVoiceSummaryGetResponseSchema,
  LarkVoiceSummaryCancelRequestSchema,
  LarkVoiceSummaryCancelResponseSchema,
  LarkVoiceSummaryChangedSchema,
} from "./voice-summary-rpc-schemas.js";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../../messages.js";
import * as publicResources from "../../extension-resource-exports.js";

const job = {
  actionId: "voice:agent:inv:turn",
  source: {
    agentId: "agent",
    invocationId: "inv",
    turnId: "turn",
    carrierId: "carrier",
    botId: "bot",
    appId: "app",
    chatId: "chat",
    sourceMessageId: "source",
    answerMessageId: "answer",
  },
  status: "summarizing",
  errorCategory: null,
  updatedAt: 1,
  replyMessageId: null,
};
describe("Lark voice summary RPC schemas", () => {
  it("exports voice schemas from the formal public resource surface", () => {
    for (const [name, schema] of Object.entries({
      LarkVoiceSummaryRecordSchema,
      LarkVoiceSummaryListRequestSchema,
      LarkVoiceSummaryListResponseSchema,
      LarkVoiceSummaryGetRequestSchema,
      LarkVoiceSummaryGetResponseSchema,
      LarkVoiceSummaryCancelRequestSchema,
      LarkVoiceSummaryCancelResponseSchema,
      LarkVoiceSummaryChangedSchema,
    })) {
      expect(Reflect.get(publicResources, name)).toBe(schema);
    }
  });
  it.each([
    [
      "list",
      LarkVoiceSummaryListRequestSchema,
      LarkVoiceSummaryListResponseSchema,
      { limit: 10 },
      { jobs: [job] },
    ],
    [
      "get",
      LarkVoiceSummaryGetRequestSchema,
      LarkVoiceSummaryGetResponseSchema,
      { actionId: job.actionId },
      { job },
    ],
    [
      "cancel",
      LarkVoiceSummaryCancelRequestSchema,
      LarkVoiceSummaryCancelResponseSchema,
      { actionId: job.actionId },
      { job },
    ],
  ] as const)(
    "registers paired %s messages on the actual protocol",
    (operation, requestSchema, responseSchema, input, output) => {
      const request = {
        type: `channel.lark.voice_summary.${operation}.request`,
        requestId: "req",
        ...input,
      };
      const response = {
        type: `channel.lark.voice_summary.${operation}.response`,
        payload: { requestId: "req", error: null, ...output },
      };
      expect(requestSchema.safeParse(request).success).toBe(true);
      expect(responseSchema.safeParse(response).success).toBe(true);
      expect(SessionInboundMessageSchema.safeParse(request).success).toBe(true);
      expect(SessionOutboundMessageSchema.safeParse(response).success).toBe(true);
    },
  );
  it("bounds list and forbids caller identity, answer and creation fields", () => {
    expect(
      LarkVoiceSummaryListRequestSchema.safeParse({
        type: "channel.lark.voice_summary.list.request",
        requestId: "r",
        limit: 101,
      }).success,
    ).toBe(false);
    for (const schema of [LarkVoiceSummaryGetRequestSchema, LarkVoiceSummaryCancelRequestSchema]) {
      const type = schema === LarkVoiceSummaryGetRequestSchema ? "get" : "cancel";
      expect(
        schema.safeParse({
          type: `channel.lark.voice_summary.${type}.request`,
          requestId: "r",
          actionId: "a",
          userOpenId: "forged",
        }).success,
      ).toBe(false);
    }
    expect(LarkVoiceSummaryRecordSchema.safeParse({ ...job, summaryText: "secret" }).success).toBe(
      false,
    );
    expect(LarkVoiceSummaryRecordSchema.safeParse({ ...job, status: "delivered" }).success).toBe(
      false,
    );
    expect(
      LarkVoiceSummaryRecordSchema.safeParse({
        ...job,
        status: "delivered",
        replyMessageId: "reply",
      }).success,
    ).toBe(true);
  });
  it("registers safe changed and nullable get/cancel error responses", () => {
    const changed = { type: "channel.lark.voice_summary.changed", payload: { job } };
    expect(LarkVoiceSummaryChangedSchema.safeParse(changed).success).toBe(true);
    expect(SessionOutboundMessageSchema.safeParse(changed).success).toBe(true);
    for (const [operation, schema] of [
      ["get", LarkVoiceSummaryGetResponseSchema],
      ["cancel", LarkVoiceSummaryCancelResponseSchema],
    ] as const)
      expect(
        schema.safeParse({
          type: `channel.lark.voice_summary.${operation}.response`,
          payload: { requestId: "r", job: null, error: "voice_summary_not_found_or_unauthorized" },
        }).success,
      ).toBe(true);
  });
});

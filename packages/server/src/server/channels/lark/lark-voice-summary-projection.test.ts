import { describe, expect, it } from "vitest";
import {
  voiceSummaryCardResult,
  projectLarkVoiceSummary,
  canManageLarkVoiceSummary,
} from "./lark-voice-summary-projection.js";
import type { LarkVoiceSummaryJob, LarkVoiceSummaryStatus } from "./lark-voice-summary-service.js";
import type { LarkAnswerEvaluationRecord } from "./lark-answer-evaluation-service.js";

const answer: LarkAnswerEvaluationRecord = {
  agentId: "agent",
  sessionId: "lark:chat",
  invocationId: "inv",
  turnId: "turn",
  carrierId: "carrier",
  source: { botId: "bot", appId: "app", chatId: "chat", messageId: "source" },
  delivery: { messageId: "answer", cardId: null, threadId: null },
  policySnapshot: {},
  rating: null,
  reason: null,
  comment: null,
  operatorId: null,
  revision: 0,
  updatedAt: 1,
};
function job(status: LarkVoiceSummaryStatus): LarkVoiceSummaryJob {
  return {
    actionId: "voice:agent:inv:turn",
    binding: {
      actionId: "voice:agent:inv:turn",
      answerId: "inv",
      operator: { principal: "SECRET", openId: "ou-secret", unionId: null },
      summaryText: "SECRET text",
      revision: 0,
    },
    status,
    audioFormat: "opus",
    audioBytes: 500,
    replyTarget: "reply",
    error: "SECRET stderr /private/token",
    updatedAt: 1,
  };
}
describe("Lark voice summary projection", () => {
  it.each([
    ["preparation_unavailable", "摘要模型不可用"],
    [null, "语音合成未配置"],
  ])(
    "explains an unavailable %s capability without exposing provider diagnostics",
    (error, text) => {
      expect(voiceSummaryCardResult({ ...job("unavailable"), error }).toast.content).toContain(
        text,
      );
    },
  );
  it("requires frozen canonical binding and current Host channel authorization, not an actionId alone", () => {
    const canonical = { ...answer, policySnapshot: { larkVoiceExpiresAt: 1000 } };
    const bound = job("summarizing");
    bound.binding.source = projectLarkVoiceSummary(bound, canonical).source;
    bound.binding.expiresAt = 1000;
    const access = {
      botId: "bot",
      appId: "app",
      enabled: true,
      operatorAuthorized: true,
      sourceRevoked: false,
      now: 100,
    };
    expect(canManageLarkVoiceSummary(bound, canonical, access)).toBe(true);
    for (const [field, value] of [
      ["botId", "other"],
      ["appId", "other"],
      ["enabled", false],
      ["operatorAuthorized", false],
      ["sourceRevoked", true],
      ["now", 1000],
    ] as const)
      expect(canManageLarkVoiceSummary(bound, canonical, { ...access, [field]: value })).toBe(
        false,
      );
    for (const key of Object.keys(bound.binding.source) as Array<
      keyof NonNullable<LarkVoiceSummaryJob["binding"]["source"]>
    >) {
      expect(
        canManageLarkVoiceSummary(
          {
            ...bound,
            binding: { ...bound.binding, source: { ...bound.binding.source, [key]: "other" } },
          },
          canonical,
          access,
        ),
      ).toBe(false);
    }
    expect(canManageLarkVoiceSummary(job("summarizing"), canonical, access)).toBe(false);
    expect(canManageLarkVoiceSummary(bound, null, access)).toBe(false);
    expect(
      canManageLarkVoiceSummary({ ...bound, actionId: "high-entropy" }, canonical, access),
    ).toBe(false);
    expect(
      canManageLarkVoiceSummary(
        { ...bound, binding: { ...bound.binding, expiresAt: 2000 } },
        canonical,
        access,
      ),
    ).toBe(false);
  });

  it.each([
    "registered",
    "summarizing",
    "synthesizing",
    "encoding",
    "unknown",
    "cancelled",
    "failed",
    "unavailable",
  ] as const)("%s is never reported as generated", (status) => {
    const result = voiceSummaryCardResult(job(status));
    expect(result.toast.type).not.toBe("success");
    expect(result.toast.content).not.toContain("已生成");
    expect(result.toast.content).not.toContain("SECRET");
  });
  it("requires a definite delivered reply and reports missing jobs as unavailable", () => {
    expect(voiceSummaryCardResult(job("delivered")).toast.type).toBe("success");
    expect(voiceSummaryCardResult({ ...job("delivered"), replyTarget: null }).toast.type).not.toBe(
      "success",
    );
    expect(voiceSummaryCardResult(null).toast.type).toBe("error");
    expect(voiceSummaryCardResult(job("unknown")).toast.content).toContain("未知");
  });
  it("projects only safe facts and an authoritative original-answer association", () => {
    const dto = projectLarkVoiceSummary(job("failed"), answer);
    expect(dto).toMatchObject({
      actionId: "voice:agent:inv:turn",
      status: "failed",
      errorCategory: "processing_failed",
      source: {
        agentId: "agent",
        invocationId: "inv",
        turnId: "turn",
        carrierId: "carrier",
        answerMessageId: "answer",
      },
    });
    const encoded = JSON.stringify(dto);
    for (const value of [
      "SECRET",
      "summaryText",
      "operator",
      "audioBytes",
      "binding",
      "policySnapshot",
    ])
      expect(encoded).not.toContain(value);
    expect(projectLarkVoiceSummary(job("unknown"), answer).replyMessageId).toBeNull();
  });
});

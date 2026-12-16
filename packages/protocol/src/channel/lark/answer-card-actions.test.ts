import { describe, expect, it } from "vitest";
import { LarkChannelConfigureRequestSchema } from "./rpc-schemas.js";
import { parseLarkAnswerCardActions, resolveLarkAnswerCardActions } from "./answer-card-actions.js";

const request = { type: "channel.lark.configure.request", requestId: "test" };
describe("answer card configuration wire", () => {
  it("validates unique IDs and ratings and returns independent defaults", () => {
    const defaults = resolveLarkAnswerCardActions();
    expect(() => parseLarkAnswerCardActions([...defaults, defaults[0]])).toThrow("ID");
    expect(() =>
      parseLarkAnswerCardActions([...defaults, { ...defaults[0], id: "other" }]),
    ).toThrow("评价");
    defaults[0]!.label = "changed";
    expect(resolveLarkAnswerCardActions()[0]!.label).toBe("满意");
    expect(resolveLarkAnswerCardActions([])).toEqual([]);
    const tooMany = Array.from({ length: 13 }, (_, i) => ({
      id: `link${i}`,
      type: "link",
      label: "链接",
      url: "https://example.com",
    }));
    expect(() => parseLarkAnswerCardActions(tooMany)).toThrow();
  });
  it("keeps named external links and explicit empty lists", () => {
    const actions = [
      { id: "docs", type: "link", label: "查看文档", url: "https://example.com/docs" },
    ];
    expect(
      LarkChannelConfigureRequestSchema.parse({ ...request, answerCardActions: actions }),
    ).toHaveProperty("answerCardActions", actions);
    expect(
      LarkChannelConfigureRequestSchema.parse({ ...request, answerCardActions: [] }),
    ).toHaveProperty("answerCardActions", []);
    expect(LarkChannelConfigureRequestSchema.parse(request)).not.toHaveProperty(
      "answerCardActions",
    );
  });
  it("keeps voice actions and rejects duplicate operations", () => {
    const voice = {
      id: "voice",
      type: "voice" as const,
      operation: "generate" as const,
      label: "生成朗读摘要",
    };
    expect(
      LarkChannelConfigureRequestSchema.parse({ ...request, answerCardActions: [voice] }),
    ).toHaveProperty("answerCardActions", [voice]);
    expect(() =>
      parseLarkAnswerCardActions([voice, { ...voice, id: "voice2", operation: "generate" }]),
    ).toThrow("语音");
    expect(() =>
      parseLarkAnswerCardActions([voice, { ...voice, id: "voice2", operation: "query" }]),
    ).not.toThrow();
  });
  it("rejects unsupported link protocols", () => {
    expect(
      LarkChannelConfigureRequestSchema.safeParse({
        ...request,
        answerCardActions: [{ id: "x", type: "link", label: "打开", url: "javascript:alert(1)" }],
      }).success,
    ).toBe(false);
  });
});

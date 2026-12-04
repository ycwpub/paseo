import { describe, expect, test } from "vitest";
import {
  evaluateLarkMessageRules,
  resolveLarkMessageRuleDecision,
} from "./lark-message-rule-matcher.js";

describe("evaluateLarkMessageRules", () => {
  const text = "线上支付失败排查";

  test("matches equals rules only when the text is identical", () => {
    expect(
      evaluateLarkMessageRules([{ id: "e", type: "equals", value: text }], [], text).staticAllow,
    ).toBe(true);
    expect(
      evaluateLarkMessageRules([{ id: "e", type: "equals", value: "线上支付" }], [], text)
        .staticAllow,
    ).toBe(false);
  });

  test("matches contains rules against a substring", () => {
    expect(
      evaluateLarkMessageRules([{ id: "c", type: "contains", value: "支付" }], [], text)
        .staticAllow,
    ).toBe(true);
    expect(
      evaluateLarkMessageRules([{ id: "c", type: "contains", value: "无关" }], [], text)
        .staticAllow,
    ).toBe(false);
  });

  test("matches starts_with rules against the prefix", () => {
    expect(
      evaluateLarkMessageRules([{ id: "s", type: "starts_with", value: "线上" }], [], text)
        .staticAllow,
    ).toBe(true);
    expect(
      evaluateLarkMessageRules([{ id: "s", type: "starts_with", value: "支付" }], [], text)
        .staticAllow,
    ).toBe(false);
  });

  test("matches ends_with rules against the suffix", () => {
    expect(
      evaluateLarkMessageRules([{ id: "en", type: "ends_with", value: "排查" }], [], text)
        .staticAllow,
    ).toBe(true);
    expect(
      evaluateLarkMessageRules([{ id: "en", type: "ends_with", value: "线上" }], [], text)
        .staticAllow,
    ).toBe(false);
  });

  test("resolves a static value deny before allowing", () => {
    const evaluation = evaluateLarkMessageRules(
      [{ id: "c", type: "contains", value: "支付" }],
      [{ id: "s", type: "starts_with", value: "线上" }],
      text,
    );
    expect(resolveLarkMessageRuleDecision(evaluation)).toEqual({
      proceed: false,
      aiAllowRules: [],
      aiDenyRules: [],
    });
  });

  test("proceeds and replies to all messages when allow and deny lists are both empty", () => {
    const evaluation = evaluateLarkMessageRules([], [], text);
    expect(evaluation.allowExists).toBe(false);
    expect(resolveLarkMessageRuleDecision(evaluation)).toEqual({
      proceed: true,
      aiAllowRules: [],
      aiDenyRules: [],
    });
  });
});

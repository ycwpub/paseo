import { describe, expect, test, vi } from "vitest";
import type { LarkSubstituteMessageRule } from "@getpaseo/protocol/messages";
import {
  evaluateLarkMessageRules,
  resolveLarkMessageRuleDecision,
} from "./lark-message-rule-matcher.js";

describe("evaluateLarkMessageRules", () => {
  const text = "线上支付失败排查";

  const rawMessage = { content: JSON.stringify({ text: "order=ots_123" }) };
  const input = { type: "raw_message" as const, path: "content.text" };
  const fieldRules: LarkSubstituteMessageRule[] = [
    { id: "regex", type: "regex", pattern: "^order=ots_\\d+$", input },
    { id: "equals", type: "equals", value: "order=ots_123", input },
    { id: "contains", type: "contains", value: "ots_123", input },
    { id: "starts", type: "starts_with", value: "order=", input },
    { id: "ends", type: "ends_with", value: "_123", input },
    { id: "python", type: "python", script: "result = value == 'order=ots_123'", input },
  ];

  test.each(fieldRules)("matches $type against the extracted string", (rule) => {
    const python = vi.fn((_script: string, value: string) => value === "order=ots_123");
    expect(evaluateLarkMessageRules([rule], [], text, python, rawMessage).staticAllow).toBe(true);
    if (rule.type === "python") {
      expect(python).toHaveBeenCalledWith(rule.script, "order=ots_123");
    }
  });

  test("does not match missing or non-string fields, including Python", () => {
    const python = vi.fn(() => true);
    for (const raw of [undefined, {}, { content: '{"text":null}' }, { content: '{"text":42}' }]) {
      for (const rule of fieldRules) {
        expect(evaluateLarkMessageRules([rule], [], text, python, raw).staticAllow).toBe(false);
      }
    }
    expect(python).not.toHaveBeenCalled();
  });

  test("applies extracted deny values before a matching body allow rule", () => {
    const evaluation = evaluateLarkMessageRules(
      [{ id: "allow", type: "equals", value: text }],
      [{ id: "deny", type: "contains", value: "ots", input }],
      text,
      undefined,
      rawMessage,
    );
    expect(resolveLarkMessageRuleDecision(evaluation).proceed).toBe(false);
  });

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

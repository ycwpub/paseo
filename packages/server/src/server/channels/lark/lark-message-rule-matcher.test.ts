import { describe, expect, test, vi } from "vitest";
import type { LarkSubstituteMessageRule } from "@getpaseo/protocol/messages";
import {
  evaluateLarkMessageRuleConfig,
  evaluateLarkMessageRules,
  resolveLarkMessageRuleDecision,
} from "./lark-message-rule-matcher.js";

describe("evaluateLarkMessageRules", () => {
  const text = "线上支付失败排查";

  test("passes raw message context to Python rules and retains deny precedence", async () => {
    const raw = { message_id: "om_alert", content: '{"level":"critical"}' };
    const allow = {
      id: "allow",
      type: "python" as const,
      script:
        "result = message['message_id'] == 'om_alert' and '支付' in message_text and value == message_text",
    };
    const deny = {
      id: "deny",
      type: "python" as const,
      script: "result = message_content.get('level') == 'critical'",
    };
    expect((await evaluateLarkMessageRules([allow], [], text, undefined, raw)).staticAllow).toBe(
      true,
    );
    expect(
      resolveLarkMessageRuleDecision(
        await evaluateLarkMessageRules([allow], [deny], text, undefined, raw),
      ).proceed,
    ).toBe(false);
    expect(
      resolveLarkMessageRuleDecision(
        await evaluateLarkMessageRules([allow], [deny], text, undefined, {
          ...raw,
          content: '{"level":"info"}',
        }),
      ).proceed,
    ).toBe(true);
  });

  test("keeps extracted Python value separate from normalized message text", async () => {
    const rule = {
      id: "python",
      type: "python" as const,
      input: { type: "raw_message" as const, path: "message.content.text" },
      script:
        "result = value == 'order=ots_123' and message_text == '线上支付失败排查' and message_content['text'] == value",
    };
    expect(
      (
        await evaluateLarkMessageRules([rule], [], text, undefined, {
          content: '{"text":"order=ots_123"}',
        })
      ).staticAllow,
    ).toBe(true);
  });

  const rawMessage = { content: JSON.stringify({ text: "order=ots_123" }) };
  const input = { type: "raw_message" as const, path: "message.content.text" };
  const fieldRules: LarkSubstituteMessageRule[] = [
    { id: "regex", type: "regex", pattern: "^order=ots_\\d+$", input },
    { id: "equals", type: "equals", value: "order=ots_123", input },
    { id: "contains", type: "contains", value: "ots_123", input },
    { id: "not-contains", type: "not_contains", value: "blocked", input },
    { id: "starts", type: "starts_with", value: "order=", input },
    { id: "ends", type: "ends_with", value: "_123", input },
    { id: "python", type: "python", script: "result = value == 'order=ots_123'", input },
  ];

  test.each(fieldRules)("matches $type against the extracted string", async (rule) => {
    const python = vi.fn((_script: string, value: string) => value === "order=ots_123");
    expect((await evaluateLarkMessageRules([rule], [], text, python, rawMessage)).staticAllow).toBe(
      true,
    );
    if (rule.type === "python") {
      expect(python).toHaveBeenCalledWith(rule.script, "order=ots_123", {
        message: rawMessage,
        messageText: text,
      });
    }
  });

  test.each(fieldRules)(
    "matches $type using message_content.text for event and API messages",
    async (rule) => {
      for (const raw of [rawMessage, { body: { content: rawMessage.content } }]) {
        expect(
          (
            await evaluateLarkMessageRules(
              [{ ...rule, input: { type: "raw_message", path: "message_content.text" } }],
              [],
              text,
              undefined,
              raw,
            )
          ).staticAllow,
        ).toBe(true);
      }
    },
  );

  test.each(["content.text", "body.content.text", "$.content.text"])(
    "does not match unsupported root %s",
    async (path) => {
      for (const rule of fieldRules) {
        expect(
          (
            await evaluateLarkMessageRules(
              [{ ...rule, input: { type: "raw_message", path } }],
              [],
              text,
              undefined,
              { ...rawMessage, body: { content: rawMessage.content } },
            )
          ).staticAllow,
        ).toBe(false);
      }
    },
  );

  test("does not match missing or non-string fields, including Python", async () => {
    const python = vi.fn(() => true);
    for (const raw of [undefined, {}, { content: '{"text":null}' }, { content: '{"text":42}' }]) {
      for (const rule of fieldRules) {
        expect((await evaluateLarkMessageRules([rule], [], text, python, raw)).staticAllow).toBe(
          false,
        );
      }
    }
    expect(python).not.toHaveBeenCalled();
  });

  test("applies extracted deny values before a matching body allow rule", async () => {
    const evaluation = await evaluateLarkMessageRules(
      [{ id: "allow", type: "equals", value: text }],
      [{ id: "deny", type: "contains", value: "ots", input }],
      text,
      undefined,
      rawMessage,
    );
    expect(resolveLarkMessageRuleDecision(evaluation).proceed).toBe(false);
  });

  test("matches equals rules only when the text is identical", async () => {
    expect(
      (await evaluateLarkMessageRules([{ id: "e", type: "equals", value: text }], [], text))
        .staticAllow,
    ).toBe(true);
    expect(
      (await evaluateLarkMessageRules([{ id: "e", type: "equals", value: "线上支付" }], [], text))
        .staticAllow,
    ).toBe(false);
  });

  test("matches contains rules against a substring", async () => {
    expect(
      (await evaluateLarkMessageRules([{ id: "c", type: "contains", value: "支付" }], [], text))
        .staticAllow,
    ).toBe(true);
    expect(
      (await evaluateLarkMessageRules([{ id: "c", type: "contains", value: "无关" }], [], text))
        .staticAllow,
    ).toBe(false);
  });

  test("matches starts_with rules against the prefix", async () => {
    expect(
      (await evaluateLarkMessageRules([{ id: "s", type: "starts_with", value: "线上" }], [], text))
        .staticAllow,
    ).toBe(true);
    expect(
      (await evaluateLarkMessageRules([{ id: "s", type: "starts_with", value: "支付" }], [], text))
        .staticAllow,
    ).toBe(false);
  });

  test.each([
    { message: "线上支付失败排查", value: "支付", matches: false },
    { message: "线上支付失败排查", value: "成功", matches: true },
    { message: "Alert", value: "alert", matches: true },
    { message: " Alert ", value: " Alert ", matches: false },
    { message: "", value: "支付", matches: true },
  ])(
    "uses not_contains in both lists for $message / $value",
    async ({ message, value, matches }) => {
      const rule = { id: "not-contains", type: "not_contains" as const, value };
      const allow = await evaluateLarkMessageRules([rule], [], message);
      const deny = await evaluateLarkMessageRules([], [rule], message);
      expect(allow.staticAllow).toBe(matches);
      expect(deny.staticDeny).toBe(matches);
      expect(resolveLarkMessageRuleDecision(allow).proceed).toBe(matches);
      expect(resolveLarkMessageRuleDecision(deny).proceed).toBe(!matches);
    },
  );

  test("keeps not_contains deny precedence with extracted values", async () => {
    const deny = { id: "deny", type: "not_contains" as const, value: "approved", input };
    const allow = { id: "allow", type: "contains" as const, value: "支付" };
    for (const [raw, proceed] of [
      [rawMessage, false],
      [{ content: '{"text":"approved"}' }, true],
      [{ content: '{"text":null}' }, true],
      [{ content: '{"text":42}' }, true],
      [{}, true],
    ] as const) {
      expect(
        resolveLarkMessageRuleDecision(
          await evaluateLarkMessageRules([allow], [deny], text, undefined, raw),
        ).proceed,
      ).toBe(proceed);
    }
  });

  test("matches ends_with rules against the suffix", async () => {
    expect(
      (await evaluateLarkMessageRules([{ id: "en", type: "ends_with", value: "排查" }], [], text))
        .staticAllow,
    ).toBe(true);
    expect(
      (await evaluateLarkMessageRules([{ id: "en", type: "ends_with", value: "线上" }], [], text))
        .staticAllow,
    ).toBe(false);
  });

  test("resolves a static value deny before allowing", async () => {
    const evaluation = await evaluateLarkMessageRules(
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

  test("proceeds and replies to all messages when allow and deny lists are both empty", async () => {
    const evaluation = await evaluateLarkMessageRules([], [], text);
    expect(evaluation.allowExists).toBe(false);
    expect(resolveLarkMessageRuleDecision(evaluation)).toEqual({
      proceed: true,
      aiAllowRules: [],
      aiDenyRules: [],
    });
  });

  test("explains which message whitelist rules missed and which deny rule matched", async () => {
    const allow = await evaluateLarkMessageRules(
      [
        {
          id: "a",
          type: "contains",
          value: "【数据监控-bamboo-",
          input: { type: "raw_message", path: "message_content.title" },
        },
        { id: "b", type: "regex", pattern: "bamboo" },
      ],
      [],
      text,
    );
    expect(allow.failureReason).toBe(
      "未命中消息允许规则（白名单）：包含「【数据监控-bamboo-」（取值 message_content.title）、正则 /bamboo/",
    );
    const deny = await evaluateLarkMessageRules(
      [],
      [{ id: "d", type: "contains", value: "线上" }],
      text,
    );
    expect(deny.failureReason).toBe("命中消息拒绝规则（黑名单）：包含「线上」");
  });

  test("reports the unmatched or matched leaf of a message rule tree", async () => {
    const event = {
      eventId: "event",
      messageId: "message",
      chatId: "chat",
      chatType: "group",
      openId: "sender",
      unionId: null,
      threadId: null,
      rootMessageId: null,
      displayName: "sender",
      topicName: "",
      text: "hello",
    };
    const allow = await evaluateLarkMessageRuleConfig(
      {
        messageAllowTree: {
          id: "root",
          type: "or",
          children: [
            {
              id: "a",
              type: "leaf",
              scope: "message",
              rule: { id: "r1", type: "contains", value: "bamboo" },
            },
            {
              id: "b",
              type: "leaf",
              scope: "message",
              rule: { id: "r2", type: "regex", pattern: "支付" },
            },
          ],
        },
      },
      event,
    );
    expect(allow.failureReason).toBe("未命中消息允许规则（白名单）：包含「bamboo」、正则 /支付/");
    const deny = await evaluateLarkMessageRuleConfig(
      {
        messageDenyTree: {
          id: "root",
          type: "or",
          children: [
            {
              id: "a",
              type: "leaf",
              scope: "message",
              rule: { id: "r1", type: "contains", value: "hello" },
            },
            {
              id: "b",
              type: "leaf",
              scope: "message",
              rule: { id: "r2", type: "contains", value: "world" },
            },
          ],
        },
      },
      event,
    );
    expect(deny.failureReason).toBe("命中消息拒绝规则（黑名单）：包含「hello」");
  });
});

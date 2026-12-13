import { describe, expect, test } from "vitest";
import { evaluateLarkPythonMessagePredicate as evaluate } from "./lark-python-message-predicate.js";
import { decodeMessage, decodePersonalMessagePayload } from "./user-session/protocol/proto.js";
import { personalTaskEvent } from "./lark-task-identity-adapter.js";
import { resolveLarkMessageRuleInput } from "@getpaseo/protocol/channel/lark/message-rule-input";
import { buildLarkPromptVariables, renderLarkPromptTemplate } from "./lark-prompt-variables.js";
import { formatLarkTaskMessageBody } from "../../../../../app/src/screens/settings/channels/lark-task-message-body.js";

describe("evaluateLarkPythonMessagePredicate", () => {
  test("uses decoded nested image properties in display, field rules, Python and Agent prompts", async () => {
    const body = {
      text: "1+1",
      richText: {
        elements: {
          dictionary: {
            "1": { tag: 2, property: { encoding: "base64", data: "EgppbWdfdjNfa2V5OIAFQOAD" } },
          },
        },
      },
    };
    const message = decodeMessage({ type: 4, content: Buffer.from("0a03312b31", "hex") }, false);
    message.raw.content = decodePersonalMessagePayload(
      4,
      Buffer.from(JSON.stringify(body)),
      message.content,
    );
    const event = personalTaskEvent(message);
    const value = resolveLarkMessageRuleInput({
      input: {
        type: "raw_message",
        path: "message_content.richText.elements.dictionary[1].property.token",
      },
      text: event.text,
      rawMessage: event.rawMessage,
    });
    expect(value).toBe("img_v3_key");
    const display = formatLarkTaskMessageBody(event.text, event.rawMessage);
    const variables = await buildLarkPromptVariables({
      event,
      supplementalEvents: [],
      name: "替身",
      projectVariables: {},
    });
    const prompt = renderLarkPromptTemplate("{{message}}", variables);
    const displayed = JSON.parse(display);
    expect(displayed.richText.elements.dictionary["1"].property).toEqual({
      token: "img_v3_key",
      originWidth: 640,
      originHeight: 480,
    });
    expect(JSON.parse(JSON.parse(prompt).content)).toEqual(displayed);
    expect(
      await evaluate(
        [
          "image = message_content['richText']['elements']['dictionary']['1']['property']",
          "result = image['token'] == value == 'img_v3_key' and image['originWidth'] == 640 and message_text == '1+1' and 'encoding' not in image",
        ].join("\n"),
        value!,
        { message: event.rawMessage, messageText: event.text, throwOnError: true },
      ),
    ).toBe(true);
  });

  test("uses preconverted personal content in field rules and real Python execution", async () => {
    const message = decodeMessage({ type: 4, content: Buffer.from("0a03312b31", "hex") }, false);
    const event = personalTaskEvent(message);
    const value = resolveLarkMessageRuleInput({
      input: { type: "raw_message", path: "message_content.text" },
      text: event.text,
      rawMessage: event.rawMessage,
    });
    expect(value).toBe("1+1");
    const variables = await buildLarkPromptVariables({
      event,
      supplementalEvents: [],
      name: "替身",
      projectVariables: {},
    });
    const prompt = renderLarkPromptTemplate("{{message}}", variables);
    expect(JSON.parse(JSON.parse(prompt).content)).toEqual({ text: "1+1" });
    expect(variables.message_text).toBe("1+1");
    expect(
      await evaluate("result = message_content['text'] == message_text == value == '1+1'", value!, {
        message: event.rawMessage,
        messageText: event.text,
        throwOnError: true,
      }),
    ).toBe(true);
  });

  test("provides raw message, parsed content, and exact text without replacing selected value", async () => {
    const message = {
      message_id: "om_card",
      content: JSON.stringify({ elements: [{ tag: "button", value: { result_id: 123 } }] }),
      mentions: [{ id: { open_id: "ou_sender" } }],
    };
    const messageText = "  结算报警 {{message_text}}\n[确认报警]  ";
    const script = [
      "result = (",
      "    isinstance(message, dict)",
      "    and isinstance(message_content, dict)",
      "    and message['message_id'] == 'om_card'",
      "    and isinstance(message['content'], str)",
      "    and message['mentions'][0]['id']['open_id'] == 'ou_sender'",
      "    and message_content['elements'][0]['value']['result_id'] == 123",
      `    and message_text == ${JSON.stringify(messageText)}`,
      "    and value == 'ou_sender'",
      ")",
    ].join("\n");
    expect(await evaluate(script, "ou_sender", { message, messageText })).toBe(true);
  });

  test("accepts dictionary content without changing the original object", async () => {
    const message = { content: { text: "结算问题", nested: { enabled: true } } };
    expect(
      await evaluate(
        "message_content['nested']['enabled'] = False\nresult = message_content['text'] == '结算问题'",
        "结算问题",
        { message },
      ),
    ).toBe(true);
    expect(message.content.nested.enabled).toBe(true);
  });

  test("reads API body.content when top-level content is absent", async () => {
    expect(
      await evaluate(
        "result = 'content' not in message and isinstance(message['body']['content'], str) and message_content.get('text') == '扫描正文'",
        "扫描正文",
        { message: { body: { content: '{"text":"扫描正文"}' } } },
      ),
    ).toBe(true);
  });

  test.each([
    ["present content", '{"text":"实时正文"}', { text: "实时正文" }],
    ["null content", null, {}],
    ["invalid content", "{invalid", {}],
  ])("keeps top-level %s authoritative", async (_name, content, expected) => {
    expect(
      await evaluate(
        `result = message_content == json.loads(${JSON.stringify(JSON.stringify(expected))})`,
        "归一化正文",
        { message: { content, body: { content: '{"text":"其他正文"}' } } },
      ),
    ).toBe(true);
  });

  test.each([
    ["missing message", undefined],
    ["missing content", {}],
    ["null content", { content: null }],
    ["invalid JSON", { content: "{invalid" }],
    ["JSON array", { content: "[]" }],
    ["JSON null", { content: "null" }],
    ["JSON number", { content: "123" }],
    ["JSON string", { content: '"正文"' }],
    ["double-encoded object", { content: JSON.stringify('{"text":"正文"}') }],
  ])("uses an empty content dict for %s", async (_name, message) => {
    expect(
      await evaluate(
        "result = isinstance(message, dict) and message_content == {} and '结算' in message_text",
        "结算问题",
        { message },
      ),
    ).toBe(true);
  });

  test("preserves explicitly empty text independently of value", async () => {
    expect(
      await evaluate("result = message_text == '' and value == 'oc_group'", "oc_group", {
        messageText: "",
      }),
    ).toBe(true);
  });

  test("retains invalid original content", async () => {
    expect(
      await evaluate(
        "result = message_content == {} and message['content'] == '{invalid'",
        "正文",
        {
          message: { content: "{invalid" },
        },
      ),
    ).toBe(true);
  });

  test("retains timeouts, script errors and boolean result validation", async () => {
    expect(await evaluate("while True: pass", "正文", { timeoutMs: 50 })).toBe(false);
    expect(await evaluate("result = missing_value", "正文")).toBe(false);
    expect(await evaluate("result = 'true'", "正文")).toBe(false);
    expect(await evaluate("result = '结算' in value", "结算问题")).toBe(true);
  });

  test("treats an unserializable message as a non-match", async () => {
    const message: Record<string, unknown> = {};
    message.self = message;
    expect(await evaluate("result = True", "正文", { message })).toBe(false);
  });
});

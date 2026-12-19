import { afterEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { LarkGroupMessageProcessorSchema } from "@getpaseo/protocol/messages";
import { writeProjectConfigForProject } from "../../project/project-config-storage.js";
import { normalizeLarkApiMessage, normalizeLarkMessageEvent } from "./lark-message-format.js";
import {
  formatLarkGroupMessageProcessorPrompt,
  readLarkGroupMessageProcessorProjectVariables,
  renderLarkGroupMessageProcessorTemplate,
} from "./lark-group-message-processor-prompt.js";

describe("group processor prompt variables", async () => {
  const raw = {
    message_id: "om_1",
    chat_id: "oc_1",
    message_type: "text",
    content: '{"text":"原文 {{unknown}}"}',
    custom: { key: "原始值" },
  };
  const event = normalizeLarkMessageEvent({
    message: raw,
    sender: { sender_type: "user", sender_id: { open_id: "ou_1" } },
  })!;
  test("preserves event and API raw objects and inserts values once", async () => {
    expect(event.rawMessage).toEqual(raw);
    const api = { ...raw, msg_type: "text", body: { content: raw.content } };
    expect(normalizeLarkApiMessage(api, "oc_1")?.rawMessage).toEqual(api);
    expect(
      renderLarkGroupMessageProcessorTemplate(
        "{{message}} / {{ message_text }} / {{service.owner}}",
        {
          message: JSON.stringify(event.rawMessage),
          message_text: event.text,
          "service.owner": "张三",
        },
      ),
    ).toBe(`${JSON.stringify(raw)} / 原文 {{unknown}} / 张三`);
  });
  test("rejects all unknown variables and ignores inherited properties", async () => {
    expect(() => renderLarkGroupMessageProcessorTemplate("{{missing}} {{toString}}", {})).toThrow(
      "missing、toString",
    );
    expect(() => renderLarkGroupMessageProcessorTemplate("{{__proto__}}", {})).toThrow("__proto__");
  });
  test("keeps prompts without variables unchanged", async () => {
    expect(renderLarkGroupMessageProcessorTemplate("请回答", {})).toBe("请回答");
  });
  test("fails clearly when the original message is unavailable", async () => {
    expect(() =>
      renderLarkGroupMessageProcessorTemplate("{{message}}", { message: undefined }),
    ).toThrow("message");
  });
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });
  function processor() {
    return LarkGroupMessageProcessorSchema.parse({
      id: "processor",
      name: "处理器",
      enabled: true,
      botId: "bot",
      replyPrompt: "{{message}} {{message_time}} {{service_owner}}",
      target: { kind: "workspace", cwd: null, workspaceId: null, projectId: "prj_test" },
      createdAt: "",
      updatedAt: "",
    });
  }
  test("controls automatic message content and never adds the substitute context block", async () => {
    const value = processor();
    value.replyPrompt = "回答";
    value.includeCurrentMessage = false;
    const input = {
      processor: value,
      event,
      supplementalEvents: [{ ...event, messageId: "om_before", text: "前文秘密" }],
      audience: { passes: true, groupAllowRules: [], groupDenyRules: [] },
      chatName: null,
      projectVariables: {},
    };
    const prompt = await formatLarkGroupMessageProcessorPrompt(input);
    expect(prompt).not.toContain("原文");
    expect(prompt).not.toContain("前文秘密");
    expect(prompt).not.toContain("lark_substitute_message_context");
    value.includeCurrentMessage = true;
    const enabled = await formatLarkGroupMessageProcessorPrompt(input);
    expect(enabled).toContain("原文");
    expect(enabled).not.toContain("前文秘密");
    expect(enabled).not.toContain("lark_substitute_message_context");
  });
  test("extracts regex fields and Python strings even when automatic current message is off", async () => {
    const value = processor();
    value.includeCurrentMessage = false;
    value.replyPrompt = "{{selected}} / {{python_value}}";
    value.promptVariables = [
      {
        name: "selected",
        type: "regex",
        pattern: "原始(.*)",
        input: { type: "raw_message", path: "message.custom.key" },
      },
      { name: "python_value", type: "python", script: "result = message_content['text']" },
    ];
    expect(
      await formatLarkGroupMessageProcessorPrompt({
        processor: value,
        event,
        supplementalEvents: [],
        audience: { passes: true, groupAllowRules: [], groupDenyRules: [] },
        chatName: null,
        projectVariables: {},
      }),
    ).toContain("值 / 原文 {{unknown}}");
  });
  test("reads managed Project variables and supports exact names and existing snake-case aliases", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "lark-processor-prompt-"));
    homes.push(home);
    expect(
      (
        await writeProjectConfigForProject({
          paseoHome: home,
          project: { projectId: "prj_test", rootPath: null },
          config: {
            project: { variables: { "service.owner": "张三", message_text: "不能覆盖正文" } },
          },
          expectedRevision: null,
        })
      ).ok,
    ).toBe(true);
    const value = processor();
    const variables = await readLarkGroupMessageProcessorProjectVariables({
      processor: value,
      paseoHome: home,
      logger: pino({ level: "silent" }),
    });
    expect(variables).toEqual({
      "service.owner": "张三",
      service_owner: "张三",
      message_text: "不能覆盖正文",
    });
    const prompt = await formatLarkGroupMessageProcessorPrompt({
      processor: value,
      event: { ...event, createTime: 1_797_350_400 },
      supplementalEvents: [],
      audience: { passes: true, groupAllowRules: [], groupDenyRules: [] },
      chatName: null,
      projectVariables: variables,
    });
    expect(prompt).toContain(
      `${JSON.stringify(raw)} ${new Date(1_797_350_400_000).toISOString()} 张三`,
    );
    expect(prompt).not.toContain("不能覆盖正文");
  });
  test("uses the shared semantic policies with deny priority and escaped descriptions", async () => {
    const value = processor();
    value.replyPrompt = "回答";
    value.messageAllowlist = [{ id: "q", type: "ai", description: "支付 <问题>" }];
    value.messageDenylist = [{ id: "d", type: "ai", description: "秘密 & 凭据" }];
    const prompt = await formatLarkGroupMessageProcessorPrompt({
      processor: value,
      event,
      supplementalEvents: [],
      audience: { passes: true, groupAllowRules: ["研发"], groupDenyRules: ["非工作"] },
      chatName: "群",
      projectVariables: {},
    });
    expect(prompt).toContain("<allow>支付 &lt;问题&gt;</allow>");
    expect(prompt).toContain("<deny>秘密 &amp; 凭据</deny>");
    expect(prompt).toContain("<group_category_policy>");
    expect(prompt).toContain("<deny>非工作</deny>");
    expect(prompt).toContain("If it matches any deny rule");
    expect(prompt).toContain("<paseo-no-substitute-answer>reason</paseo-no-substitute-answer>");
  });
});

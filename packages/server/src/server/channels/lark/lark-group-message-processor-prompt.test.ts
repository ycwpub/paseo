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

describe("group processor prompt variables", () => {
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
  test("preserves event and API raw objects and inserts values once", () => {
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
  test("rejects all unknown variables and ignores inherited properties", () => {
    expect(() => renderLarkGroupMessageProcessorTemplate("{{missing}} {{toString}}", {})).toThrow(
      "missing、toString",
    );
    expect(() => renderLarkGroupMessageProcessorTemplate("{{__proto__}}", {})).toThrow("__proto__");
  });
  test("keeps prompts without variables unchanged", () => {
    expect(renderLarkGroupMessageProcessorTemplate("请回答", {})).toBe("请回答");
  });
  test("fails clearly when the original message is unavailable", () => {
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
      aiFilterPrompt: "{{message_text}}",
      target: { kind: "workspace", cwd: null, workspaceId: null, projectId: "prj_test" },
      createdAt: "",
      updatedAt: "",
    });
  }
  test("reads managed Project variables and supports exact names and existing snake-case aliases", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "lark-processor-prompt-"));
    homes.push(home);
    expect(
      writeProjectConfigForProject({
        paseoHome: home,
        project: { projectId: "prj_test", rootPath: null },
        config: {
          project: { variables: { "service.owner": "张三", message_text: "不能覆盖正文" } },
        },
        expectedRevision: null,
      }).ok,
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
    const prompt = formatLarkGroupMessageProcessorPrompt({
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
    expect(prompt).toContain(`判断规则：${event.text}`);
    expect(prompt).not.toContain("不能覆盖正文");
  });
  test("uses the shared semantic policies with deny priority and escaped descriptions", () => {
    const value = processor();
    value.replyPrompt = "回答";
    value.questionAllowlist = [{ id: "q", description: "支付 <问题>" }];
    value.questionDenylist = [{ id: "d", description: "秘密 & 凭据" }];
    const prompt = formatLarkGroupMessageProcessorPrompt({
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
    expect(prompt).toContain("<paseo-no-substitute-answer />");
  });
});

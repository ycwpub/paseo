import { describe, expect, it } from "vitest";
import type {
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { buildChatMatter, messageDigest } from "./lark-workbench-matters.js";
import {
  buildMatterSummaryPrompt,
  changedSummaryMessages,
  normalizeSubMatters,
  parseMatterSummaryModelOutput,
} from "./lark-workbench-matter-summary.js";
import { selectMatterSummaryContext } from "./lark-workbench-matters.js";

const base = 1_760_000_000_000;
const message = (overrides: Partial<LarkWorkbenchMessage> = {}): LarkWorkbenchMessage => ({
  id: "i1",
  accountId: "account",
  accountVersion: 1,
  messageId: "m1",
  chatId: "chat",
  chatType: "group",
  senderId: "person",
  content: "请处理",
  createTime: base,
  outbound: false,
  source: "realtime",
  categories: ["mention"],
  completed: false,
  ...overrides,
});

function matterFor(messages: LarkWorkbenchMessage[]): LarkWorkbenchMatter {
  return buildChatMatter({ accountId: "account", chatId: "chat", messages })!;
}

describe("飞书工作台事项总结", () => {
  it("解析最终 JSON、忽略代码块并接收上下文扩展请求", () => {
    expect(
      parseMatterSummaryModelOutput(
        '```json\n{"action":"final","summary":"总结","subMatters":[{"title":"子事项","summary":"说明","status":"open","messageIds":["m1"]}]}\n```',
      ),
    ).toEqual({
      kind: "final",
      summary: "总结",
      subMatters: [{ title: "子事项", summary: "说明", status: "open", messageIds: ["m1"] }],
    });
    expect(
      parseMatterSummaryModelOutput(
        '{"action":"need_context","contextRequest":{"before":6,"after":2}}',
      ),
    ).toEqual({ kind: "need_context", before: 6, after: 2 });
    expect(() => parseMatterSummaryModelOutput('{"action":"final"}')).toThrow("未返回总结内容");
  });
  it("宽松解析数字 id、sourceMessageIds 与 completed 等模型输出变体", () => {
    const parsed = parseMatterSummaryModelOutput(
      '```json\n{"action":"final","summary":"总结","subMatters":[{"id":21,"name":"跟进发票","description":"已提交","completed":true,"sourceMessageIds":["m1",42]}]}\n```',
    );
    expect(parsed).toEqual({
      kind: "final",
      summary: "总结",
      subMatters: [
        {
          id: "21",
          title: "跟进发票",
          summary: "已提交",
          status: "done",
          messageIds: ["m1", "42"],
        },
      ],
    });
    expect(() => parseMatterSummaryModelOutput("not json")).toThrow("未返回有效 JSON");
  });
  it("合并子事项时保留已有 id、按标题匹配并过滤不存在的消息", () => {
    const matter = {
      ...matterFor([message(), message({ id: "i2", messageId: "m2", createTime: base + 1000 })]),
      subMatters: [
        {
          id: "existing-id",
          title: "跟进发布",
          summary: "旧说明",
          status: "open" as const,
          messageIds: ["m1"],
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
      ],
    };
    const normalized = normalizeSubMatters(
      [
        {
          id: "existing-id",
          title: "跟进发布",
          summary: "新说明",
          status: "done",
          messageIds: ["m1", "missing"],
        },
        { title: "整理会议", summary: "新子事项", status: "open", messageIds: ["m2"] },
      ],
      matter,
      "2026-12-19T01:00:00.000Z",
    );
    expect(normalized[0]).toMatchObject({
      id: "existing-id",
      summary: "新说明",
      status: "done",
      messageIds: ["m1"],
      updatedAt: "2026-12-19T01:00:00.000Z",
    });
    expect(normalized[1]!.title).toBe("整理会议");
    expect(normalized[1]!.id).not.toBe("existing-id");
    expect(normalized[1]!.messageIds).toEqual(["m2"]);
  });
  it("增量计算只返回新增或变更的上下文消息，手动强制更新返回全部", () => {
    const first = message();
    const matter = {
      ...matterFor([first]),
      summary: "已有总结",
      summaryContextDigests: { [first.messageId]: messageDigest(first) },
    };
    const second = message({
      id: "i2",
      messageId: "m2",
      content: "新消息",
      createTime: base + 60_000,
    });
    expect(changedSummaryMessages([first, second], matter).map((entry) => entry.messageId)).toEqual(
      ["m2"],
    );
    const edited = { ...first, content: "修改后的消息" };
    expect(
      changedSummaryMessages([edited, second], matter).map((entry) => entry.messageId),
    ).toEqual(["m1", "m2"]);
    expect(
      changedSummaryMessages([first, second], matter, { force: true }).map(
        (entry) => entry.messageId,
      ),
    ).toEqual(["m1", "m2"]);
  });
  it("构造提示词包含已有总结、子事项、变更消息和上下文预算", () => {
    const changed = message({ content: "@我 请跟进发布" });
    const matter = {
      ...matterFor([changed]),
      summary: "旧总结",
      subMatters: [
        {
          id: "sub-1",
          title: "发布",
          summary: "旧约定",
          status: "done" as const,
          messageIds: ["m1"],
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
      ],
    };
    const context = selectMatterSummaryContext([changed]);
    const prompt = buildMatterSummaryPrompt({
      matter,
      messages: [changed],
      context,
      round: 0,
      mustFinalize: false,
    });
    const payload = JSON.parse(prompt) as {
      previous: { summary: string; subMatters: Array<{ id: string }> };
      changedMessages: Array<{ messageId: string; content: string; isMention: boolean }>;
      context: { radius: { before: number; after: number }; mentionMessageIds: string[] };
    };
    expect(payload.previous.summary).toBe("旧总结");
    expect(payload.previous.subMatters[0]!.id).toBe("sub-1");
    expect(payload.changedMessages[0]).toMatchObject({
      messageId: "m1",
      content: "@我 请跟进发布",
      isMention: true,
    });
    expect(payload.context.radius).toEqual({ before: 3, after: 3 });
    expect(payload.context.mentionMessageIds).toEqual(["m1"]);
  });
});

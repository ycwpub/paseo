import { describe, expect, it, vi } from "vitest";
import type { AgentPermissionRequest } from "../../agent/agent-sdk-types.js";
import {
  LarkPersonalQuestionService,
  formatLarkPersonalQuestionText,
  normalizeLarkPersonalQuestions,
  parseLarkPersonalQuestionReply,
  type LarkPersonalQuestionPorts,
  type LarkPersonalQuestionRecord,
} from "./lark-personal-question.js";

function question(overrides: Partial<AgentPermissionRequest> = {}): AgentPermissionRequest {
  return {
    id: "req-1",
    provider: "claude",
    name: "question",
    kind: "question",
    title: "补充信息",
    input: {
      questions: [{ header: "poi", question: "请提供 POI ID", options: [] }],
    },
    ...overrides,
  };
}

function harness(ports: Partial<LarkPersonalQuestionPorts> = {}) {
  let now = 1_000_000;
  const sendText = vi.fn(async () => ({ messageId: "m-1" }));
  const respond = vi.fn(async () => undefined);
  const service = new LarkPersonalQuestionService({
    sendText,
    respond,
    now: () => now,
    ttlMs: 60_000,
    ...ports,
  });
  return { service, sendText, respond, tick: (ms: number) => (now += ms) };
}

describe("normalizeLarkPersonalQuestions", () => {
  it("normalizes question keys, titles and options", () => {
    const request = question({
      input: {
        questions: [
          {
            header: "scope",
            question: "选择范围？",
            options: [{ label: "A" }, { label: "B" }],
            multiSelect: false,
          },
        ],
      },
    });
    expect(normalizeLarkPersonalQuestions(request)).toEqual([
      { key: "scope", title: "选择范围？", options: ["A", "B"], multiple: false, secret: false },
    ]);
  });

  it("accepts the async-question shape with string options and a title field", () => {
    expect(
      normalizeLarkPersonalQuestions(
        question({
          input: { questions: [{ title: "部署目标？", options: ["新建泳道", "已有泳道"] }] },
        }),
      ),
    ).toEqual([
      {
        key: "部署目标？",
        title: "部署目标？",
        options: ["新建泳道", "已有泳道"],
        multiple: false,
        secret: false,
      },
    ]);
  });

  it("marks secret and rejects missing or duplicate keys", () => {
    expect(
      normalizeLarkPersonalQuestions(
        question({ input: { questions: [{ isSecret: true, question: "密钥？" }] } }),
      ),
    ).toEqual([{ key: "密钥？", title: "密钥？", options: [], multiple: false, secret: true }]);
    expect(() =>
      normalizeLarkPersonalQuestions(question({ input: { questions: [{ options: [] }] } })),
    ).toThrow(/Unsupported personal question/);
    expect(() =>
      normalizeLarkPersonalQuestions(
        question({
          input: {
            questions: [
              { header: "a", question: "一" },
              { header: "a", question: "二" },
            ],
          },
        }),
      ),
    ).toThrow(/Unsupported personal question/);
  });
});

describe("formatLarkPersonalQuestionText", () => {
  it("renders a free-text question", () => {
    const questions = normalizeLarkPersonalQuestions(question());
    expect(formatLarkPersonalQuestionText(questions)).toBe(
      "Paseo 需要你补充信息：\n请提供 POI ID\n请回复对应内容；选择项可回复序号或选项文字。",
    );
  });

  it("renders numbered options and multi-select hint", () => {
    const questions = normalizeLarkPersonalQuestions(
      question({
        input: {
          questions: [
            {
              header: "scope",
              question: "选择范围？",
              options: [{ label: "A" }, { label: "B" }],
              multiSelect: true,
            },
          ],
        },
      }),
    );
    expect(formatLarkPersonalQuestionText(questions)).toBe(
      "Paseo 需要你补充信息：\n选择范围？\n  1. A\n  2. B\n  （多选请用逗号分隔序号）\n请回复对应内容；选择项可回复序号或选项文字。",
    );
  });

  it("asks for one line per question when several are pending", () => {
    const questions = normalizeLarkPersonalQuestions(
      question({
        input: {
          questions: [
            { header: "poi", question: "POI？" },
            { header: "oid", question: "订单号？" },
          ],
        },
      }),
    );
    expect(formatLarkPersonalQuestionText(questions)).toContain(
      "共 2 个问题，请按顺序分 2 行回复。",
    );
  });
});

describe("parseLarkPersonalQuestionReply", () => {
  const free = normalizeLarkPersonalQuestions(question());

  it("parses a free-text answer", () => {
    expect(parseLarkPersonalQuestionReply(free, "  poi_123 ")).toEqual({ poi: "poi_123" });
  });

  it("parses option number and label", () => {
    const options = normalizeLarkPersonalQuestions(
      question({
        input: {
          questions: [
            {
              header: "scope",
              question: "选择？",
              options: [{ label: "雅高" }, { label: "明怡" }],
            },
          ],
        },
      }),
    );
    expect(parseLarkPersonalQuestionReply(options, "2")).toEqual({ scope: "明怡" });
    expect(parseLarkPersonalQuestionReply(options, "雅高")).toEqual({ scope: "雅高" });
  });

  it("parses comma-separated multi-select", () => {
    const multiple = normalizeLarkPersonalQuestions(
      question({
        input: {
          questions: [
            {
              header: "ids",
              question: "选择？",
              options: [{ label: "A" }, { label: "B" }, { label: "C" }],
              multiSelect: true,
            },
          ],
        },
      }),
    );
    expect(parseLarkPersonalQuestionReply(multiple, "1, 3")).toEqual({ ids: "A, C" });
  });

  it("returns null for an invalid option and empty reply", () => {
    const options = normalizeLarkPersonalQuestions(
      question({
        input: {
          questions: [{ header: "scope", question: "选择？", options: [{ label: "A" }] }],
        },
      }),
    );
    expect(parseLarkPersonalQuestionReply(options, "9")).toBeNull();
    expect(parseLarkPersonalQuestionReply(free, "  ")).toBeNull();
  });

  it("parses multiple questions line by line", () => {
    const multiple = normalizeLarkPersonalQuestions(
      question({
        input: {
          questions: [
            { header: "poi", question: "POI？" },
            { header: "oid", question: "订单号？" },
          ],
        },
      }),
    );
    expect(parseLarkPersonalQuestionReply(multiple, "poi_1\norder_2")).toEqual({
      poi: "poi_1",
      oid: "order_2",
    });
    expect(parseLarkPersonalQuestionReply(multiple, "only_one")).toBeNull();
  });
});

describe("LarkPersonalQuestionService", () => {
  const context = { agentId: "agent-1", accountId: "account-1", topic: { chatId: "chat-1" } };

  it("publishes the question as text and registers a pending reply", async () => {
    const h = harness();
    await h.service.publish(context, question());
    expect(h.sendText).toHaveBeenCalledWith(
      "account-1",
      { chatId: "chat-1" },
      "Paseo 需要你补充信息：\n请提供 POI ID\n请回复对应内容；选择项可回复序号或选项文字。",
    );
  });

  it("publishes into the topic the question came from", async () => {
    const h = harness();
    const topic = { chatId: "chat-1", threadId: "thread-1", rootId: "root-1", messageId: "m-9" };
    await h.service.publish({ ...context, topic }, question());
    expect(h.sendText).toHaveBeenCalledWith(
      "account-1",
      topic,
      expect.stringContaining("请提供 POI ID"),
    );
  });

  it("does not republish the same request for the same chat", async () => {
    const h = harness();
    await h.service.publish(context, question());
    await h.service.publish(context, question());
    expect(h.sendText).toHaveBeenCalledTimes(1);
  });

  it("skips secret questions", async () => {
    const h = harness();
    await h.service.publish(
      context,
      question({ input: { questions: [{ header: "k", question: "密钥？", isSecret: true }] } }),
    );
    expect(h.sendText).not.toHaveBeenCalled();
  });

  it("consumes the owner reply and responds with answers", async () => {
    const h = harness();
    await h.service.publish(context, question());
    const consumed = await h.service.consumeReply({
      accountId: "account-1",
      chatId: "chat-1",
      fromId: "user-1",
      userId: "user-1",
      reply: "poi_123",
    });
    expect(consumed).toBe(true);
    expect(h.respond).toHaveBeenCalledWith("agent-1", "req-1", {
      behavior: "allow",
      selectedActionId: "allow",
      updatedInput: {
        questions: [{ header: "poi", question: "请提供 POI ID", options: [] }],
        answers: { poi: "poi_123" },
      },
    });
  });

  it("accepts an answer that was prefixed with a command", async () => {
    const h = harness();
    await h.service.publish(
      context,
      question({
        input: {
          questions: [{ header: "scope", question: "选择？", options: [{ label: "A" }] }],
        },
      }),
    );
    const consumed = await h.service.consumeReply({
      accountId: "account-1",
      chatId: "chat-1",
      fromId: "user-1",
      userId: "user-1",
      reply: "/ai 1",
    });
    expect(consumed).toBe(true);
    expect(h.respond).toHaveBeenCalledWith(
      "agent-1",
      "req-1",
      expect.objectContaining({
        updatedInput: expect.objectContaining({ answers: { scope: "A" } }),
      }),
    );
  });

  it("ignores replies from other senders and keeps pending", async () => {
    const h = harness();
    await h.service.publish(context, question());
    const consumed = await h.service.consumeReply({
      accountId: "account-1",
      chatId: "chat-1",
      fromId: "someone-else",
      userId: "user-1",
      reply: "poi_123",
    });
    expect(consumed).toBe(false);
    expect(h.respond).not.toHaveBeenCalled();
  });

  it("consumes an unparseable reply with a hint instead of falling through", async () => {
    const h = harness();
    const topic = { chatId: "chat-1", threadId: "thread-1", rootId: "root-1" };
    await h.service.publish(
      { ...context, topic },
      question({
        input: {
          questions: [{ header: "scope", question: "选择？", options: [{ label: "A" }] }],
        },
      }),
    );
    const consumed = await h.service.consumeReply({
      accountId: "account-1",
      chatId: "chat-1",
      fromId: "user-1",
      userId: "user-1",
      reply: "9",
    });
    expect(consumed).toBe(true);
    expect(h.respond).not.toHaveBeenCalled();
    expect(h.sendText).toHaveBeenLastCalledWith(
      "account-1",
      topic,
      "没有识别到有效回答，请按提示重新回复。\n回复「取消」可跳过该问题。",
    );
    // The question stays pending so the owner can retry.
    expect(
      await h.service.consumeReply({
        accountId: "account-1",
        chatId: "chat-1",
        fromId: "user-1",
        userId: "user-1",
        reply: "1",
      }),
    ).toBe(true);
    expect(h.respond).toHaveBeenCalledTimes(1);
  });

  it("skips the question when the owner replies cancel", async () => {
    const h = harness();
    await h.service.publish(context, question());
    expect(
      await h.service.consumeReply({
        accountId: "account-1",
        chatId: "chat-1",
        fromId: "user-1",
        userId: "user-1",
        reply: "取消",
      }),
    ).toBe(true);
    expect(h.respond).toHaveBeenCalledWith("agent-1", "req-1", {
      behavior: "deny",
      message: "用户通过飞书跳过该问题",
    });
  });

  it("drops a pending reply after its ttl", async () => {
    const h = harness();
    await h.service.publish(context, question());
    h.tick(61_000);
    const consumed = await h.service.consumeReply({
      accountId: "account-1",
      chatId: "chat-1",
      fromId: "user-1",
      userId: "user-1",
      reply: "poi_123",
    });
    expect(consumed).toBe(false);
    expect(h.respond).not.toHaveBeenCalled();
  });

  it("resolves a pending reply by agent and request id", async () => {
    const h = harness();
    await h.service.publish(context, question());
    h.service.resolve("agent-1", "req-1");
    const consumed = await h.service.consumeReply({
      accountId: "account-1",
      chatId: "chat-1",
      fromId: "user-1",
      userId: "user-1",
      reply: "poi_123",
    });
    expect(consumed).toBe(false);
  });

  it("keeps answering after a restart by reloading the pending question", async () => {
    const saved: LarkPersonalQuestionRecord[] = [];
    const first = harness({
      save: async (records) => {
        saved.splice(0, saved.length, ...records);
      },
    });
    const topic = { chatId: "chat-1", threadId: "thread-1", rootId: "root-1" };
    await first.service.publish({ ...context, topic }, question());
    expect(saved).toHaveLength(1);

    const restored = harness({ load: async () => saved });
    const consumed = await restored.service.consumeReply({
      accountId: "account-1",
      chatId: "chat-1",
      fromId: "user-1",
      userId: "user-1",
      reply: "poi_123",
    });
    expect(consumed).toBe(true);
    expect(restored.respond).toHaveBeenCalledWith(
      "agent-1",
      "req-1",
      expect.objectContaining({
        updatedInput: expect.objectContaining({ answers: { poi: "poi_123" } }),
      }),
    );
  });
});

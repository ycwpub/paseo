import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { commandQualityFixture } from "../src/server/channels/lark/lark-command-quality-fixture.js";
import { personalCommandEvent } from "../src/server/channels/lark/lark-user-command-ingress.js";

for (const kind of ["topic", "group", "private", "private-topic"])
  test(`real service personal ${kind} history`, async () => {
    const now = Date.now();
    const topic = kind === "topic" || kind === "private-topic";
    const chatThread = kind === "private" ? "100" : "";
    const source = {
      messageId: "100",
      chatId: "200",
      fromId: "123",
      type: 2,
      chatType: kind.startsWith("private") ? 1 : 2,
      content: "/ai 问题",
      rootId: topic ? "10" : "",
      parentId: topic ? "10" : "",
      threadId: topic ? "10" : chatThread,
      position: 2,
      cid: "",
      atUserIds: [],
      atMe: false,
      createTime: now,
      raw: { fromType: 1 },
    };
    const prior = {
      ...source,
      messageId: "90",
      position: 1,
      content: "模型实际读取的完整历史".repeat(100),
      createTime: now - 1000,
    };
    const root = {
      ...source,
      messageId: "10",
      threadId: "",
      rootId: "",
      content: "原始根问题",
      createTime: now - 2000,
    };
    const client = {
      start: () => {},
      stop: () => {},
      reconnect: () => {},
      sendText: mock.fn(async () => ({ messageId: "receipt" })),
      messagesByIds: mock.fn(async (ids: string[]) =>
        [source, prior, root].filter((message) => ids.includes(message.messageId)),
      ),
      history: mock.fn(async () => [prior]),
      threadHistory: mock.fn(async () => [prior]),
    };
    const turns = mock.fn();
    const h = await commandQualityFixture({
      userClient: () => client,
      client: { onStartTurn: turns },
    });
    try {
      const account = await h.service.userIdentity.store.connect({
        account: { userId: "123", name: "Self" },
        credentials: {
          userId: "123",
          region: "feishu",
          cookies: {},
          savedAt: now,
          deviceId: "device",
          appKey: "app",
          csrfToken: "csrf",
          webAppId: "web",
        },
      });
      await h.service.userIdentity.runtime.refresh();
      const config = await h.service.commandTasks.create({
        identity: { type: "user", accountId: account.id },
        command: "ai",
        name: "AI",
        description: "",
        enabled: true,
        prompt: "",
        target: {
          kind: "workspace",
          cwd: h.home,
          projectId: "project",
          workspaceId: null,
          provider: "claude",
          model: "sonnet",
          modeId: "default",
          thinkingOptionId: "high",
        },
      });
      await h.service.commandTasks.execute(config, {
        ...personalCommandEvent(source),
        text: "问题",
      });
      const execution = h.service.commandTasks.store.listExecutions()[0]!;
      assert.equal(execution.status, "completed", execution.error ?? "");
      assert.equal(turns.mock.callCount(), 1);
      const prompt = JSON.stringify(turns.mock.calls[0]!.arguments[0]);
      assert.ok(prompt.includes(prior.content));
      const context = h.service.getCurrentLarkInvocationContext(h.created[0]!)!;
      assert.ok(prompt.includes(`--invocation ${context.invocationId}`));
      assert.ok(prompt.includes("<lark_command_current_target>"));
      assert.ok(prompt.includes("长期记忆仅作辅助参考"));
      assert.equal(context.historyScope, topic ? "topic" : "chat");
      assert.equal(context.personalCommandExecutionId, execution.id);
      if (topic) {
        assert.ok(prompt.includes(root.content));
        assert.equal(client.history.mock.callCount(), 0);
      } else assert.equal(client.threadHistory.mock.callCount(), 0);
    } finally {
      await h.close();
    }
  });

test("real service bot history includes root and bound invocation", async () => {
  const turns = mock.fn();
  const list = mock.fn(async () => ({
    items: [
      {
        message_id: "prior",
        chat_id: "oc_1",
        thread_id: "thread",
        create_time: "1",
        msg_type: "text",
        body: { content: JSON.stringify({ text: "机器人完整历史".repeat(100) }) },
      },
    ],
    nextToken: null,
  }));
  const history = mock.fn(() => ({
    list,
    get: async (id: string) => ({
      message_id: id,
      chat_id: "oc_1",
      create_time: "1",
      msg_type: "text",
      body: { content: '{"text":"话题根消息"}' },
    }),
    resource: async () => {
      throw new Error("no resource");
    },
  }));
  const h = await commandQualityFixture({ history, client: { onStartTurn: turns } });
  try {
    await h.create("");
    await h.service.handleIncomingEvent(h.botId, {
      ...h.incoming(),
      threadId: "thread",
      rootMessageId: "root",
    });
    const execution = h.service.commandTasks.store.listExecutions()[0]!;
    assert.equal(execution.status, "completed", execution.error ?? "");
    assert.equal(turns.mock.callCount(), 1);
    const context = h.service.getCurrentLarkInvocationContext(h.created[0]!)!;
    const prompt = JSON.stringify(turns.mock.calls[0]!.arguments[0]);
    assert.ok(prompt.includes("机器人完整历史".repeat(100)));
    assert.ok(prompt.includes("话题根消息"));
    assert.ok(prompt.includes(`--invocation ${context.invocationId}`));
    assert.ok(prompt.includes("<lark_command_current_target>"));
    assert.equal(context.historyBotId, h.botId);
    assert.equal(history.mock.callCount(), 1);
    assert.equal(list.mock.calls[0]!.arguments[0].threadId, "thread");
  } finally {
    await h.close();
  }
});

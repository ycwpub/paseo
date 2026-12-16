import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { LarkUserStore } from "./user-session/store.js";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkInvocationContextStore } from "./lark-invocation-context.js";
import { issueAgentLocalIdentityCredential } from "../../agent/agent-local-identity.js";
import { runLocalLarkHistory } from "./lark-history-command.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import { prepareLarkCommandHistory } from "./lark-command-history.js";
import { LarkCommandIdentityTransport } from "./lark-command-identity-transport.js";
import { PromptAdmission } from "../../agent/prompt-admission.js";
import pino from "pino";

async function fixture(
  scope: { rootId: string | null; threadId: string | null } = { rootId: null, threadId: null },
) {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-history-"));
  const users = new LarkUserStore(home);
  const account = await users.connect({
    account: { userId: "123", name: "Self" },
    credentials: {
      userId: "123",
      region: "feishu",
      cookies: {},
      savedAt: Date.now(),
      deviceId: "device",
      appKey: "app",
      csrfToken: "csrf",
      webAppId: "web",
    },
  });
  const commands = await LarkCommandStore.open(home);
  const config = await commands.create(
    {
      identity: { type: "user", accountId: account.id },
      command: "ai",
      name: "AI",
      description: "",
      enabled: true,
      prompt: "",
      target: { kind: "workspace", cwd: home, projectId: "project", workspaceId: null },
    },
    new Date().toISOString(),
  );
  const now = Date.now();
  const source: LarkIncomingMessage = {
    messageId: "100",
    chatId: "200",
    fromId: "123",
    type: 2,
    chatType: 1,
    content: "/ai question",
    rootId: "",
    parentId: "",
    threadId: "100",
    position: 2,
    cid: "",
    atUserIds: [],
    atMe: false,
    createTime: now,
    raw: { fromType: 1 },
  };
  const identity = {
    read: config.identity!,
    reply: config.identity!,
    configUpdatedAt: "hash",
    readAccountVersion: account.version,
    replyAccountVersion: account.version,
    readUserId: "123",
    replyUserId: "123",
    readRegion: "feishu" as const,
    replyRegion: "feishu" as const,
  };
  const execution = (await commands.admitExecution(
    {
      configId: config.id,
      messageId: "100",
      request: "question",
      attachments: [],
      chatId: "200",
      chatName: null,
      ...scope,
      senderOpenId: "123",
      senderName: "Self",
      identity,
    },
    new Date().toISOString(),
    config,
  ))!;
  await commands.updateExecution(
    execution.id,
    { agentId: "agent", status: "running" },
    new Date().toISOString(),
  );
  const contexts = await LarkInvocationContextStore.open(home);
  const context = await contexts.bind(
    await contexts.create({
      personalCommandExecutionId: execution.id,
      receivingBotId: "",
      receivingAppId: "",
      historyBotId: "",
      historyAppId: "",
      userId: "123",
      chatId: "200",
      threadId: scope.threadId,
      rootMessageId: scope.rootId,
      parentMessageId: null,
      messageId: "100",
      quotedMessageId: null,
      beforeTime: now,
    }),
    "agent",
    home,
  );
  const client: LarkProtocolClientLike = {
    start: vi.fn(),
    stop: vi.fn(),
    reconnect: vi.fn(),
    sendText: vi.fn(),
    threadHistory: vi.fn(async () => []),
    messagesByIds: vi.fn(async () => [source]),
    history: vi.fn(async () => [
      {
        ...source,
        messageId: "90",
        threadId: "",
        position: 1,
        content: "完整历史".repeat(200),
        createTime: now - 1000,
      },
    ]),
  };
  const botFactory = vi.fn();
  client.groupHistoryPage = vi.fn(async () => ({
    messages: await client.history!(source.chatId, 0, 30),
    nextToken: null,
  }));
  const factory = vi.fn(() => client);
  const query = {
    paseoHome: home,
    invocationId: context.invocationId,
    agentId: "agent",
    agentIdentityCredential: await issueAgentLocalIdentityCredential(home, "agent"),
    operation: "index" as const,
  };
  return {
    home,
    users,
    account,
    commands,
    config,
    execution,
    contexts,
    context,
    source,
    client,
    factory,
    botFactory,
    query,
  };
}

test("personal CLI reads the bound account without starting subscriptions or rewriting state", async () => {
  const h = await fixture();
  try {
    const before = await readFile(h.users.filePath, "utf8");
    const result = await runLocalLarkHistory(h.query, h.botFactory, h.factory);
    expect(result.index?.messages.map((message) => message.messageId)).toEqual(["90"]);
    expect(h.client.start).not.toHaveBeenCalled();
    expect(h.client.stop).toHaveBeenCalledOnce();
    expect(h.botFactory).not.toHaveBeenCalled();
    expect(await readFile(h.users.filePath, "utf8")).toBe(before);
    expect(JSON.stringify(result)).not.toContain("csrf");
    const full = await runLocalLarkHistory(
      { ...h.query, operation: "message", messageId: "100" },
      h.botFactory,
      h.factory,
    );
    expect(JSON.stringify(full.message)).toContain("/ai question");
  } finally {
    await rm(h.home, { recursive: true, force: true });
  }
});

test.each(["agent", "paused", "deleted", "configuration", "account", "source", "scope"])(
  "personal CLI refuses changed %s authority",
  async (change) => {
    const h = await fixture();
    try {
      if (change === "agent")
        await h.commands.updateExecution(
          h.execution.id,
          { agentId: "other" },
          new Date().toISOString(),
        );
      if (change === "paused")
        await h.commands.updateExecution(
          h.execution.id,
          { status: "paused" },
          new Date().toISOString(),
        );
      if (change === "deleted") await h.commands.delete(h.config.id);
      if (change === "configuration")
        await h.commands.update(
          h.config.id,
          { enabled: false },
          new Date(Date.now() + 1000).toISOString(),
        );
      if (change === "account") await h.users.disconnect(h.account.id);
      if (change === "source") h.client.messagesByIds = vi.fn(async () => []);
      if (change === "scope")
        h.client.messagesByIds = vi.fn(async () => [
          { messageId: "100", chatId: "foreign" } as LarkIncomingMessage,
        ]);
      await expect(runLocalLarkHistory(h.query, h.botFactory, h.factory)).rejects.toThrow();
      expect(h.client.history).not.toHaveBeenCalled();
      expect(h.botFactory).not.toHaveBeenCalled();
    } finally {
      await rm(h.home, { recursive: true, force: true });
    }
  },
);

test.each([
  [false, false],
  [false, true],
  [true, false],
])("prompt controls current=%s invocation=%s preserve authority", async (current, invocation) => {
  const h = await fixture();
  const admission = new PromptAdmission(10_000);
  try {
    h.execution.configurationSnapshot.includeCurrentMessage = current;
    h.execution.configurationSnapshot.includeInvocationContext = invocation;
    const verify = vi.fn(async () => {});
    const identities = new LarkCommandIdentityTransport({
      store: h.commands,
      users: h.users,
      personal: {
        requireConnection: () => ({ account: h.users.account(h.account.id)!, client: h.client }),
      },
      paseoHome: h.home,
      logger: pino({ level: "silent" }),
      botConfig: () => null,
      botSend: async () => null,
    });
    const prompt = await prepareLarkCommandHistory({
      run: {
        execution: h.execution,
        event: { messageId: "100", chatId: "200" } as never,
        agentId: null,
        admission,
        onAgent: async () => {},
      },
      agentId: "agent",
      prompt: "custom",
      contexts: h.contexts,
      identities: { personalHistory: identities.personalHistory.bind(identities), verify },
      botHistory: h.botFactory,
    });
    expect(prompt).toContain("custom");
    expect(prompt.includes("<lark_command_history>")).toBe(current);
    expect(prompt.includes("<lark_invocation_context>")).toBe(invocation);
    expect(verify).toHaveBeenCalledOnce();
    expect(h.contexts.getCurrentLarkInvocationContext("agent")?.personalCommandExecutionId).toBe(
      h.execution.id,
    );
    if (!current) expect(h.client.groupHistoryPage).not.toHaveBeenCalled();
  } finally {
    admission.dispose();
    await rm(h.home, { recursive: true, force: true });
  }
});

test.each(["private", "group", "topic", "private-topic"])(
  "automatic %s prompt contains full history and a working invocation",
  async (kind) => {
    const topic = kind === "topic" || kind === "private-topic";
    const h = await fixture(topic ? { rootId: "10", threadId: "10" } : undefined);
    const admission = new PromptAdmission(10_000);
    try {
      if (kind === "group" || kind === "topic") {
        h.source.chatType = 2;
        h.source.threadId = "";
      }
      if (topic) {
        h.source.threadId = "10";
        h.source.rootId = "10";
        h.source.parentId = "10";
        h.client.messagesByIds = vi.fn(async (ids) =>
          ids.map((id) =>
            id === "100"
              ? h.source
              : {
                  ...h.source,
                  messageId: "10",
                  threadId: "",
                  rootId: "",
                  parentId: "",
                  content: "根消息正文",
                  createTime: h.source.createTime - 2000,
                },
          ),
        );
        h.client.threadHistory = vi.fn(async () => [
          {
            ...h.source,
            messageId: "90",
            position: 1,
            content: "卡片内容超过摘要".repeat(100),
            type: 14,
            createTime: h.source.createTime - 1000,
          },
        ]);
      }
      const identities = new LarkCommandIdentityTransport({
        store: h.commands,
        users: h.users,
        personal: {
          requireConnection: () => ({ account: h.users.account(h.account.id)!, client: h.client }),
        },
        paseoHome: h.home,
        logger: pino({ level: "silent" }),
        botConfig: () => null,
        botSend: async () => null,
      });
      const prompt = await prepareLarkCommandHistory({
        run: {
          execution: h.execution,
          event: { messageId: "100", chatId: "200" } as never,
          agentId: null,
          admission,
          onAgent: async () => {},
        },
        agentId: "agent",
        prompt: "问题",
        contexts: h.contexts,
        identities,
        botHistory: h.botFactory,
      });
      const current = h.contexts.getCurrentLarkInvocationContext("agent")!;
      expect(prompt).toContain(`--invocation ${current.invocationId}`);
      expect(prompt).toContain(current.personalCommandExecutionId);
      expect(prompt).toContain("<lark_command_current_target>\n");
      const target = JSON.parse(
        prompt
          .split("<lark_command_current_target>\n")[1]!
          .split("\n</lark_command_current_target>")[0]!,
      );
      expect(target).toMatchObject({
        request: "question",
        sourceMessageId: "100",
        rootMessageId: topic ? "10" : null,
      });
      expect(prompt).toContain("长期记忆仅作辅助参考");
      expect(prompt).toContain("无法唯一确定");
      expect(prompt).toContain(topic ? "卡片内容超过摘要".repeat(100) : "完整历史".repeat(200));
      expect(current.historyScope).toBe(topic ? "topic" : "chat");
      if (topic) {
        expect(prompt).toContain("根消息正文");
        expect(h.client.history).not.toHaveBeenCalled();
      }
      const result = await runLocalLarkHistory(
        { ...h.query, invocationId: current.invocationId },
        h.botFactory,
        h.factory,
      );
      expect(result.index?.messages.some((message) => message.messageId === "90")).toBe(true);
      expect(h.botFactory).not.toHaveBeenCalled();
    } finally {
      admission.dispose();
      await rm(h.home, { recursive: true, force: true });
    }
  },
);

test.each(["lost", "different", "appeared"])(
  "frozen personal scope rejects %s topic before chat reads in prompt and CLI",
  async (change) => {
    const frozen = change === "appeared" ? null : "10";
    const h = await fixture({ rootId: frozen, threadId: frozen });
    const admission = new PromptAdmission(10_000);
    try {
      if (change !== "lost")
        Object.assign(h.source, { rootId: "20", threadId: "20", parentId: "20" });
      const identities = new LarkCommandIdentityTransport({
        store: h.commands,
        users: h.users,
        personal: {
          requireConnection: () => ({ account: h.users.account(h.account.id)!, client: h.client }),
        },
        paseoHome: h.home,
        logger: pino({ level: "silent" }),
        botConfig: () => null,
        botSend: async () => null,
      });
      await expect(
        prepareLarkCommandHistory({
          run: {
            execution: h.execution,
            event: { messageId: "100", chatId: "200" } as never,
            agentId: null,
            admission,
            onAgent: async () => {},
          },
          agentId: "agent",
          prompt: "这个问题回答一下",
          contexts: h.contexts,
          identities,
          botHistory: h.botFactory,
        }),
      ).rejects.toThrow("指令历史读取失败");
      await expect(runLocalLarkHistory(h.query, h.botFactory, h.factory)).rejects.toThrow();
      expect(h.client.history).not.toHaveBeenCalled();
      expect(h.client.threadHistory).not.toHaveBeenCalled();
    } finally {
      admission.dispose();
      await rm(h.home, { recursive: true, force: true });
    }
  },
);

import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import pino from "pino";
import { expect, test, vi } from "vitest";
import { LarkCommandIdentityTransport } from "./lark-command-identity-transport.js";
import { LarkCommandRuntime, type LarkCommandRuntimeOptions } from "./lark-command-runtime.js";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkUserStore } from "./user-session/store.js";
import { LarkUserRuntime } from "./user-session/runtime.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import { handleLarkUserCommandIncoming } from "./lark-user-command-ingress.js";
import { LarkCommandRecoveredDelivery } from "./lark-command-recovered-delivery.js";
import { commandIdentityKey } from "./lark-command-config.js";

async function harness(options: Pick<LarkCommandRuntimeOptions, "resolveConfig"> = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-user-transport-"));
  const users = new LarkUserStore(home);
  await users.initialize();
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
  const source: LarkIncomingMessage = {
    messageId: "100",
    chatId: "200",
    fromId: "123",
    type: 2,
    chatType: 1,
    content: "/c1 request",
    rootId: "",
    parentId: "",
    threadId: "",
    position: 1,
    cid: "",
    atUserIds: [],
    atMe: false,
    createTime: Date.now(),
    raw: { fromType: 1 },
  };
  const client: LarkProtocolClientLike = {
    start: () => {},
    stop: () => {},
    reconnect: () => {},
    sendText: vi.fn(async () => ({ messageId: "300" })),
    messagesByIds: vi.fn(async (ids: string[]) => {
      const found = [source];
      for (const id of ids) {
        if (id !== source.messageId) found.push({ ...source, messageId: id });
      }
      return found;
    }),
    downloadResource: vi.fn(async () => Readable.from([Buffer.from("personal attachment")])),
  };
  const personal = new LarkUserRuntime({
    store: users,
    createClient: () => client,
    run: vi.fn(async () => ({ agentId: "substitute", text: "bad" })),
  });
  await personal.start();
  const commands = await LarkCommandStore.open(home);
  const botSend = vi.fn(async () => "bot-sent");
  const transport = new LarkCommandIdentityTransport({
    store: commands,
    users,
    personal,
    paseoHome: home,
    logger: pino({ level: "silent" }),
    botConfig: () => null,
    botSend,
  });
  const run = vi.fn(async () => ({ agentId: "agent", text: "answer" }));
  const runtime = new LarkCommandRuntime({
    ...options,
    store: commands,
    validate: async () => {},
    changed: () => {},
    captureIdentity: (config) => transport.capture(config),
    verifyIdentity: (execution) => transport.verify(execution),
    run,
    cancel: async () => {},
    reply: (execution, event, text, admission) =>
      transport.reply(execution, event, text, admission),
  });
  await runtime.initialize();
  const config = await runtime.create({
    identity: { type: "user", accountId: account.id },
    command: "c1",
    name: "Task",
    description: "",
    enabled: true,
    prompt: "",
    target: { kind: "workspace", cwd: home, workspaceId: null, projectId: "project" },
  });
  const observe = async (input: { message: LarkIncomingMessage }) =>
    transport.isEcho(account.id, input.message.messageId, input.message.cid) ||
    handleLarkUserCommandIncoming({
      accountId: account.id,
      userId: account.userId,
      message: input.message,
      configs: commands.list(),
      execute: (entry, event) => runtime.execute(entry, event),
      reply: (event, text) => transport.replyUsage(account.id, account.version, event, text),
    });
  personal.observeMessages(observe, () => false);
  return {
    home,
    users,
    account,
    source,
    client,
    personal,
    commands,
    transport,
    runtime,
    config,
    run,
    botSend,
    close: async () => {
      await runtime.stop();
      await personal.stop();
      await rm(home, { recursive: true, force: true });
    },
  };
}
test("same personal topic reuses its persisted Agent when default reply signature is added", async () => {
  let signature: string | undefined;
  const h = await harness({
    resolveConfig: async (config) =>
      signature === undefined ? config : { ...config, replySignature: signature },
  });
  try {
    h.source.chatType = 2;
    h.source.rootId = "topic-root";
    h.source.threadId = "topic-root";
    h.source.parentId = "topic-root";
    h.run.mockImplementation(async (input) => {
      const agentId = input.agentId ?? `topic-agent-${h.run.mock.calls.length}`;
      await input.onAgent(agentId);
      return { agentId, text: "answer" };
    });
    const execute = () =>
      handleLarkUserCommandIncoming({
        accountId: h.account.id,
        userId: h.account.userId,
        message: h.source,
        configs: h.commands.list(),
        execute: (config, event) => h.runtime.execute(config, event),
        reply: async () => null,
      });
    await execute();
    signature = "【机器人代答】";
    h.source.messageId = "101";
    await execute();
    const executions = h.commands
      .listExecutions()
      .sort((a, b) => a.messageId.localeCompare(b.messageId));
    expect(executions.map((entry) => entry.status)).toEqual(["completed", "completed"]);
    expect(executions[0]!.identity!.configUpdatedAt).not.toBe(
      executions[1]!.identity!.configUpdatedAt,
    );
    expect(executions.map((entry) => entry.configurationSnapshot.updatedAt)).toEqual([
      h.config.updatedAt,
      h.config.updatedAt,
    ]);
    expect(h.run.mock.calls.map(([input]) => input.agentId)).toEqual([null, "topic-agent-1"]);
    expect(
      (await LarkCommandStore.open(h.home)).listExecutions().map((entry) => entry.agentId),
    ).toEqual(["topic-agent-1", "topic-agent-1"]);
  } finally {
    await h.close();
  }
});
test.each([
  ["private", undefined, undefined],
  ["private", false, ""],
  ["group", true, "【值班助手】"],
  ["group", false, undefined],
  ["topic-group", undefined, ""],
  ["topic-group", false, "【值班助手】"],
] as const)(
  "personal %s sends a native mention %s and answer label %s",
  async (kind, enabled, replySignature) => {
    const h = await harness();
    try {
      await h.runtime.update(h.config.id, { replyMentionSender: enabled, replySignature });
      if (kind !== "private") h.source.chatType = 2;
      if (kind === "topic-group")
        h.client.lookup = vi.fn(async () => ({
          chats: new Map([["200", { id: "200", name: "Topic", type: 3, chatMode: 2 }]]),
          users: new Map(),
        })) as never;
      await h.personal.receive(h.account.id, h.account.version, h.source, "realtime");
      const payload = vi.mocked(h.client.sendText).mock.calls[0]?.[0];
      const label = replySignature ?? "【机器人代答】";
      const answer = label ? `${label}\n\nanswer` : "answer";
      expect(payload?.text).toBe(enabled === false ? answer : `@123 ${answer}`);
      expect(payload?.mentions).toEqual(
        enabled === false ? undefined : [{ userId: "123", content: "123", offset: 0 }],
      );
      expect(h.commands.listExecutions()[0]?.identityDelivery).toMatchObject({
        body: payload?.text,
        status: "sent",
        messageId: "300",
      });
      if (kind === "topic-group")
        expect(payload).toMatchObject({ rootId: "100", quote: false, threadChat: true });
      const reloaded = await LarkCommandStore.open(h.home);
      expect(reloaded.get(h.config.id)?.replyMentionSender).toBe(enabled);
      expect(reloaded.get(h.config.id)?.replySignature).toBe(replySignature);
    } finally {
      await h.close();
    }
  },
);
test.each([
  ["private", undefined],
  ["private", ""],
  ["private", "【值班助手】"],
  ["topic-group", undefined],
  ["topic-group", ""],
  ["topic-group", "【值班助手】"],
] as const)(
  "recovered %s answer keeps its label %s and durable receipt",
  async (kind, replySignature) => {
    const h = await harness();
    try {
      const config = await h.runtime.update(h.config.id, { replySignature });
      if (kind === "topic-group") {
        h.source.chatType = 2;
        h.client.lookup = vi.fn(async () => ({
          chats: new Map([["200", { id: "200", name: "Topic", type: 3, chatMode: 2 }]]),
          users: new Map(),
        })) as never;
      }
      const execution = (await h.commands.admitExecution(
        {
          configId: h.config.id,
          messageId: h.source.messageId,
          request: "1+1等于几",
          attachments: [],
          chatId: h.source.chatId,
          chatName: null,
          rootId: null,
          threadId: null,
          senderOpenId: h.source.fromId,
          senderName: "Self",
          identity: h.transport.capture(h.config),
        },
        new Date().toISOString(),
        config!,
      ))!;
      await h.commands.updateExecution(
        execution.id,
        { agentId: "recovered", status: "cancelled", error: "服务重启，执行已取消" },
        new Date().toISOString(),
      );
      const agent = {
        cwd: h.home,
        lastTurnOutcome: "completed",
        labels: {
          channel: "lark",
          "lark.commandConfigId": h.config.id,
          "lark.commandIdentity": commandIdentityKey(h.config),
          "lark.chatId": "200",
          "lark.commandRetention": JSON.stringify({ projectId: "project" }),
        },
      };
      const observer = new LarkCommandRecoveredDelivery({
        runtime: h.runtime,
        getStoredAgent: async () => agent as never,
        manager: {
          getAgent: () => null,
          getTimelinePrompts: async () => ({
            rows: [
              {
                turnId: "original",
                item: {
                  type: "user_message",
                  text: "1+1等于几",
                  clientMessageId: `lark-command-${execution.id}`,
                },
              },
              {
                turnId: "resumed",
                item: {
                  type: "user_message",
                  clientMessageId: "recovery-record",
                  text: "[恢复记录 record]\n[Paseo 系统断点续跑指令]\n任务 original 于 2026-12-14T08:02:39.897Z 中断。本次恢复 1/1，触发方式：自动。\n[原始请求]\n1+1等于几",
                },
              },
            ],
          }),
          getLastAssistantMessage: async (_agentId, turnId) =>
            turnId === "resumed" ? "1 + 1 = 2。" : "wrong turn",
        } as never,
      });
      await observer.start();
      await observer.start();
      expect(h.client.sendText).toHaveBeenCalledOnce();
      expect(h.client.sendText).toHaveBeenCalledWith(
        expect.objectContaining({
          chatId: "200",
          text: `@Self ${(replySignature ?? "【机器人代答】") ? `${replySignature ?? "【机器人代答】"}\n\n` : ""}1 + 1 = 2。`,
          mentions: [{ userId: "123", content: "Self", offset: 0 }],
          ...(kind === "topic-group" ? { rootId: "100", quote: false, threadChat: true } : {}),
        }),
      );
      expect(h.commands.getExecution(execution.id)).toMatchObject({
        status: "completed",
        replyMessageId: "300",
        result: "1 + 1 = 2。",
        identityDelivery: { status: "sent", messageId: "300", chatId: "200" },
      });
      expect(h.run).not.toHaveBeenCalled();
      expect(h.botSend).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  },
);
test("a gateway message id that is not readable afterwards is not recorded as sent", async () => {
  const h = await harness();
  try {
    const readMessages = vi.mocked(h.client.messagesByIds!);
    const readDefault = readMessages.getMockImplementation()!;
    // 源消息仍可读，只有发送后核对的目标消息查不到。
    readMessages.mockImplementation(async (ids) => (ids.includes("100") ? readDefault(ids) : []));
    await h.personal.receive(h.account.id, h.account.version, h.source, "realtime");
    const execution = h.commands.listExecutions()[0]!;
    expect(execution.status).toBe("failed");
    expect(execution.identityDelivery).toMatchObject({ status: "unknown" });
    expect(execution.identityDelivery?.messageId).toBeUndefined();
    expect(execution.identityDelivery?.error).toContain("发送后核对失败");
    expect(h.transport.isEcho(h.account.id, "300", "")).toBe(false);
  } finally {
    await h.close();
  }
});
test("personal realtime/backfill dedup, original send and durable echo do not use bot", async () => {
  const h = await harness();
  try {
    await h.personal.receive(h.account.id, h.account.version, h.source, "realtime");
    await h.personal.receive(h.account.id, h.account.version, h.source, "backfill");
    expect(h.run).toHaveBeenCalledOnce();
    expect(h.botSend).not.toHaveBeenCalled();
    const execution = h.commands.listExecutions()[0]!;
    expect(execution).toMatchObject({
      status: "completed",
      identity: { readAccountVersion: 1, readUserId: "123", replyUserId: "123" },
      identityDelivery: { status: "sent", messageId: "300" },
    });
    expect(h.client.sendText).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "200",
        text: "@123 【机器人代答】\n\nanswer",
        mentions: [{ userId: "123", content: "123", offset: 0 }],
        requestId: execution.identityDelivery!.requestId,
      }),
    );
    expect(h.transport.isEcho(h.account.id, "300", "")).toBe(true);
    const reloaded = await LarkCommandStore.open(h.home);
    const restored = new LarkCommandIdentityTransport({
      store: reloaded,
      users: h.users,
      personal: h.personal,
      paseoHome: h.home,
      logger: pino({ level: "silent" }),
      botConfig: () => null,
      botSend: h.botSend,
    });
    expect(restored.isEcho(h.account.id, "300", "")).toBe(true);
    expect(restored.isEcho(h.account.id, "other", execution.identityDelivery!.requestId)).toBe(
      true,
    );
  } finally {
    await h.close();
  }
});
test("timeout records unknown delivery before send and never automatically resends", async () => {
  const h = await harness();
  try {
    vi.mocked(h.client.sendText).mockImplementation(async () => {
      expect(h.commands.listExecutions()[0]?.identityDelivery?.status).toBe("sending");
      throw new Error("timeout");
    });
    await h.personal.receive(h.account.id, h.account.version, h.source, "realtime");
    expect(h.client.sendText).toHaveBeenCalledOnce();
    expect(h.commands.listExecutions()[0]).toMatchObject({
      status: "failed",
      identityDelivery: { status: "unknown" },
      result: "answer",
    });
  } finally {
    await h.close();
  }
});
test.each(["sender", "chat", "recall", "logout", "version"])(
  "source %s drift during model blocks all late sends",
  async (drift) => {
    const h = await harness();
    try {
      h.run.mockImplementation(async () => {
        if (drift === "sender") h.source.fromId = "456";
        if (drift === "chat") h.source.chatId = "999";
        if (drift === "recall") h.source.raw.status = 2;
        if (drift === "logout") await h.users.disconnect(h.account.id);
        if (drift === "version")
          await h.users.connect({
            account: { userId: "123", name: "Self" },
            credentials: h.users.credentials(h.account.id)!,
          });
        return { agentId: "agent", text: "answer" };
      });
      await h.personal.receive(h.account.id, h.account.version, h.source, "realtime");
      expect(h.client.sendText).not.toHaveBeenCalled();
      expect(h.botSend).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  },
);
test("handled other-person slash stops legacy substitute routing; manual scans bypass command observer", async () => {
  const h = await harness();
  try {
    await h.users.saveMode({
      identityType: "user",
      accountId: h.account.id,
      name: "Legacy",
      enabled: true,
      listenScope: "both",
      listenChats: [],
      triggerPrefix: "/",
      customPrompt: "",
      sendMode: "review",
      target: h.config.target,
      activeTimeRanges: [],
      autoArchiveAgent: false,
      autoDeleteAgent: false,
      contextMessages: 10,
      replyMode: "thread",
      replyInTopic: true,
      replySignature: "",
      taskListScope: "processed",
    });
    expect(
      await h.personal.receive(
        h.account.id,
        h.account.version,
        { ...h.source, fromId: "456" },
        "realtime",
      ),
    ).toBe(true);
    expect(h.users.tasks()).toEqual([]);
    expect(h.commands.listExecutions()).toEqual([]);
    await h.personal.receive(h.account.id, h.account.version, h.source, "backfill", "manual-mode");
    expect(h.commands.listExecutions()).toEqual([]);
  } finally {
    await h.close();
  }
});
test("personal attachment download uses personal protocol only", async () => {
  const h = await harness();
  try {
    await h.personal.receive(h.account.id, h.account.version, h.source, "realtime");
    const execution = h.commands.listExecutions()[0]!;
    const result = await h.transport.attachments(execution, {
      eventId: "100",
      messageId: "100",
      chatId: "200",
      openId: "123",
      displayName: "Self",
      topicName: "",
      unionId: null,
      text: "",
      rootMessageId: null,
      threadId: null,
      createTime: Date.now(),
      resources: [{ type: "file", key: "numeric-resource-123", name: "a.txt" }],
    });
    expect(result.statuses[0]?.status).toBe("downloaded");
    expect(h.client.downloadResource).toHaveBeenCalledWith(
      expect.objectContaining({ key: "numeric-resource-123", messageId: "100" }),
    );
    expect(h.botSend).not.toHaveBeenCalled();
  } finally {
    await h.close();
  }
});
test("queued account revisions cancel before model; recovery never resends unknown work", async () => {
  const h = await harness();
  try {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.run.mockImplementation(async () => {
      await gate;
      return { agentId: "agent", text: "answer" };
    });
    const first = h.personal.receive(h.account.id, h.account.version, h.source, "realtime");
    await vi.waitFor(() => expect(h.run).toHaveBeenCalledOnce());
    const secondSource = { ...h.source, messageId: "101" };
    vi.mocked(h.client.messagesByIds!).mockImplementation(async (ids) =>
      ids[0] === "101" ? [secondSource] : [h.source],
    );
    const second = h.personal.receive(h.account.id, h.account.version, secondSource, "backfill");
    await vi.waitFor(() => expect(h.commands.listExecutions()).toHaveLength(2));
    await h.users.disconnect(h.account.id);
    release();
    await Promise.all([first, second]);
    expect(h.run).toHaveBeenCalledOnce();
    expect(h.client.sendText).not.toHaveBeenCalled();
    expect(h.commands.listExecutions().every((execution) => execution.status === "cancelled")).toBe(
      true,
    );
  } finally {
    await h.close();
  }
});
test("initial connection uses a bounded cursor, deleted executions keep echoes, usage echoes reload", async () => {
  const connectedAt = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(connectedAt);
  const h = await harness();
  try {
    h.client.syncRecent = vi.fn<NonNullable<LarkProtocolClientLike["syncRecent"]>>(async () => 0);
    clock.mockReturnValue(connectedAt + 1000);
    await h.personal.sync(h.account.id);
    expect(vi.mocked(h.client.syncRecent!).mock.calls[0]![0]).toBe(connectedAt - 30_000);
    await h.personal.receive(
      h.account.id,
      h.account.version,
      { ...h.source, content: "/help" },
      "realtime",
    );
    expect(h.commands.listExecutions()).toEqual([]);
    const restored = new LarkUserStore(h.home);
    await restored.initialize();
    expect(restored.isEcho(h.account.id, "300", "")).toBe(true);
    await h.personal.receive(h.account.id, h.account.version, h.source, "realtime");
    const execution = h.commands.listExecutions()[0]!;
    await h.runtime.mutateExecutions("delete", { executionIds: [execution.id] });
    expect(h.transport.isEcho(h.account.id, "300", execution.identityDelivery!.requestId)).toBe(
      true,
    );
  } finally {
    clock.mockRestore();
    await h.close();
  }
});
test.each([6, 14])(
  "unavailable slash type %s is dropped before command and legacy routing",
  async (type) => {
    const h = await harness();
    try {
      expect(
        await h.personal.receive(
          h.account.id,
          h.account.version,
          {
            ...h.source,
            type,
            raw: { fromType: 1, ...(type === 14 ? { cardStreaming: true } : {}) },
          },
          "realtime",
        ),
      ).toBe(false);
      expect(h.run).not.toHaveBeenCalled();
      expect(h.client.sendText).not.toHaveBeenCalled();
      expect(h.users.tasks()).toEqual([]);
      expect(h.commands.listExecutions()).toEqual([]);
    } finally {
      await h.close();
    }
  },
);

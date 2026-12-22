import { expect, test } from "vitest";
import { LarkGroupMessageProcessorCreateInputSchema } from "@getpaseo/protocol/messages";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import { commandQualityFixture } from "./lark-command-quality-fixture.js";

async function observerFixture() {
  let receive: Parameters<LarkProtocolClientLike["start"]>[0]["onMessage"] = async () => {};
  const personalSends: Parameters<LarkProtocolClientLike["sendText"]>[0][] = [];
  const sources = new Map<string, LarkIncomingMessage>();
  const client: LarkProtocolClientLike = {
    start: (handlers) => {
      receive = handlers.onMessage;
    },
    stop: () => {},
    reconnect: () => {},
    sendText: async (input) => {
      personalSends.push(input);
      return { messageId: "personal-reply" };
    },
    lookup: async () => ({ chats: new Map(), chatters: new Map() }),
    history: async () => [],
    messagesByIds: async (ids) =>
      ids.flatMap((id) => {
        if (id === "personal-reply") return [{ messageId: id } as LarkIncomingMessage];
        const message = sources.get(id);
        return message ? [message] : [];
      }),
  };
  const h = await commandQualityFixture({ userClient: () => client });
  const account = await h.service.userIdentity.store.connect({
    account: { userId: "1", name: "Owner" },
    credentials: {
      userId: "1",
      region: "feishu",
      cookies: { session: "isolated" },
      savedAt: 1,
      deviceId: "d",
      appKey: "key",
      csrfToken: "csrf",
      webAppId: "1",
    },
  });
  await h.service.userIdentity.runtime.refresh();
  const processor = await h.service.createGroupMessageProcessor(
    LarkGroupMessageProcessorCreateInputSchema.parse({
      name: "Observer quality",
      botId: "",
      readIdentity: { type: "user", accountId: account.id },
      enabled: true,
      sendMode: "review",
      target: {
        kind: "workspace",
        cwd: h.home,
        workspaceId: null,
        provider: "claude",
        model: "sonnet",
        modeId: "default",
        thinkingOptionId: "high",
      },
      listenChats: ["10"],
      realtime: { enabled: true, delaySeconds: 0 },
      context: { previousMessageCount: 0, followingMessageCount: 0 },
      replyPrompt: "Answer",
    }),
  );
  const message: LarkIncomingMessage = {
    messageId: "100",
    chatId: "10",
    fromId: "2",
    type: 2,
    chatType: 2,
    content: "ordinary request",
    createTime: Date.now() + 1000,
    position: 1,
    cid: "",
    atUserIds: [],
    atMe: false,
    rootId: "",
    parentId: "",
    threadId: "",
    raw: { type: 2, fromType: 1 },
  };
  return {
    ...h,
    account,
    processor,
    personalSends,
    message,
    receive: (input: LarkIncomingMessage) => {
      sources.set(input.messageId, input);
      return receive(input);
    },
  };
}

test.each(["withdrawn", "unsupported"] as const)(
  "Q3 ordinary %s never enters an allowed shared group",
  async (kind) => {
    const h = await observerFixture();
    try {
      await h.receive({
        ...h.message,
        ...(kind === "unsupported" ? { type: 6 } : {}),
        raw: { ...h.message.raw, ...(kind === "withdrawn" ? { status: 2 } : { type: 6 }) },
      });
      expect(h.service.listGroupMessageProcessorTasks(h.processor.id)).toEqual([]);
      expect(h.service.userIdentity.store.tasks()).toEqual([]);
      expect(h.created).toEqual([]);
      expect(h.personalSends).toEqual([]);
      expect(h.sends).toEqual([]);
    } finally {
      await h.close();
    }
  },
);

test.each(["streaming", "message-echo", "cid-echo"] as const)(
  "Q3 compatibility ordinary %s has no task or agent",
  async (kind) => {
    const h = await observerFixture();
    try {
      await h.service.userIdentity.store.recordCommandEcho(
        h.account.id,
        "echo-request",
        "echo-message",
      );
      await h.receive({
        ...h.message,
        messageId: kind === "message-echo" ? "echo-message" : "101",
        cid: kind === "cid-echo" ? "echo-request" : "",
        raw: { ...h.message.raw, cardStreaming: kind === "streaming" },
      });
      expect(h.service.listGroupMessageProcessorTasks(h.processor.id)).toEqual([]);
      expect(h.service.userIdentity.store.tasks()).toEqual([]);
      expect(h.created).toEqual([]);
      expect(h.personalSends).toEqual([]);
      expect(h.sends).toEqual([]);
    } finally {
      await h.close();
    }
  },
);

test("Q3 compatibility valid ordinary message still runs the shared group agent", async () => {
  const h = await observerFixture();
  try {
    await h.receive(h.message);
    await expect
      .poll(() => h.service.listGroupMessageProcessorTasks(h.processor.id), { timeout: 15000 })
      .toEqual([
        expect.objectContaining({
          identityDelivery: expect.objectContaining({ status: "review" }),
        }),
      ]);
    expect(h.service.listGroupMessageProcessorTasks(h.processor.id)).toEqual([
      expect.objectContaining({
        messageId: "100",
        content: h.message.content,
        agentId: h.created[0],
        identityDelivery: expect.objectContaining({ status: "review" }),
      }),
    ]);
    expect(h.created).toHaveLength(1);
    expect(h.manager.getAgent(h.created[0]!)?.lifecycle).toBe("idle");
    expect(h.service.userIdentity.store.tasks()).toEqual([]);
    expect(h.personalSends).toEqual([]);
  } finally {
    await h.close();
  }
});

test.each(["self", "other", "unknown-self", "unknown-other"] as const)(
  "Q3 compatibility %s slash is command-exclusive",
  async (kind) => {
    const h = await observerFixture();
    try {
      await h.service.commandTasks.create({
        identity: { type: "user", accountId: h.account.id },
        command: "quality",
        name: "Quality",
        description: "",
        prompt: "Answer",
        enabled: true,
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
      await h.receive({
        ...h.message,
        fromId: kind.endsWith("self") ? "1" : "2",
        content: kind.startsWith("unknown")
          ? "/unknown question"
          : "/quality respond with exactly: command-answer",
      });
      expect(h.service.listGroupMessageProcessorTasks(h.processor.id)).toEqual([]);
      expect(h.service.userIdentity.store.tasks()).toEqual([]);
      if (kind === "self") {
        expect(h.created).toHaveLength(1);
        expect(h.service.commandTasks.store.listExecutions()).toEqual([
          expect.objectContaining({ status: "completed", result: "command-answer" }),
        ]);
        expect(h.personalSends).toEqual([
          expect.objectContaining({
            text: "@1 【机器人代答】\n\ncommand-answer",
            mentions: [{ userId: "1", content: "1", offset: 0 }],
          }),
        ]);
      } else {
        expect(h.created).toEqual([]);
        expect(h.service.commandTasks.store.listExecutions()).toEqual([]);
        expect(h.personalSends).toEqual([]);
      }
      expect(h.sends).toEqual([]);
    } finally {
      await h.close();
    }
  },
);

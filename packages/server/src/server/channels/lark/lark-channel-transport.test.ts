import { mkdtempSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentManager, ManagedAgent } from "../../agent/agent-manager.js";
import type { AgentPermissionRequest } from "../../agent/agent-sdk-types.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkInvocationContext } from "./lark-invocation-context.js";
import { LarkChannelTransport } from "./lark-channel-transport.js";
import type { LarkCardEventHandlers, LarkSendMessageInput } from "./lark-transport-types.js";
import { LarkApiError } from "./lark-api-request.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

async function harness(answers = false, sourceThread: string | null = "thread") {
  const home = mkdtempSync(path.join(tmpdir(), "lark-bridge-"));
  dirs.push(home);
  let current: LarkInvocationContext = Object.freeze({
    invocationId: "invocation",
    agentId: "agent",
    receivingBotId: "bot",
    receivingAppId: "app",
    historyBotId: "bot",
    historyAppId: "app",
    userId: "user",
    userOpenId: "ou-user",
    chatId: "chat",
    threadId: sourceThread,
    rootMessageId: "root",
    messageId: "source",
    quotedMessageId: null,
    beforeTime: null,
    expiresAt: Date.now() + 60_000,
  });
  const config = { appId: "app", appSecret: "secret", enabled: true } as StoredLarkChannelConfig;
  const adapter = {
    startEvents: vi.fn(),
    sendMessage: vi.fn(async (_config: StoredLarkChannelConfig, _input: LarkSendMessageInput) => ({
      messageId: "owned",
      threadId: "thread",
    })),
    createCard: vi.fn(async () => "card"),
    streamCardContent: vi.fn(async () => {}),
    finalizeCard: vi.fn(async () => {}),
    patchCard: vi.fn(async () => {}),
    deleteMessage: vi.fn(async (_config: StoredLarkChannelConfig, _messageId: string) => {}),
  };
  const manager = {
    subscribe: vi.fn(),
    getPendingPermissions: vi.fn((): AgentPermissionRequest[] => []),
    getAgent: vi.fn((): { activeForegroundTurnId: string | null } => ({
      activeForegroundTurnId: null,
    })),
    cancelAgentRun: vi.fn(async () => {}),
  };
  const onCancelled = vi.fn();
  const logger = pino({ level: "silent" });
  const bridge = await LarkChannelTransport.open({
    paseoHome: home,
    answersPath: answers ? path.join(home, "answers.json") : undefined,
    adapter: adapter as unknown as LarkChannelClientAdapter,
    agentManager: manager as unknown as AgentManager,
    logger,
    currentContext: () => current,
    config: () => config,
    authorizedOpenId: () => "ou-user",
    onCancelled,
  });
  const timeline = async (text: string, turnId = "turn") =>
    bridge.handleAgentEvent({
      type: "agent_stream",
      agentId: "agent",
      event: {
        type: "timeline",
        provider: "claude",
        turnId,
        item: { type: "assistant_message", text },
      },
    });
  return {
    home,
    bridge,
    adapter,
    manager,
    logger,
    onCancelled,
    config,
    context: () => current,
    setContext: (context: LarkInvocationContext) => {
      current = context;
    },
    replaceContext: () => {
      current = { ...current, invocationId: "new", messageId: "new-source" };
    },
    timeline,
  };
}

describe("Lark channel transport lifecycle", () => {
  it.each(["automatic", "review"])(
    "uses each task's buttons and freezes its policy (%s)",
    async (mode) => {
      const h = await harness(true);
      const botActions = [
        { id: "bot", type: "link" as const, label: "机器人文档", url: "https://example.com/bot" },
      ];
      h.config.answerCardActions = botActions;
      try {
        h.adapter.startEvents.mockResolvedValue({ close() {} });
        await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
        for (const [index, actions] of [
          null,
          [],
          [
            {
              id: "task",
              type: "link" as const,
              label: "任务文档",
              url: "https://example.com/task",
            },
          ],
        ].entries()) {
          const context = {
            ...h.context(),
            invocationId: `task-${index}`,
            messageId: `source-${index}`,
          };
          h.setContext(context);
          if (mode === "automatic") {
            await h.bridge.stage(context, "root", "sender")!.commit({ acceptSameTurn: false });
            await h.bridge.handleAgentEvent({
              type: "agent_stream",
              agentId: "agent",
              event: { type: "turn_started", provider: "claude", turnId: `turn-${index}` },
            });
            await h.bridge.complete(
              "agent",
              "回答",
              context.messageId,
              undefined,
              true,
              false,
              undefined,
              actions,
            );
          } else {
            await h.bridge.sendReviewedReply({
              invocation: context,
              turnId: `turn-${index}`,
              chatId: "chat",
              replyMessageId: "root",
              replyMode: "thread",
              text: "回答",
              answerEvaluationEnabled: true,
              answerCardActions: actions,
            });
          }
          const sent = h.adapter.sendMessage.mock.calls.at(-1)![1];
          expect(sent.msgType).toBe(index === 1 ? "text" : "interactive");
          if (index === 2) {
            expect(sent.content).toContain("任务文档");
            expect(sent.content).not.toContain("机器人文档");
          }
          const record = h.bridge.conversation.getAnswerEvaluation(
            `answer:agent:task-${index}:turn-${index}`,
          );
          expect(record?.policySnapshot.answerCardActions).toEqual(actions ?? botActions);
          expect(h.config.answerCardActions).toEqual(botActions);
          if (actions) actions.splice(0);
          const capturedActions = [
            botActions,
            [],
            [{ id: "task", type: "link", label: "任务文档", url: "https://example.com/task" }],
          ];
          expect(record?.policySnapshot.answerCardActions).toEqual(capturedActions[index]);
          await h.bridge.release("agent", context.messageId);
        }
      } finally {
        await h.bridge.close();
      }
    },
  );
  it("waits for final delivery during release and preserves a replacement binding", async () => {
    const h = await harness();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let finishSend!: () => void;
    const sending = new Promise<void>((resolve) => {
      finishSend = resolve;
    });
    h.adapter.sendMessage.mockImplementationOnce(async () => {
      markStarted();
      await sending;
      return { messageId: "old-answer", threadId: "thread" };
    });
    try {
      h.bridge.register(h.context(), "root", "sender");
      await h.timeline("回答");
      const first = h.bridge.complete("agent", "回答", "source");
      await started;
      const release = h.bridge.release("agent", "source");
      h.replaceContext();
      const replacement = h.bridge.stage(h.context(), "new-root", "sender")!;
      await replacement.commit({ acceptSameTurn: false });
      finishSend();
      expect(await first).toMatchObject({ messageId: "old-answer" });
      await release;
      expect(await h.bridge.complete("agent", "新回答", "new-source")).toMatchObject({
        messageId: "owned",
      });
      expect(h.adapter.sendMessage).toHaveBeenCalledTimes(2);
      expect(h.adapter.deleteMessage).not.toHaveBeenCalled();
    } finally {
      finishSend();
      await h.bridge.close();
    }
  });

  it("joins concurrent final deliveries before releasing the answer binding", async () => {
    const h = await harness(true);
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let finishSend!: () => void;
    const sending = new Promise<void>((resolve) => {
      finishSend = resolve;
    });
    h.adapter.sendMessage.mockImplementation(async () => {
      markStarted();
      await sending;
      return { messageId: "owned", threadId: "thread" };
    });
    try {
      h.adapter.startEvents.mockResolvedValue({ close() {} });
      await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
      h.bridge.register(h.context(), "root", "sender");
      await h.bridge.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_started", provider: "claude", turnId: "turn" },
      });
      const first = h.bridge.complete("agent", "回答", "source");
      await started;
      const duplicate = h.bridge.complete("agent", "回答", "source").then(async (receipt) => {
        await h.bridge.release("agent", "source");
        return receipt;
      });
      finishSend();
      const receipts = await Promise.all([first, duplicate]);
      expect(receipts).toEqual([
        { messageId: "owned", cardId: null, threadId: "thread" },
        { messageId: "owned", cardId: null, threadId: "thread" },
      ]);
      expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
      expect(h.adapter.deleteMessage).not.toHaveBeenCalled();
      expect(
        h.bridge.getAnswerEvaluation("answer:agent:invocation:turn")?.policySnapshot,
      ).toMatchObject({ larkEvaluationCard: { status: "sent", messageId: "owned" } });
    } finally {
      finishSend();
      await h.bridge.close();
    }
  });

  it("retries a definitively rejected card with the same UUID and reports the final receipt", async () => {
    const h = await harness(true);
    try {
      h.adapter.startEvents.mockResolvedValue({ close() {} });
      await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
      h.bridge.register(h.context(), "root", "sender");
      await h.bridge.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_started", provider: "claude", turnId: "turn" },
      });
      const observer = {
        started: vi.fn(async () => {}),
        sending: vi.fn(),
        received: vi.fn(async () => {}),
      };
      h.adapter.sendMessage.mockRejectedValueOnce(
        new LarkApiError("invalid card", { code: 230099, logId: null, retryAfterMs: null }),
      );
      expect(
        await h.bridge.complete("agent", "回答", "source", undefined, true, false, observer),
      ).toBeNull();
      expect(observer.received).not.toHaveBeenCalled();
      expect(
        h.bridge.conversation.getAnswerEvaluation("answer:agent:invocation:turn")?.policySnapshot
          .larkEvaluationCard,
      ).toMatchObject({ status: "failed" });
      expect(
        await h.bridge.complete("agent", "回答", "source", undefined, true, false, observer),
      ).toMatchObject({ messageId: "owned" });
      expect(h.adapter.sendMessage).toHaveBeenCalledTimes(2);
      expect(h.adapter.sendMessage.mock.calls[1]![1].uuid).toBe(
        h.adapter.sendMessage.mock.calls[0]![1].uuid,
      );
      expect(h.adapter.sendMessage.mock.calls[1]![1].content).toBe(
        h.adapter.sendMessage.mock.calls[0]![1].content,
      );
      expect(observer.received).toHaveBeenCalledExactlyOnceWith("owned");
      expect(await h.bridge.complete("agent", "回答", "source", undefined, true)).toMatchObject({
        messageId: "owned",
      });
      expect(h.adapter.sendMessage).toHaveBeenCalledTimes(2);
    } finally {
      await h.bridge.close();
    }
  });

  it("uses one answer card for reviewed delivery and rejects callbacks from the source chat", async () => {
    const h = await harness(true);
    try {
      let handlers!: LarkCardEventHandlers;
      h.adapter.startEvents.mockImplementation(async (...args: unknown[]) => {
        handlers = args[2] as LarkCardEventHandlers;
        return { close() {} };
      });
      await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
      const text = "【机器人代答】\n\n" + "审核后的完整回答".repeat(100);
      const result = await h.bridge.sendReviewedReply({
        invocation: h.context(),
        turnId: "turn",
        chatId: "relay",
        replyMessageId: "forwarded",
        replyMode: "thread",
        text,
        answerEvaluationEnabled: true,
      });
      expect(result?.messageId).toBe("owned");
      expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
      const input = h.adapter.sendMessage.mock.calls[0]![1];
      expect(input.msgType).toBe("interactive");
      expect(input.chatId).toBe("relay");
      expect(input.replyMessageId).toBe("forwarded");
      expect(JSON.parse(input.content).body.elements[0].content).toBe(text);
      const card = JSON.parse(input.content);
      const value = card.body.elements[2].columns[0].elements[0].behaviors[0].value;
      const callback = {
        appId: "app",
        chatId: "chat",
        userOpenId: "ou-user",
        messageId: "owned",
        value,
        formValue: {},
      };
      expect((await handlers.onCardAction(callback)).toast.type).toBe("error");
      const rated = await handlers.onCardAction({ ...callback, chatId: "relay" });
      expect(rated.toast.type).toBe("success");
      expect(
        (rated.card!.data as { body: { elements: Array<{ content?: string }> } }).body.elements[0]
          ?.content,
      ).toBe(text);
    } finally {
      await h.bridge.close();
    }
  });

  it("recalls the combined answer and stops evaluation when the source is withdrawn", async () => {
    const h = await harness(true);
    try {
      h.adapter.startEvents.mockResolvedValue({ close() {} });
      await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
      h.bridge.register(h.context(), "root", "sender");
      await h.bridge.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_started", provider: "claude", turnId: "turn" },
      });
      expect(await h.bridge.complete("agent", "回答", "source", undefined, true)).toMatchObject({
        messageId: "owned",
      });
      await h.bridge.conversation.handleMessageDeleted("bot", h.config, {
        appId: "app",
        chatId: "chat",
        messageId: "source",
      });
      expect(h.adapter.deleteMessage).toHaveBeenCalledExactlyOnceWith(h.config, "owned");
      expect(await h.bridge.complete("agent", "回答", "source", undefined, true)).toBeNull();
      expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    } finally {
      await h.bridge.close();
    }
  });

  it("revokes an in-flight answer card when its invocation is cancelled", async () => {
    const h = await harness(true);
    try {
      h.adapter.startEvents.mockResolvedValue({ close() {} });
      await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
      h.bridge.register(h.context(), "root", "sender");
      await h.bridge.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_started", provider: "claude", turnId: "turn" },
      });
      let release!: (receipt: { messageId: string; threadId: string }) => void;
      h.adapter.sendMessage.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      const completing = h.bridge.complete("agent", "完整回答", "source", undefined, true, true);
      await vi.waitFor(() => expect(release).toBeTypeOf("function"));
      const discarding = h.bridge.discard("agent");
      release({ messageId: "late-answer", threadId: "thread" });
      expect(await completing).toBeNull();
      await discarding;
      expect(h.adapter.deleteMessage).toHaveBeenCalledExactlyOnceWith(h.config, "late-answer");
      expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    } finally {
      await h.bridge.close();
    }
  });

  it("does not synthesize automatic voice after an enabled answer card fails", async () => {
    const h = await harness(true);
    try {
      h.adapter.startEvents.mockResolvedValue({ close() {} });
      await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
      h.bridge.register(h.context(), "root", "sender");
      await h.bridge.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_started", provider: "claude", turnId: "turn" },
      });
      const voice = vi.spyOn(h.bridge.conversation, "publishVoiceSummary");
      h.adapter.sendMessage.mockRejectedValueOnce(
        new LarkApiError("invalid card", { code: 230099, logId: null, retryAfterMs: null }),
      );
      expect(await h.bridge.complete("agent", "回答", "source", undefined, true, true)).toBeNull();
      expect(voice).not.toHaveBeenCalled();
      expect(
        h.bridge.conversation.getAnswerEvaluation("answer:agent:invocation:turn")?.policySnapshot
          .larkEvaluationCard,
      ).toMatchObject({ status: "failed" });
    } finally {
      await h.bridge.close();
    }
  });

  it("revokes an answer card whose invocation expires while the send is pending", async () => {
    const h = await harness(true);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      h.adapter.startEvents.mockResolvedValue({ close() {} });
      await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
      h.bridge.register(h.context(), "root", "sender");
      await h.bridge.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_started", provider: "claude", turnId: "turn" },
      });
      let release!: (receipt: { messageId: string; threadId: string }) => void;
      h.adapter.sendMessage.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      const completing = h.bridge.complete("agent", "回答", "source", undefined, true);
      await vi.waitFor(() => expect(release).toBeTypeOf("function"));
      clock.mockReturnValue(h.context().expiresAt + 1);
      release({ messageId: "late-answer", threadId: "thread" });
      expect(await completing).toBeNull();
      expect(h.adapter.deleteMessage).toHaveBeenCalledExactlyOnceWith(h.config, "late-answer");
    } finally {
      clock.mockRestore();
      await h.bridge.close();
    }
  });

  it("sends the complete answer and evaluation in one card with the same receipt", async () => {
    const h = await harness(true);
    try {
      h.adapter.startEvents.mockResolvedValue({ close() {} });
      await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
      h.bridge.register(h.context(), "root", "sender");
      await h.bridge.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_started", provider: "claude", turnId: "turn" },
      });
      await h.timeline("draft");
      const text = '<at user_id="ou-user"></at> **结论**\n\n' + "完整回答😀".repeat(100);
      const receipt = await h.bridge.complete("agent", text, "source", undefined, true);
      expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
      const input = h.adapter.sendMessage.mock.calls[0]![1];
      expect(input.msgType).toBe("interactive");
      expect(JSON.parse(input.content).body.elements[0].content).toBe(
        text.replace('<at user_id="ou-user"></at>', '<at id="ou-user"></at>'),
      );
      expect(input.content).toContain("基本有帮助");
      const record = h.bridge.conversation.getAnswerEvaluation("answer:agent:invocation:turn");
      expect(record?.delivery.messageId).toBe(receipt?.messageId);
      expect(record?.policySnapshot.larkEvaluationCard).toMatchObject({
        messageId: receipt?.messageId,
        status: "sent",
      });
    } finally {
      await h.bridge.close();
    }
  });

  it.each([false, true])(
    "uses the sending bot's empty or link-only list (links=%s)",
    async (links) => {
      const h = await harness(true);
      h.config.answerCardActions = links
        ? [{ id: "docs", type: "link", label: "业务文档", url: "https://example.com/docs" }]
        : [];
      try {
        h.adapter.startEvents.mockResolvedValue({ close() {} });
        await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
        h.bridge.register(h.context(), "root", "sender");
        await h.bridge.handleAgentEvent({
          type: "agent_stream",
          agentId: "agent",
          event: { type: "turn_started", provider: "claude", turnId: "turn" },
        });
        const receipt = await h.bridge.complete("agent", "完整回答", "source", undefined, true);
        expect(receipt?.messageId).toBe("owned");
        const input = h.adapter.sendMessage.mock.calls[0]![1];
        expect(input.msgType).toBe(links ? "interactive" : "text");
        if (links) {
          expect(input.content).toContain("业务文档");
          expect(input.content).not.toContain("paseo_answer");
        }
        expect(
          h.bridge.conversation.getAnswerEvaluation("answer:agent:invocation:turn")?.policySnapshot
            .answerCardActions,
        ).toEqual(h.config.answerCardActions);
      } finally {
        await h.bridge.close();
      }
    },
  );

  it("does not report a rejected answer card as delivered", async () => {
    const h = await harness(true);
    try {
      h.adapter.startEvents.mockResolvedValue({ close() {} });
      await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
      h.bridge.register(h.context(), "root", "sender");
      await h.bridge.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_started", provider: "claude", turnId: "turn" },
      });
      await h.timeline("draft");
      h.adapter.sendMessage.mockRejectedValue(new Error("network response lost"));
      expect(await h.bridge.complete("agent", "完整回答", "source", undefined, true)).toBeNull();
      expect(await h.bridge.complete("agent", "完整回答", "source", undefined, true)).toBeNull();
      expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    } finally {
      await h.bridge.close();
    }
  });

  it("uses an ordinary answer after buffering drafts without creating a card", async () => {
    const h = await harness();
    try {
      h.bridge.register(h.context(), "root", "sender", (text) => text);
      await h.timeline("unfinished draft");
      expect(h.adapter.sendMessage).not.toHaveBeenCalled();
      expect(h.adapter.createCard).not.toHaveBeenCalled();
      await h.bridge.complete(
        "agent",
        '<at user_id="ou-user"></at> 1+1=2',
        "source",
        undefined,
        false,
      );
      expect(h.adapter.sendMessage).toHaveBeenCalledExactlyOnceWith(
        h.config,
        expect.objectContaining({
          msgType: "text",
          content: JSON.stringify({ text: '<at user_id="ou-user"></at> 1+1=2' }),
          replyMessageId: "root",
        }),
      );
      expect(h.adapter.patchCard).not.toHaveBeenCalled();
      expect(h.adapter.finalizeCard).not.toHaveBeenCalled();
    } finally {
      await h.bridge.close();
    }
  });

  it("uses an ordinary answer post for formatted content and preserves its mention", async () => {
    const h = await harness();
    try {
      h.bridge.register(h.context(), "root", "sender");
      await h.bridge.complete(
        "agent",
        '<at user_id="ou-user"></at> **结论**：[查看文档](https://example.com/docs)',
        "source",
        undefined,
        false,
      );
      const input = h.adapter.sendMessage.mock.calls[0]![1];
      expect(input.msgType).toBe("post");
      expect(JSON.parse(input.content).zh_cn.content.flat()).toEqual(
        expect.arrayContaining([
          { tag: "at", user_id: "ou-user" },
          { tag: "text", text: "结论", style: ["bold"] },
          { tag: "a", text: "查看文档", href: "https://example.com/docs" },
        ]),
      );
      expect(h.adapter.createCard).not.toHaveBeenCalled();
    } finally {
      await h.bridge.close();
    }
  });

  it("uses ordinary answer chunks that never split an emoji or a mention", async () => {
    const h = await harness();
    try {
      h.bridge.register(h.context(), "root", "sender");
      const text = "x".repeat(2999) + '😀<at user_id="ou-user"></at>' + "答".repeat(3500);
      await h.bridge.complete("agent", text, "source", undefined, false);
      const inputs = h.adapter.sendMessage.mock.calls.map(([, input]) => input);
      expect(inputs.every((input) => input.msgType === "text")).toBe(true);
      const chunks = inputs.map((input) => JSON.parse(input.content).text as string);
      expect(chunks.join("")).toBe(text);
      expect(chunks.every((chunk) => chunk.isWellFormed())).toBe(true);
      expect(chunks.filter((chunk) => chunk.includes('<at user_id="ou-user"></at>'))).toHaveLength(
        1,
      );
      expect(h.adapter.createCard).not.toHaveBeenCalled();
    } finally {
      await h.bridge.close();
    }
  });

  it.each([
    { preferred: undefined, sourceThread: null, expected: "root" },
    { preferred: "thread" as const, sourceThread: null, expected: "root" },
    { preferred: "quote" as const, sourceThread: null, expected: "root" },
    { preferred: "direct" as const, sourceThread: null, expected: undefined },
    { preferred: "direct" as const, sourceThread: "thread", expected: "root" },
  ])(
    "routes final replies with preference $preferred and source $sourceThread",
    async ({ preferred, sourceThread, expected }) => {
      const h = await harness(false, sourceThread);
      h.config.replyMode = preferred;
      h.bridge.register(h.context(), "root", "sender");
      await h.timeline("answer");
      const result = await h.bridge.complete("agent", "answer", "source", undefined, false);
      expect(result?.messageId).toBe("owned");
      expect(h.adapter.sendMessage.mock.calls[0]?.[1].replyMessageId).toBe(expected);
      if (preferred === "quote")
        expect(h.adapter.sendMessage.mock.calls[0]?.[1].replyInThread).toBe(false);
      await h.bridge.close();
    },
  );

  it("uses task preferences independently of the bot for every direct answer chunk", async () => {
    const h = await harness(false, null);
    h.config.replyMode = "thread";
    h.bridge.register(h.context(), "root", "oauth", undefined, false, "direct");
    await h.timeline("answer");
    await h.bridge.complete("agent", "长".repeat(35000), "source", undefined, false);
    expect(h.adapter.sendMessage.mock.calls.length).toBeGreaterThan(1);
    expect(
      h.adapter.sendMessage.mock.calls.every(([, input]) => input.replyMessageId === undefined),
    ).toBe(true);
    await h.bridge.close();
    const stream = await harness(false, null);
    stream.bridge.register(stream.context(), "root", "sender", (text) => text, false, "direct");
    await stream.timeline("draft");
    await stream.bridge.complete("agent", "final", "source", undefined, false);
    expect(stream.adapter.sendMessage.mock.calls[0]?.[1]).toMatchObject({
      msgType: "text",
      chatId: "chat",
    });
    expect(stream.adapter.sendMessage.mock.calls[0]?.[1].replyMessageId).toBeUndefined();
    await stream.bridge.close();
  });

  it.each(["", "root"])(
    "keeps ordinary answers, evaluation, voice and permissions for non-thread bot target %s",
    async (root) => {
      const h = await harness(true);
      try {
        h.adapter.startEvents.mockResolvedValue({ close: async () => {} });
        await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
        h.bridge.register(h.context(), root, "oauth", (text) => text, false, "thread", false);
        await h.bridge.handleAgentEvent({
          type: "agent_stream",
          agentId: "agent",
          event: { type: "turn_started", provider: "claude", turnId: "turn" },
        });
        await h.timeline("draft");
        h.manager.getPendingPermissions.mockReturnValue([
          { id: "permission", provider: "claude", kind: "tool", name: "Run command" },
        ]);
        await h.bridge.handleAgentEvent({
          type: "agent_stream",
          agentId: "agent",
          event: {
            type: "permission_requested",
            provider: "claude",
            request: { id: "permission", provider: "claude", kind: "tool", name: "Run command" },
          },
        });
        expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(h.adapter.sendMessage.mock.calls[0]![1])).toContain("Run command");
        h.manager.getPendingPermissions.mockReturnValue([]);
        const voice = vi
          .spyOn(h.bridge.conversation, "publishVoiceSummary")
          .mockResolvedValue(null);
        expect(
          await h.bridge.complete("agent", "answer", "source", undefined, true, true),
        ).toMatchObject({ messageId: "owned" });
        expect(h.adapter.finalizeCard).not.toHaveBeenCalled();
        expect(h.adapter.sendMessage.mock.calls[1]![1]).toMatchObject({
          replyMessageId: root,
          replyInThread: false,
        });
        expect(
          h.bridge.conversation.getAnswerEvaluation("answer:agent:invocation:turn")?.policySnapshot
            .larkEvaluationCard,
        ).toMatchObject({ status: "sent" });
        expect(voice).toHaveBeenCalledTimes(1);
      } finally {
        await h.bridge.close();
      }
    },
  );
  it.each(["turn", "source"] as const)(
    "awaits failed cancellation persistence and still cleans up %s",
    async (kind) => {
      const h = await harness();
      const warn = vi.spyOn(h.logger, "warn");
      const failure = vi.fn(async () => {
        await writeFile(h.home, "cannot replace a directory");
      });
      h.onCancelled.mockImplementation(failure);
      h.bridge.register(h.context(), "root", "sender", (text) => text);
      await h.timeline("partial");
      if (kind === "turn") {
        await h.bridge.handleAgentEvent({
          type: "agent_stream",
          agentId: "agent",
          event: { type: "turn_canceled", provider: "claude", turnId: "turn", reason: "user" },
        });
        expect(h.adapter.deleteMessage).not.toHaveBeenCalled();
      } else {
        await h.bridge.handleMessageDeleted("bot", {
          appId: "app",
          chatId: "chat",
          messageId: "source",
        });
        const sends = h.adapter.sendMessage.mock.calls.length;
        await h.timeline("must not send");
        expect(h.adapter.sendMessage).toHaveBeenCalledTimes(sends);
      }
      expect(failure).toHaveBeenCalledExactlyOnceWith("agent");
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ agentId: "agent" }),
        "Lark cancellation persistence failed",
      );
      await h.bridge.close();
    },
  );
  it("retains safe agent and API context when a permission delivery fails", async () => {
    const h = await harness();
    await h.bridge.stage(h.context(), "root", "oauth")!.commit({ acceptSameTurn: false });
    const warn = vi.spyOn(h.logger, "warn");
    h.adapter.sendMessage.mockRejectedValue({
      response: { data: { code: 99991679, msg: "SECRET", log_id: "log-card" } },
      config: { headers: { Authorization: "SECRET" } },
    });
    h.manager.getPendingPermissions.mockReturnValue([
      { id: "req", provider: "claude", kind: "tool", name: "Run" },
    ]);
    await h.bridge.handleAgentEvent({
      type: "agent_stream",
      agentId: "agent",
      event: {
        type: "permission_requested",
        provider: "claude",
        request: { id: "req", provider: "claude", kind: "tool", name: "Run" },
      },
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: "agent",
        eventType: "agent_stream",
        err: expect.objectContaining({ code: 99991679, logId: "log-card" }),
      }),
      "Lark permission card delivery failed",
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain("SECRET");
    await h.bridge.close();
  });

  it("holds drafts and permissions until a substitute answer is accepted for delivery", async () => {
    const h = await harness();
    h.bridge.register(h.context(), "root", "oauth", (text) => text, true);
    h.manager.getPendingPermissions.mockReturnValue([
      { id: "permission", provider: "claude", kind: "tool", name: "Run command" },
    ]);
    await h.bridge.handleAgentEvent({
      type: "agent_state",
      agent: { id: "agent", lifecycle: "running" } as ManagedAgent,
    });
    await h.timeline("candidate answer");
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
    expect(h.adapter.createCard).not.toHaveBeenCalled();
    expect(await h.bridge.complete("agent", "accepted answer", "source")).toMatchObject({
      messageId: "owned",
    });
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    await h.bridge.close();
  });

  it("discards a rejected substitute without delivering its draft or permissions", async () => {
    const h = await harness();
    h.bridge.register(h.context(), "root", "oauth", (text) => text, true);
    await h.timeline("partial answer");
    await h.bridge.discard("agent", false, "source");
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
    expect(h.adapter.deleteMessage).not.toHaveBeenCalled();
    await h.bridge.close();
  });

  it.each(["commit", "rollback"] as const)(
    "defers permission state until staged binding %s",
    async (outcome) => {
      const h = await harness();
      h.bridge.register(h.context(), "root", "sender");
      const previous = h.context();
      const candidate = {
        ...previous,
        invocationId: "candidate",
        chatId: "other-chat",
        messageId: "other-source",
      };
      const registration = h.bridge.stage(candidate, "other-root", "sender")!;
      h.manager.getPendingPermissions.mockReturnValue([
        { id: "permission", provider: "claude", kind: "tool", name: "Run command" },
      ]);
      await h.bridge.handleAgentEvent({
        type: "agent_state",
        agent: { id: "agent", lifecycle: "running" } as ManagedAgent,
      });
      expect(h.adapter.sendMessage).not.toHaveBeenCalled();
      if (outcome === "commit") await registration.commit({ acceptSameTurn: true });
      else await registration.rollback();
      expect(h.adapter.sendMessage).toHaveBeenCalledExactlyOnceWith(
        h.config,
        expect.objectContaining({
          chatId: outcome === "commit" ? "other-chat" : "chat",
          replyMessageId: outcome === "commit" ? "other-root" : "root",
          msgType: "interactive",
        }),
      );
      await h.bridge.close();
    },
  );
  it("does not discard a replacement answer for an older source", async () => {
    const h = await harness();
    h.bridge.register(h.context(), "root", "sender", (text) => text);
    const source = h.context().messageId;
    h.replaceContext();
    h.bridge.register(h.context(), "new-root", "sender", (text) => text);
    await h.timeline("replacement draft");
    const target = {
      botId: "bot",
      appId: "app",
      chatId: "chat",
      sourceChatId: "chat",
      sourceMessageId: "new-source",
      deliveryId: "agent:new:text:0",
    };
    const receipt = await h.bridge.conversation.getReceipt(target);
    expect(receipt).toBeNull();
    await h.bridge.discard("agent", false, source);
    expect(h.adapter.deleteMessage).not.toHaveBeenCalled();
    expect(await h.bridge.conversation.getReceipt(target)).toEqual(receipt);
    expect(await h.bridge.complete("agent", "replacement final", "new-source")).toMatchObject({
      messageId: "owned",
    });
    expect(h.adapter.finalizeCard).not.toHaveBeenCalled();
    expect(await h.bridge.conversation.getReceipt(target)).toMatchObject({
      status: "sent",
      messageId: "owned",
    });
    await h.bridge.close();
  });

  it("suppresses an in-flight answer and preserves a replacement registered during discard", async () => {
    const h = await harness();
    h.bridge.register(h.context(), "root", "sender", (text) => text);
    let finishSend!: (result: { messageId: string; threadId: string }) => void;
    h.adapter.sendMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSend = resolve;
        }),
    );
    await h.timeline("old draft");
    const completing = h.bridge.complete("agent", "old final", "source");
    await vi.waitFor(() => expect(finishSend).toBeTypeOf("function"));
    const discarding = h.bridge.discard("agent");
    h.replaceContext();
    h.bridge.register(h.context(), "new-root", "sender", (text) => text);
    await h.timeline("replacement draft", "new-turn");
    finishSend({ messageId: "old-card", threadId: "thread" });
    await discarding;
    expect(await completing).toBeNull();
    expect(h.adapter.finalizeCard).not.toHaveBeenCalled();
    expect(h.adapter.deleteMessage).toHaveBeenCalledExactlyOnceWith(h.config, "old-card");
    expect(await h.bridge.complete("agent", "replacement final", "new-source")).toMatchObject({
      messageId: "owned",
    });
    expect(h.adapter.finalizeCard).not.toHaveBeenCalled();
    await h.bridge.close();
  });

  it.each([false, true])(
    "ignores an old cancellation before the replacement turn starts (released: %s)",
    async (released) => {
      const h = await harness();
      h.bridge.register(h.context(), "root", "sender");
      await h.bridge.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_started", provider: "claude", turnId: "turn" },
      });
      h.manager.getAgent.mockReturnValue({ activeForegroundTurnId: "turn" });
      if (released) await h.bridge.release("agent", "source");
      h.replaceContext();
      h.bridge.register(h.context(), "new-root", "sender", (text) => text);
      await h.bridge.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_canceled", provider: "claude", turnId: "turn", reason: "user" },
      });
      expect(h.onCancelled).not.toHaveBeenCalled();
      await h.bridge.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_started", provider: "claude", turnId: "new-turn" },
      });
      await h.timeline("new draft", "new-turn");
      expect(await h.bridge.complete("agent", "new answer", "new-source")).toMatchObject({
        messageId: "owned",
      });
      expect(h.adapter.finalizeCard).not.toHaveBeenCalled();
      await h.bridge.close();
    },
  );

  it("retains a replacement binding when old source recall finishes cancellation late", async () => {
    const h = await harness();
    h.bridge.register(h.context(), "root", "sender");
    await h.bridge.handleAgentEvent({
      type: "agent_stream",
      agentId: "agent",
      event: { type: "turn_started", provider: "claude", turnId: "turn" },
    });
    h.manager.getAgent.mockReturnValue({ activeForegroundTurnId: "turn" });
    let finishCancel!: () => void;
    h.manager.cancelAgentRun.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishCancel = resolve;
        }),
    );
    const recalling = h.bridge.handleMessageDeleted("bot", {
      appId: "app",
      chatId: "chat",
      messageId: "source",
    });
    await vi.waitFor(() =>
      expect(h.manager.cancelAgentRun).toHaveBeenCalledExactlyOnceWith("agent", {
        expectedTurnId: "turn",
      }),
    );
    h.replaceContext();
    h.bridge.register(h.context(), "new-root", "sender", (text) => text);
    finishCancel();
    await recalling;
    await h.bridge.handleAgentEvent({
      type: "agent_stream",
      agentId: "agent",
      event: { type: "turn_started", provider: "claude", turnId: "new-turn" },
    });
    await h.timeline("new draft", "new-turn");
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
    expect(await h.bridge.complete("agent", "new answer", "new-source")).toMatchObject({
      messageId: "owned",
    });
    expect(h.adapter.sendMessage).toHaveBeenCalledExactlyOnceWith(
      h.config,
      expect.objectContaining({ replyMessageId: "new-root", msgType: "text" }),
    );
    await h.bridge.close();
  });

  it("never creates a draft card when releasing a disabled delivery", async () => {
    const h = await harness();
    h.bridge.register(h.context(), "root", "sender", (text) => text);
    await h.timeline("draft");
    h.config.enabled = false;
    expect(await h.bridge.complete("agent", "final")).toBeNull();
    await h.bridge.release("agent", "source");
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
    expect(h.adapter.createCard).not.toHaveBeenCalled();
    expect(
      (h.bridge.conversation as unknown as { streams: Map<string, unknown> }).streams.size,
    ).toBe(0);
    expect(h.adapter.finalizeCard).not.toHaveBeenCalled();
    await h.bridge.close();
  });

  it("does not release a newer invocation when an older completion finishes late", async () => {
    const h = await harness();
    h.bridge.register(h.context(), "root", "sender", (text) => text);
    h.replaceContext();
    h.bridge.register(h.context(), "new-root", "sender", (text) => text);
    expect(await h.bridge.complete("agent", "old", "source")).toBeNull();
    await h.bridge.release("agent", "source");
    await h.timeline("new");
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
    await h.bridge.complete("agent", "new final", "new-source", undefined, false);
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    await h.bridge.close();
  });

  it("sends an ordinary answer without depending on CardKit availability", async () => {
    const h = await harness();
    h.adapter.createCard.mockRejectedValue(new Error("scope"));
    h.bridge.register(h.context(), "root", "sender", (text) => text);
    await h.timeline("draft");
    expect(await h.bridge.complete("agent", "final")).toMatchObject({ messageId: "owned" });
    expect(h.adapter.createCard).not.toHaveBeenCalled();
    expect(h.adapter.patchCard).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage.mock.calls[0]![1].msgType).toBe("text");
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    await h.bridge.close();
  });

  it("withholds split internal markers and never publishes a policy skip answer", async () => {
    const h = await harness();
    h.bridge.register(h.context(), "root", "oauth", (text) => text);
    await h.timeline("<paseo-no-substitute-");
    await h.timeline("answer />");
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
    await h.bridge.discard("agent");
    await h.bridge.close();
  });

  it("keeps a long answer complete without creating or deleting a partial card", async () => {
    const h = await harness();
    h.bridge.register(h.context(), "root", "sender", (text) => text);
    await h.timeline("draft");
    const text = "a".repeat(40_000);
    await h.timeline(text);
    expect(await h.bridge.complete("agent", text)).toMatchObject({ messageId: "owned" });
    expect(h.adapter.deleteMessage).not.toHaveBeenCalled();
    expect(h.adapter.createCard).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage.mock.calls.length).toBeGreaterThan(2);
    await h.bridge.close();
  });

  it.each([false, true])(
    "controls evaluation card sending (%s) independently of ordinary answers and voice",
    async (enabled) => {
      for (const streamed of [false, true]) {
        const h = await harness(true);
        h.adapter.startEvents.mockResolvedValue({ close() {} });
        await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
        h.bridge.register(h.context(), "root", "sender", (text) => text);
        await h.bridge.handleAgentEvent({
          type: "agent_stream",
          agentId: "agent",
          event: { type: "turn_started", provider: "claude", turnId: "turn" },
        });
        if (streamed) await h.timeline("draft");
        const summarize = vi
          .spyOn(h.bridge.conversation, "publishVoiceSummary")
          .mockResolvedValue(null);
        const text = streamed ? "final answer" : "a".repeat(40_000);
        expect(
          await h.bridge.complete("agent", text, "source", undefined, enabled, true),
        ).toMatchObject({
          messageId: "owned",
        });
        const record = h.bridge.conversation.getAnswerEvaluation("answer:agent:invocation:turn");
        expect(record?.policySnapshot.larkVoiceExpiresAt).toEqual(expect.any(Number));
        if (enabled)
          expect(record?.policySnapshot.larkEvaluationCard).toMatchObject({ status: "sent" });
        else expect(record?.policySnapshot.larkEvaluationCard).toBeUndefined();
        expect(summarize).toHaveBeenCalledTimes(1);
        expect(
          h.adapter.sendMessage.mock.calls.filter(([, input]) =>
            input.content.includes("paseo_answer"),
          ),
        ).toHaveLength(enabled ? 1 : 0);
        expect(h.adapter.finalizeCard).not.toHaveBeenCalled();
        expect(h.adapter.createCard).not.toHaveBeenCalled();
        const ordinaryCount = streamed ? 1 : 14;
        expect(
          h.adapter.sendMessage.mock.calls.filter(([, input]) => input.msgType === "text").length,
        ).toBe(enabled ? 0 : ordinaryCount);
        await h.bridge.close();
      }
    },
  );

  it("publishes one evaluation carrier and one voice summary after the last split chunk of a long answer", async () => {
    const h = await harness(true);
    h.adapter.startEvents.mockResolvedValue({ close() {} });
    await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
    h.bridge.register(h.context(), "root", "sender", (text) => text);
    await h.bridge.handleAgentEvent({
      type: "agent_stream",
      agentId: "agent",
      event: { type: "turn_started", provider: "claude", turnId: "turn" },
    });
    let sends = 0;
    h.adapter.sendMessage.mockImplementation(async () => {
      sends += 1;
      return { messageId: `chunk-${sends}`, threadId: "thread" };
    });
    const evaluate = vi.spyOn(h.bridge.conversation, "publishAnswerEvaluation");
    const summarize = vi
      .spyOn(h.bridge.conversation, "publishVoiceSummary")
      .mockResolvedValue(null);
    const text = "a".repeat(40_000);
    const result = await h.bridge.complete("agent", text, undefined, undefined, true, true);
    expect(result?.messageId).toBe("chunk-1");
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(evaluate.mock.calls[0]?.[1]).toMatchObject({
      agentId: "agent",
      invocationId: "invocation",
      turnId: "turn",
    });
    const inputs = h.adapter.sendMessage.mock.calls.map(([, input]) => input);
    expect(inputs.every((input) => input.msgType === "interactive")).toBe(true);
    expect(inputs.map((input) => JSON.parse(input.content).body.elements[0].content).join("")).toBe(
      text,
    );
    expect(inputs.filter((input) => input.content.includes("paseo_answer"))).toHaveLength(1);
    expect(inputs.at(-1)?.content).toContain("paseo_answer");
    expect(
      h.bridge.conversation.getAnswerEvaluation("answer:agent:invocation:turn")?.delivery.messageId,
    ).toBe(`chunk-${sends}`);
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(summarize.mock.calls[0]?.[1]).toMatchObject({
      expiresAt: h.bridge.conversation.getAnswerEvaluation("answer:agent:invocation:turn")
        ?.policySnapshot.larkVoiceExpiresAt,
    });
    await h.bridge.close();
  });

  it("delivers a private answer in the relay chat while retaining its source recall ownership", async () => {
    const h = await harness();
    h.bridge.register(h.context(), "root", "oauth");
    await h.bridge.complete("agent", "answer", "source", {
      chatId: "relay",
      replyMessageId: "forwarded",
    });
    expect(h.adapter.sendMessage).toHaveBeenLastCalledWith(
      h.config,
      expect.objectContaining({ chatId: "relay", replyMessageId: "forwarded" }),
    );
    await h.bridge.conversation.handleMessageDeleted("bot", h.config, {
      appId: "app",
      chatId: "chat",
      messageId: "source",
    });
    expect(h.adapter.deleteMessage).toHaveBeenCalledExactlyOnceWith(h.config, "owned");
    await h.bridge.close();
  });

  it("binds evaluation callbacks to the actual relay chat and retains the original source chat", async () => {
    const h = await harness(true);
    h.adapter.startEvents.mockResolvedValue({ close() {} });
    await h.bridge.conversation.startBotEvents("bot", h.config, async () => {});
    const evaluate = vi.spyOn(h.bridge.conversation, "publishAnswerEvaluation");
    h.bridge.register(h.context(), "root", "oauth");
    await h.bridge.handleAgentEvent({
      type: "agent_stream",
      agentId: "agent",
      event: { type: "turn_started", provider: "claude", turnId: "turn" },
    });
    await h.bridge.complete("agent", "answer", "source", {
      chatId: "relay",
      replyMessageId: "forwarded",
    });
    expect(evaluate.mock.calls[0]?.[0]).toMatchObject({
      chatId: "relay",
      sourceChatId: "chat",
      sourceMessageId: "source",
    });
    expect(
      h.bridge.conversation.getAnswerEvaluation("answer:agent:invocation:turn")?.source.chatId,
    ).toBe("chat");
    await h.bridge.close();
  });

  it.each(["turn", "replacement"])(
    "recalling response chunk two stops multipart delivery with a %s turn guard",
    async (activeTurn) => {
      const h = await harness();
      h.bridge.register(h.context(), "root", "sender");
      await h.bridge.handleAgentEvent({
        type: "agent_stream",
        agentId: "agent",
        event: { type: "turn_started", provider: "claude", turnId: "turn" },
      });
      h.manager.getAgent.mockReturnValue({ activeForegroundTurnId: activeTurn });
      let release!: (value: { messageId: string; threadId: string }) => void;
      let sends = 0;
      h.adapter.sendMessage.mockImplementation(async () => {
        const index = ++sends;
        if (index === 3)
          return new Promise((resolve) => {
            release = resolve;
          });
        return { messageId: `chunk-${index}`, threadId: "thread" };
      });
      const completing = h.bridge.complete("agent", "x".repeat(40_000));
      await vi.waitFor(() => expect(release).toBeTypeOf("function"));
      const event = { appId: "app", chatId: "chat", messageId: "chunk-2" };
      const recalling = Promise.all([
        h.bridge.conversation.handleMessageDeleted("bot", h.config, event),
        h.bridge.handleMessageDeleted("bot", event),
      ]);
      await vi.waitFor(() => {
        if (activeTurn === "turn") expect(h.manager.cancelAgentRun).toHaveBeenCalledTimes(1);
        else expect(h.manager.cancelAgentRun).not.toHaveBeenCalled();
      });
      release({ messageId: "chunk-3", threadId: "thread" });
      await recalling;
      expect(await completing).toBeNull();
      expect(sends).toBe(3);
      if (activeTurn === "turn")
        expect(h.manager.cancelAgentRun).toHaveBeenCalledWith("agent", { expectedTurnId: "turn" });
      expect(h.adapter.deleteMessage.mock.calls.map((call) => call[1]).sort()).toEqual([
        "chunk-1",
        "chunk-3",
      ]);
      await h.bridge.close();
    },
  );

  it("retries an ambiguously sent ordinary answer with its original UUID and complete chunks", async () => {
    const h = await harness();
    const uuids: string[] = [];
    h.adapter.sendMessage.mockImplementation(async (_config, input) => {
      uuids.push(input.uuid);
      if (uuids.length === 1) throw new Error("unknown initial send");
      if (input.msgType === "interactive") return { messageId: "initial-card", threadId: "thread" };
      return { messageId: `chunk-${uuids.length}`, threadId: "thread" };
    });
    h.bridge.register(h.context(), "root", "sender", (text) => text);
    await h.timeline("partial");
    expect(await h.bridge.complete("agent", "x".repeat(40_000))).toBeNull();
    expect(await h.bridge.complete("agent", "x".repeat(40_000))).toMatchObject({
      messageId: "chunk-2",
    });
    expect(uuids[1]).toBe(uuids[0]);
    expect(h.adapter.createCard).not.toHaveBeenCalled();
    expect(h.adapter.deleteMessage).not.toHaveBeenCalled();
    const chunks = h.adapter.sendMessage.mock.calls
      .slice(1)
      .map((call) => JSON.parse(call[1].content).text);
    expect(chunks.join("")).toBe("x".repeat(40_000));
    await h.bridge.close();
  });

  it("revokes an ambiguously sent ordinary answer on cancellation using its original UUID", async () => {
    const h = await harness();
    const uuids: string[] = [];
    h.adapter.sendMessage.mockImplementation(async (_config, input) => {
      uuids.push(input.uuid);
      if (uuids.length === 1) throw new Error("unknown send");
      return { messageId: "owned", threadId: "thread" };
    });
    h.bridge.register(h.context(), "root", "sender", (text) => text);
    await h.timeline("partial");
    expect(await h.bridge.complete("agent", "partial")).toBeNull();
    await h.bridge.handleAgentEvent({
      type: "agent_stream",
      agentId: "agent",
      event: { type: "turn_canceled", provider: "claude", turnId: "turn", reason: "user" },
    });
    expect(uuids).toHaveLength(2);
    expect(uuids[1]).toBe(uuids[0]);
    expect(h.adapter.deleteMessage).toHaveBeenCalledExactlyOnceWith(h.config, "owned");
    expect(h.adapter.finalizeCard).not.toHaveBeenCalled();
    await h.bridge.close();
  });
});

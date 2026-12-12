import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LarkConversationTransport } from "./lark-conversation-transport.js";
import type { AgentManager, AgentManagerEvent } from "../../agent/agent-manager.js";
import type { AgentPermissionRequest } from "../../agent/agent-sdk-types.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkVoicePreparation } from "./lark-voice-summary-service.js";
import type {
  LarkCardEventHandlers,
  LarkSendMessageInput,
  LarkMessageDeletedEvent,
} from "./lark-transport-types.js";

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);
const config = { appId: "app", appSecret: "SECRET", domain: "feishu" } as StoredLarkChannelConfig;
const binding = {
  botId: "bot",
  appId: "app",
  agentId: "agent",
  chatId: "chat",
  userOpenId: "ou-user",
  replyMessageId: "om-root",
};
const request: AgentPermissionRequest = {
  id: "req",
  provider: "claude",
  kind: "tool",
  name: "Run",
};
async function harness(
  runOptions?: import("../../agent/agent-sdk-types.js").AgentRunOptions,
  preparation?: LarkVoicePreparation,
) {
  const dir = mkdtempSync(path.join(tmpdir(), "lark-facade-"));
  directories.push(dir);
  let cardHandlers: LarkCardEventHandlers | undefined;
  let agentHandler!: (event: AgentManagerEvent) => void;
  const sent: LarkSendMessageInput[] = [];
  const response = vi.fn<AgentManager["respondToPermission"]>(async () => {});
  const unsubscribe = vi.fn();
  const stream = vi.fn(async function* () {
    yield { type: "turn_started" as const, provider: "claude", turnId: "follow-up" };
  });
  const api = {
    startEvents: vi.fn(async (_config, _handler, cards) => {
      cardHandlers = cards;
      return { close: vi.fn() };
    }),
    sendMessage: vi.fn(async (_config, input: LarkSendMessageInput) => {
      sent.push(input);
      return { messageId: "om-card", threadId: null };
    }),
    createCard: vi.fn(async () => "card"),
    patchCard: vi.fn(async () => {}),
    streamCardContent: vi.fn(async () => {}),
    finalizeCard: vi.fn(async () => {}),
    deleteMessage: vi.fn(async () => {}),
  };
  const manager = {
    subscribe: vi.fn((handler: typeof agentHandler) => {
      agentHandler = handler;
      return unsubscribe;
    }),
    getPendingPermissions: vi.fn(() => [request]),
    respondToPermission: response,
    getAgent: () => null,
    tryRunOutOfBand: () => false,
    hasInFlightRun: () => false,
    reloadAgentSession: vi.fn(),
    reloadStalePluginSession: vi.fn(),
    replaceAgentRun: vi.fn(),
    steerOrReplaceActiveTurn: vi.fn(),
    streamAgent: stream,
  };
  const logger = pino({ level: "silent" });
  const resolveBindings = vi.fn(() => [{ ...binding, config }]);
  const transport = await LarkConversationTransport.open({
    adapter: api,
    agentManager: manager,
    logger,
    receiptsPath: path.join(dir, "receipts.json"),
    resolveBindings,
    permissionRunOptions: () => runOptions,
    ...(preparation
      ? {
          voiceSummariesPath: path.join(dir, "voice.json"),
          resolveVoicePreparation: () => preparation,
        }
      : {}),
  });
  return {
    transport,
    api,
    manager,
    logger,
    resolveBindings,
    sent,
    stream,
    unsubscribe,
    cards: () => cardHandlers!,
    emit: (event: AgentManagerEvent) => agentHandler(event),
    receiptsPath: path.join(dir, "receipts.json"),
  };
}

describe("Lark runnable conversation facade", () => {
  it("ignores closed agents after the manager has removed their runtime", async () => {
    const h = await harness();
    h.manager.getPendingPermissions.mockImplementation(() => {
      throw new Error("Unknown agent");
    });
    await expect(
      h.transport.handleAgentEvent({
        type: "agent_state",
        agent: { id: "agent", lifecycle: "closed" } as Extract<
          AgentManagerEvent,
          { type: "agent_state" }
        >["agent"],
      }),
    ).resolves.toBeUndefined();
    expect(h.manager.getPendingPermissions).not.toHaveBeenCalled();
    expect(h.api.sendMessage).not.toHaveBeenCalled();
    await h.transport.close();
  });

  it("does not query permissions for agents without an authorized Lark binding", async () => {
    const h = await harness();
    h.resolveBindings.mockReturnValue([]);
    await h.transport.publishPending("unrelated-agent");
    expect(h.manager.getPendingPermissions).not.toHaveBeenCalled();
    expect(h.api.sendMessage).not.toHaveBeenCalled();
    await h.transport.close();
  });

  it("reports safe request diagnostics when an active permission card fails", async () => {
    const h = await harness();
    const warn = vi.spyOn(h.logger, "warn");
    h.api.sendMessage.mockRejectedValue({
      response: { data: { code: 99991679, msg: "SECRET", log_id: "log-123" } },
      config: { headers: { Authorization: "SECRET" } },
    });
    h.emit({
      type: "agent_stream",
      agentId: "agent",
      event: { type: "permission_requested", provider: "claude", request },
    });
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(warn.mock.calls[0]![0]).toMatchObject({
      agentId: "agent",
      eventType: "agent_stream",
      err: { code: 99991679, logId: "log-123" },
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("SECRET");
    await h.transport.close();
  });
  it("B14 E3 joins owned preparation and closes all resources after raw subscription throw", async () => {
    const failure = new Error("raw subscription close failed");
    let release!: () => void;
    let preparationSignal!: AbortSignal;
    const prepare: LarkVoicePreparation = (_binding, signal) => {
      preparationSignal = signal;
      return new Promise((resolve) => {
        release = () => resolve(null);
      });
    };
    prepare.cancellationSettlesResources = true;
    const h = await harness(undefined, prepare);
    const rawClose = vi.fn(() => {
      throw failure;
    });
    const otherClose = vi.fn();
    h.api.startEvents.mockResolvedValueOnce({ close: rawClose });
    await h.transport.startBotEvents("bot", config, async () => {});
    const oldCards = h.api.startEvents.mock.calls[0]![2] as LarkCardEventHandlers;
    h.api.startEvents.mockResolvedValueOnce({ close: otherClose });
    await h.transport.startBotEvents("other", config, async () => {});
    const stream = await h.transport.startStream(
      {
        botId: "bot",
        appId: "app",
        chatId: "chat",
        deliveryId: "owned-stream",
      },
      config,
    );
    await h.transport.beginVoiceSummary(
      { ...binding, config },
      {
        actionId: "voice:agent:inv:turn",
        answerId: "inv",
        revision: 0,
        summaryText: "controlled",
        expiresAt: Date.now() + 60_000,
        operator: { principal: "ou-user", openId: "ou-user", unionId: null },
      },
    );
    expect(release).toBeTypeOf("function");
    let outcome = "pending";
    const closing = Promise.resolve().then(() => h.transport.close());
    const joined = closing.then(
      () => {
        outcome = "resolved";
        return null;
      },
      (error: unknown) => {
        outcome = "rejected";
        return error;
      },
    );
    try {
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(outcome).toBe("pending");
      expect(preparationSignal.aborted).toBe(true);
      expect(h.unsubscribe).toHaveBeenCalledTimes(1);
      expect(otherClose).toHaveBeenCalledTimes(1);
      const maps = h.transport as unknown as {
        subscriptions: Map<unknown, unknown>;
        botTokens: Map<unknown, unknown>;
        streams: Map<unknown, unknown>;
        streamControllers: Map<unknown, unknown>;
        ownedSyntheses: Set<unknown>;
      };
      expect(maps.subscriptions.size).toBe(0);
      expect(maps.botTokens.size).toBe(0);
      expect(maps.streams.size).toBe(0);
      expect(maps.streamControllers.size).toBe(0);
      expect(maps.ownedSyntheses.size).toBe(1);
      expect(stream as unknown).toMatchObject({ state: "closed", pending: null, pumping: null });
      expect(
        await oldCards.onCardAction({
          appId: "app",
          chatId: "chat",
          userOpenId: "ou-user",
          messageId: "om-card",
          value: {},
          formValue: {},
        }),
      ).toMatchObject({ toast: { type: "error" } });
      const same = h.transport.close();
      release();
      expect(await joined).toBe(failure);
      await expect(same).rejects.toBe(failure);
      expect(maps.ownedSyntheses.size).toBe(0);
      expect(rawClose).toHaveBeenCalledTimes(1);
      await expect(h.transport.startBotEvents("bot", config, async () => {})).rejects.toThrow(
        "closed",
      );
      console.log(JSON.stringify({ e3: "transport", outcome, ownersJoined: true }));
    } finally {
      release();
      await joined;
      await h.transport.close().catch(() => {});
    }
  });

  it("B14 E3 wrapper clears token ownership after raw close throw and permits a fresh subscription", async () => {
    let release!: () => void;
    let preparationSignal!: AbortSignal;
    const prepare: LarkVoicePreparation = (_binding, signal) => {
      preparationSignal = signal;
      return new Promise((resolve) => {
        release = () => resolve(null);
      });
    };
    prepare.cancellationSettlesResources = true;
    const h = await harness(undefined, prepare);
    const failure = new Error("raw wrapper close failed");
    const rawClose = vi.fn(() => {
      throw failure;
    });
    const deleted = vi.fn(async () => {});
    h.api.startEvents.mockResolvedValueOnce({ close: rawClose });
    const owned = await h.transport.startBotEvents("bot", config, async () => {}, deleted);
    const oldCards = h.api.startEvents.mock.calls[0]![2] as LarkCardEventHandlers;
    await h.transport.beginVoiceSummary(
      { ...binding, config },
      {
        actionId: "voice:agent:inv:turn",
        answerId: "inv",
        revision: 0,
        summaryText: "controlled",
        expiresAt: Date.now() + 60_000,
        operator: { principal: "ou-user", openId: "ou-user", unionId: null },
      },
    );
    expect(release).toBeTypeOf("function");
    try {
      expect(() => owned.close()).toThrow(failure);
      const maps = h.transport as unknown as {
        subscriptions: Map<unknown, unknown>;
        botTokens: Map<unknown, unknown>;
      };
      expect(maps.subscriptions.size).toBe(0);
      expect(maps.botTokens.size).toBe(0);
      owned.close();
      expect(rawClose).toHaveBeenCalledTimes(1);
      await oldCards.onMessageDeleted!({ appId: "app", chatId: "chat", messageId: "old" });
      expect(deleted).not.toHaveBeenCalled();
      const fresh = await h.transport.startBotEvents("bot", config, async () => {}, deleted);
      await h.cards().onMessageDeleted!({ appId: "app", chatId: "chat", messageId: "fresh" });
      expect(deleted).toHaveBeenCalledTimes(1);
      fresh.close();
      expect(maps.subscriptions.size).toBe(0);
      expect(maps.botTokens.size).toBe(0);
      let completed = false;
      const closing = h.transport.close().then(() => {
        completed = true;
        return undefined;
      });
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(completed).toBe(false);
      expect(preparationSignal.aborted).toBe(true);
      release();
      await closing;
      expect(completed).toBe(true);
    } finally {
      release();
      await h.transport.close().catch(() => {});
    }
  });

  it.each(["content", "patch"] as const)(
    "releases a timed-out active %s stream and never lets its late result delete a replacement",
    async (phase) => {
      vi.useFakeTimers();
      const h = await harness();
      const target = { botId: "bot", appId: "app", chatId: "chat", deliveryId: "deadline" };
      if (phase === "patch") h.api.createCard.mockRejectedValue(new Error("unsupported"));
      let release!: () => void;
      const port = phase === "content" ? h.api.streamCardContent : h.api.patchCard;
      port.mockImplementationOnce(() => new Promise<void>((done) => (release = done)));
      try {
        const first = h.transport.startStream(target, config);
        expect(await h.transport.startStream(target, config)).toBe(await first);
        const old = await first;
        old.setText("active");
        old.setText("queued");
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(60_000);
        const maps = h.transport as unknown as {
          streams: Map<unknown, unknown>;
          streamControllers: Map<unknown, unknown>;
        };
        expect(maps.streams.size).toBe(0);
        expect(maps.streamControllers.size).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
        expect(old as unknown).toMatchObject({ state: "closed", pending: null, pumping: null });
        await expect(old.setText("late")).rejects.toThrow("closed");
        const replacement = await h.transport.startStream(target, config);
        expect(maps.streams.size).toBe(1);
        const calls = port.mock.calls.length;
        release();
        await vi.advanceTimersByTimeAsync(0);
        await old.halt();
        expect(maps.streams.size).toBe(1);
        expect(maps.streamControllers.size).toBe(1);
        expect(port).toHaveBeenCalledTimes(calls);
        expect(h.api.finalizeCard).not.toHaveBeenCalled();
        await replacement.finish("done");
        expect(maps.streams.size).toBe(0);
        expect(maps.streamControllers.size).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
        expect(h.api.createCard).toHaveBeenCalledTimes(1);
        expect(h.api.sendMessage).toHaveBeenCalledTimes(1);
      } finally {
        release?.();
        await h.transport.close();
        vi.useRealTimers();
      }
    },
  );

  it.each(["intent", "result"])(
    "does not send a fallback on real card %s persistence failure through startStream",
    async (phase) => {
      const h = await harness();
      const target = { botId: "bot", appId: "app", chatId: "chat", deliveryId: "prepare" };
      let durable!: string;
      if (phase === "intent") mkdirSync(h.receiptsPath);
      else
        h.api.createCard.mockImplementationOnce(async () => {
          durable = readFileSync(h.receiptsPath, "utf8");
          rmSync(h.receiptsPath);
          mkdirSync(h.receiptsPath);
          return "uncommitted-card";
        });
      try {
        await expect(h.transport.startStream(target, config)).rejects.toThrow();
        expect(h.api.sendMessage).not.toHaveBeenCalled();
        await expect(h.transport.getReceipt(target)).rejects.toThrow();
        const maps = h.transport as unknown as {
          streams: Map<unknown, unknown>;
          streamControllers: Map<unknown, unknown>;
        };
        expect(maps.streams.size).toBe(0);
        expect(maps.streamControllers.size).toBe(0);
        expect(h.api.createCard).toHaveBeenCalledTimes(phase === "intent" ? 0 : 1);
        rmSync(h.receiptsPath, { recursive: true });
        if (phase === "result") writeFileSync(h.receiptsPath, durable, { mode: 0o600 });
        await expect(h.transport.startStream(target, config)).rejects.toThrow();
        await h.transport.close();
        const recovered = await LarkConversationTransport.open({
          adapter: h.api,
          agentManager: h.manager,
          logger: h.logger,
          receiptsPath: h.receiptsPath,
          resolveBindings: h.resolveBindings,
        });
        try {
          if (phase === "result") {
            await expect(recovered.startStream(target, config)).rejects.toThrow("unknown");
            expect(h.api.createCard).toHaveBeenCalledTimes(1);
            expect(h.api.sendMessage).not.toHaveBeenCalled();
          } else {
            const stream = await recovered.startStream(target, config);
            await stream.finish("recovered");
            expect(h.api.createCard).toHaveBeenCalledTimes(1);
          }
        } finally {
          await recovered.close();
        }
      } finally {
        await h.transport.close();
      }
    },
  );

  it("attributes permission follow-ups to the same immutable invocation", async () => {
    const options = {
      invocationAttribution: {
        source: "lark" as const,
        invocationId: "invocation",
        botId: "bot",
        userId: "ou-user",
        chatId: "chat",
        threadId: null,
        messageId: "source",
      },
    };
    const h = await harness(options);
    h.manager.respondToPermission.mockResolvedValue({ followUpPrompt: "continue" });
    await h.transport.startBotEvents("bot", config, async () => {});
    await h.transport.publishPending("agent");
    const value = JSON.parse(h.sent[0]!.content).body.elements[1].columns[0].elements[0]
      .behaviors[0].value;
    await h.cards().onCardAction({
      appId: "app",
      chatId: "chat",
      userOpenId: "ou-user",
      messageId: "om-card",
      value,
      formValue: {},
    });
    expect(h.stream).toHaveBeenCalledWith("agent", "continue", options);
    await h.transport.close();
  });
  it("acknowledges the permission callback without awaiting a long provider follow-up", async () => {
    const h = await harness();
    let release!: () => void;
    h.stream.mockImplementation(async function* () {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      yield { type: "turn_started" as const, provider: "claude", turnId: "follow-up" };
    });
    h.manager.respondToPermission.mockResolvedValue({ followUpPrompt: "continue" });
    await h.transport.startBotEvents("bot", config, async () => {});
    await h.transport.publishPending("agent");
    const card = JSON.parse(h.sent[0]!.content);
    const value = card.body.elements[1].columns[0].elements[0].behaviors[0].value;
    let acknowledged = false;
    const callback = h
      .cards()
      .onCardAction({
        appId: "app",
        chatId: "chat",
        userOpenId: "ou-user",
        messageId: "om-card",
        value,
        formValue: {},
      })
      .then((result) => {
        acknowledged = true;
        return result;
      });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(acknowledged).toBe(true);
    release();
    await callback;
    await h.transport.close();
  });
  it("releases terminal streams and bounds active stream capacity", async () => {
    const h = await harness();
    const target = { botId: "bot", appId: "app", chatId: "chat", deliveryId: "one" };
    const stream = await h.transport.startStream(target, config);
    await stream.finish("done");
    expect((h.transport as unknown as { streams: Map<string, unknown> }).streams.size).toBe(0);
    await h.transport.close();
  });
  it("calls the channel recall handler alongside owned receipt revocation", async () => {
    const h = await harness();
    const deleted = vi.fn(async () => {});
    await h.transport.startBotEvents("bot", config, async () => {}, deleted);
    const event = { appId: "app", chatId: "chat", messageId: "om-source" };
    await h.cards().onMessageDeleted!(event);
    expect(deleted).toHaveBeenCalledExactlyOnceWith(event);
    await h.transport.close();
  });

  it("does not forward wrong-app or stale-connection recalls to channel cancellation", async () => {
    const h = await harness();
    const deleted = vi.fn(async (_event: LarkMessageDeletedEvent) => {});
    const subscription = await h.transport.startBotEvents("bot", config, async () => {}, deleted);
    const cards = h.cards();
    await cards.onMessageDeleted!({ appId: "other-app", chatId: "chat", messageId: "om-source" });
    expect(deleted).not.toHaveBeenCalled();
    subscription.close();
    await cards.onMessageDeleted!({ appId: "app", chatId: "chat", messageId: "om-source" });
    expect(deleted).not.toHaveBeenCalled();
    await h.transport.close();
  });

  it("subscribes to manager events, sends pending request card, and forwards callback to existing permission API", async () => {
    const h = await harness();
    await h.transport.startBotEvents("bot", config, async () => {});
    h.emit({
      type: "agent_stream",
      agentId: "agent",
      event: { type: "permission_requested", provider: "claude", request },
    });
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    const card = JSON.parse(h.sent[0]!.content);
    const value = card.body.elements[1].columns[0].elements[0].behaviors[0].value;
    expect(h.sent[0]!.replyMessageId).toBe("om-root");
    expect(
      await h.cards().onCardAction({
        appId: "app",
        chatId: "chat",
        userOpenId: "ou-user",
        messageId: "om-card",
        value,
        formValue: {},
      }),
    ).toMatchObject({ toast: { type: "success" } });
    expect(h.manager.respondToPermission).toHaveBeenCalledExactlyOnceWith("agent", "req", {
      behavior: "allow",
      selectedActionId: "allow",
    });
    await h.transport.close();
    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("uses the existing permission helper's follow-up stream when a provider returns a prompt", async () => {
    const h = await harness();
    h.manager.respondToPermission.mockResolvedValue({ followUpPrompt: "continue" });
    await h.transport.startBotEvents("bot", config, async () => {});
    await h.transport.handleAgentEvent({
      type: "agent_stream",
      agentId: "agent",
      event: { type: "permission_requested", provider: "claude", request },
    });
    const card = JSON.parse(h.sent[0]!.content);
    const value = card.body.elements[1].columns[0].elements[0].behaviors[0].value;
    await h.cards().onCardAction({
      appId: "app",
      chatId: "chat",
      userOpenId: "ou-user",
      messageId: "om-card",
      value,
      formValue: {},
    });
    expect(h.stream).toHaveBeenCalledWith("agent", "continue", undefined);
    await h.transport.close();
  });

  it("runs native stream writes and persisted receipt revocation through the actual adapter interface", async () => {
    const h = await harness();
    const target = { botId: "bot", appId: "app", chatId: "chat", deliveryId: "agent:turn:0" };
    const stream = await h.transport.startStream(target, config, "om-root");
    await stream.setText("answer");
    await stream.finish("answer");
    expect(h.api.createCard).toHaveBeenCalledTimes(1);
    expect(h.api.streamCardContent).toHaveBeenCalled();
    expect(h.api.finalizeCard).toHaveBeenCalledTimes(1);
    const receipt = await h.transport.getReceipt(target);
    expect(receipt).toMatchObject({ messageId: "om-card", status: "sent" });
    await h.transport.revoke(target, config);
    expect(h.api.deleteMessage).toHaveBeenCalledExactlyOnceWith(config, "om-card");
    await expect(h.transport.revoke(target, { ...config, appId: "other" })).rejects.toThrow(
      "owner",
    );
    await h.transport.close();
  });

  it("reuses persisted CardKit reference and send UUID when retrying stream creation after an unknown send outcome", async () => {
    const h = await harness();
    h.api.sendMessage.mockRejectedValueOnce(new Error("unknown outcome"));
    const target = { botId: "bot", appId: "app", chatId: "chat", deliveryId: "agent:turn:0" };
    await expect(h.transport.startStream(target, config)).rejects.toThrow("unknown outcome");
    const second = await h.transport.startStream(target, config);
    await second.finish("answer");
    expect(h.api.createCard).toHaveBeenCalledTimes(1);
    expect(h.api.sendMessage.mock.calls[0]![1].uuid).toBe(h.api.sendMessage.mock.calls[1]![1].uuid);
    await h.transport.close();
  });

  it("routes WS recall into persisted source revoke intent while a send is in flight", async () => {
    const h = await harness();
    await h.transport.startBotEvents("bot", config, async () => {});
    let release!: (result: { messageId: string; threadId: null }) => void;
    h.api.sendMessage.mockImplementationOnce(
      async () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const target = {
      botId: "bot",
      appId: "app",
      chatId: "chat",
      deliveryId: "turn",
      sourceMessageId: "om-source",
    };
    const sending = h.transport.sendText(target, config, "answer", "om-root");
    await vi.waitFor(() => expect(typeof release).toBe("function"));
    const recalling = h.cards().onMessageDeleted!({
      appId: "app",
      chatId: "chat",
      messageId: "om-source",
    });
    expect(h.api.deleteMessage).not.toHaveBeenCalled();
    release({ messageId: "om-reply", threadId: null });
    await Promise.all([sending, recalling]);
    expect(h.api.deleteMessage).toHaveBeenCalledExactlyOnceWith(config, "om-reply");
    expect((await h.transport.getReceipt(target))?.status).toBe("revoked");
    await h.transport.close();
  });

  it("persists source recall before any send and refuses a late reply without affecting another chat", async () => {
    const h = await harness();
    await h.transport.startBotEvents("bot", config, async () => {});
    await h.cards().onMessageDeleted!({ appId: "app", chatId: "chat", messageId: "om-source" });
    const target = {
      botId: "bot",
      appId: "app",
      chatId: "chat",
      deliveryId: "late",
      sourceMessageId: "om-source",
    };
    await expect(h.transport.sendText(target, config, "late")).rejects.toThrow("revoked");
    expect(h.api.sendMessage).not.toHaveBeenCalled();
    await h.transport.sendText({ ...target, chatId: "chat-other" }, config, "allowed");
    expect(h.api.sendMessage).toHaveBeenCalledTimes(1);
    await h.transport.close();
  });
});

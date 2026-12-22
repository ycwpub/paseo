import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LarkSubstituteModeSchema, type LarkSubstituteTask } from "@getpaseo/protocol/messages";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import { LarkSubstitutePrivatePoller } from "./lark-substitute-private-poller.js";
import { LarkSubstitutePrivateRelayStore } from "./lark-substitute-private-relay-store.js";
import { LarkInvocationContextStore } from "./lark-invocation-context.js";
import { LarkChannelTransport } from "./lark-channel-transport.js";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";

interface DeliveryService {
  deliverIdentityTask(
    kind: "substitute",
    id: string,
    body: string,
    reviewed?: boolean,
  ): Promise<void>;
  registerIdentityBotTransport(
    task: LarkSubstituteTask,
    event: unknown,
    id: string,
    cwd: string,
  ): Promise<void>;
}

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function harness(
  options: {
    private?: boolean;
    review?: boolean;
    topic?: boolean;
    disclosure?: { enabled: boolean; prompt: string };
  } = {},
) {
  const home = await mkdtemp(path.join(tmpdir(), "paseo-personal-bot-delivery-"));
  homes.push(home);
  const now = "2026-12-13T10:00:00.000Z";
  const read = { type: "user" as const, accountId: "account" };
  const reply = { type: "bot" as const, botId: "bot" };
  const config = LarkSubstituteModeSchema.parse({
    id: "mode",
    name: "替身",
    enabled: true,
    botId: "bot",
    readIdentity: read,
    replyIdentity: reply,
    sendMode: options.review ? "review" : "auto",
    replyMode: "thread",
    disclosure: options.disclosure ?? { enabled: false, prompt: "【机器人代答】" },
    target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
    createdAt: now,
    updatedAt: now,
  });
  const tasks = await LarkSubstituteTaskStore.open(home);
  const task = await tasks.enqueue(
    {
      modeId: "mode",
      modeName: "替身",
      botId: "bot",
      source: options.private ? "private_scan" : "group_listener",
      chatId: "123",
      chatName: "结算群",
      messageId: "456",
      senderOpenId: "20",
      senderName: "同事",
      content: "问题",
      rawMessage: {
        chatType: options.private ? 1 : 2,
        ...(options.topic ? { threadId: "400", rootId: "400", parentId: "450" } : {}),
      },
      scheduledAt: null,
      configurationSnapshot: config,
      identity: {
        read,
        reply,
        readAccountVersion: 1,
        readUserId: "10",
        readRegion: "feishu",
        configUpdatedAt: now,
      },
    },
    now,
  );
  const account = {
    version: 1,
    userId: "10",
    name: "本人",
    email: "owner@example.com",
    region: "feishu",
  };
  const lookup = vi.fn().mockResolvedValue({
    chats: new Map([["123", { id: "123", openChatId: "oc_source", name: "结算群", type: 2 }]]),
    chatters: new Map([["20", { id: "20", name: "同事", email: "peer@example.com", type: 1 }]]),
  });
  const messagesByIds = vi
    .fn()
    .mockResolvedValue([
      { messageId: "400", chatId: "123", position: 299, createTime: 1797159032 },
    ]);
  const adapter = {
    testConnection: vi.fn().mockResolvedValue({ openId: "ou_bot", appId: "app" }),
    listChatBots: vi.fn().mockResolvedValue([{ openId: "ou_bot" }]),
    addBotToChat: vi.fn().mockResolvedValue(undefined),
    resolveUsersByEmails: vi
      .fn()
      .mockResolvedValue([{ openId: "ou_peer", email: "peer@example.com" }]),
    createSubstituteRelayChat: vi.fn().mockResolvedValue("oc_relay"),
    sendMessage: vi.fn().mockResolvedValue({ messageId: "om_answer" }),
    listChatMessages: vi.fn().mockResolvedValue([
      {
        message_id: "om_root",
        chat_id: "oc_source",
        message_position: "299",
        create_time: "1797159032399",
      },
    ]),
  };
  const bot = {
    id: "bot",
    config: { appId: "app", appSecret: "secret", domain: "feishu", enabled: true },
  };
  const oauth = { authorized: true, appId: "app", openId: "ou_owner", email: "owner@example.com" };
  const getToken = vi.fn().mockResolvedValue("token");
  const relays = await LarkSubstitutePrivateRelayStore.open(home);
  const poller = Object.assign(Object.create(LarkSubstitutePrivatePoller.prototype), {
    store: relays,
    options: { adapter },
    now: () => new Date(now),
  });
  const service = Object.assign(Object.create(LarkChannelService.prototype), {
    substituteTaskStore: tasks,
    substituteModeStore: { get: () => config },
    voiceStopped: false,
    logger: pino({ enabled: false }),
    store: { getBot: () => bot },
    adapter,
    userOAuthService: { getStatus: () => oauth, getValidUserAccessToken: getToken },
    userIdentity: {
      runtime: {
        requireConnection: (_id: string, version?: number) => {
          if (version !== 1) throw new Error("账号已退出");
          return { account, client: { lookup, messagesByIds } };
        },
      },
    },
    substitutePrivatePoller: poller,
  }) as DeliveryService;
  return {
    service,
    tasks,
    task,
    config,
    adapter,
    lookup,
    messagesByIds,
    oauth,
    account,
    getToken,
    relays,
    bot,
  };
}

describe("automatic personal-to-bot task delivery", () => {
  it.each([false, true])(
    "delivers through the real transport and persists the mapped topic (review=%s)",
    async (review) => {
      const h = await harness({
        topic: true,
        review,
        disclosure: { enabled: true, prompt: "【机器人代答】" },
      });
      await h.tasks.attachAgent(h.task.id, "agent", h.task.createdAt, h.task);
      const contexts = await LarkInvocationContextStore.open(h.config.target.cwd);
      const manager = {
        getAgent: () => ({ id: "agent", cwd: h.config.target.cwd, activeForegroundTurnId: null }),
        getPendingPermissions: () => [],
        subscribe: vi.fn(),
      } as unknown as AgentManager;
      const transport = await LarkChannelTransport.open({
        paseoHome: h.config.target.cwd,
        adapter: h.adapter as unknown as LarkChannelClientAdapter,
        agentManager: manager,
        logger: pino({ enabled: false }),
        currentContext: (id) => contexts.getCurrentLarkInvocationContext(id),
        config: () => h.bot.config as StoredLarkChannelConfig,
        authorizedOpenId: () => "ou_owner",
        onCancelled: () => {},
      });
      Object.assign(h.service, { agentManager: manager, invocationContexts: contexts, transport });
      try {
        await h.service.deliverIdentityTask("substitute", h.task.id, "【机器人代答】回答", review);
        expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
        expect(h.adapter.sendMessage.mock.calls[0]![1]).toMatchObject({
          chatId: "oc_source",
          replyMessageId: "om_root",
          replyInThread: true,
          content: JSON.stringify({ text: "【机器人代答】\n\n回答" }),
        });
        const reopened = await LarkInvocationContextStore.open(h.config.target.cwd);
        expect(reopened.getCurrentLarkInvocationContext("agent")).toMatchObject({
          chatId: "oc_source",
          rootMessageId: "om_root",
          threadId: null,
          historyScope: "topic",
          messageId: "456",
        });
        expect(h.tasks.get(h.task.id)?.identityDelivery?.status).toBe("sent");
      } finally {
        await transport.close();
      }
    },
  );

  it.each([false, true])(
    "replies inside the original topic with the configured disclosure (review=%s)",
    async (review) => {
      const h = await harness({
        topic: true,
        review,
        disclosure: { enabled: true, prompt: "【机器人代答】" },
      });
      await h.service.deliverIdentityTask("substitute", h.task.id, "回答", review);
      expect(h.messagesByIds).toHaveBeenCalledWith(["400"]);
      expect(h.adapter.sendMessage).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          chatId: "oc_source",
          replyMessageId: "om_root",
          replyInThread: true,
          content: JSON.stringify({ text: "【机器人代答】\n\n回答" }),
        }),
      );
    },
  );

  it("fails durably without sending if the original topic cannot be mapped", async () => {
    const h = await harness({ topic: true });
    h.adapter.listChatMessages.mockResolvedValueOnce([]);
    await expect(h.service.deliverIdentityTask("substitute", h.task.id, "回答")).rejects.toThrow(
      "原话题",
    );
    const reopened = await LarkSubstituteTaskStore.open(h.config.target.cwd);
    expect(reopened.get(h.task.id)).toMatchObject({ status: "failed", failureStage: "reply" });
    expect(reopened.get(h.task.id)?.identityDelivery).toBeUndefined();
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
  });

  it.each(["回答", "【自定义代答】回答"])(
    "applies a custom disclosure exactly once to %s",
    async (body) => {
      const h = await harness({ disclosure: { enabled: true, prompt: "【自定义代答】" } });
      await h.service.deliverIdentityTask("substitute", h.task.id, body);
      expect(h.adapter.sendMessage.mock.calls[0]![1].content).toBe(
        JSON.stringify({ text: "【自定义代答】\n\n回答" }),
      );
    },
  );

  it("removes the configured disclosure when disabled", async () => {
    const h = await harness({ disclosure: { enabled: false, prompt: "【机器人代答】" } });
    await h.service.deliverIdentityTask("substitute", h.task.id, "【机器人代答】回答");
    expect(h.adapter.sendMessage.mock.calls[0]![1].content).toBe(JSON.stringify({ text: "回答" }));
  });

  it("persists a reply preparation failure without claiming or sending an answer", async () => {
    const h = await harness();
    await h.tasks.markRunning(h.task.id, h.task.createdAt);
    h.lookup.mockResolvedValueOnce({ chats: new Map(), chatters: new Map() });
    await expect(h.service.deliverIdentityTask("substitute", h.task.id, "回答")).rejects.toThrow(
      "无法确认个人消息所属原群",
    );
    expect(h.tasks.get(h.task.id)).toMatchObject({
      status: "failed",
      failureStage: "reply",
      error: "无法确认个人消息所属原群",
    });
    const reopened = await LarkSubstituteTaskStore.open(h.config.target.cwd);
    expect(reopened.get(h.task.id)?.error).toBe("无法确认个人消息所属原群");
    expect(reopened.get(h.task.id)?.identityDelivery).toBeUndefined();
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
  });

  it("does not overwrite a paused task when destination lookup fails late", async () => {
    const h = await harness();
    h.lookup.mockImplementationOnce(async () => {
      await h.tasks.pause([h.task.id], h.task.createdAt);
      throw new Error("lookup failed");
    });
    await expect(h.service.deliverIdentityTask("substitute", h.task.id, "回答")).rejects.toThrow(
      "lookup failed",
    );
    expect(h.tasks.get(h.task.id)?.status).toBe("paused");
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
  });

  it("answers in the original group when the bot is already present", async () => {
    const h = await harness();
    await h.service.deliverIdentityTask("substitute", h.task.id, "回答");
    expect(h.tasks.get(h.task.id)?.identityDelivery).toMatchObject({
      chatId: "oc_source",
      status: "sent",
    });
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ chatId: "oc_source", content: JSON.stringify({ text: "回答" }) }),
    );
  });

  it("invites the bot to the original group before sending", async () => {
    const h = await harness();
    h.adapter.listChatBots.mockResolvedValueOnce([]);
    await h.service.deliverIdentityTask("substitute", h.task.id, "回答");
    expect(h.adapter.addBotToChat).toHaveBeenCalledWith(
      expect.anything(),
      "oc_source",
      "app",
      "token",
    );
    expect(h.adapter.addBotToChat.mock.invocationCallOrder[0]).toBeLessThan(
      h.adapter.sendMessage.mock.invocationCallOrder[0]!,
    );
  });

  it("creates a private relay, forwards the source and answers in its topic", async () => {
    const h = await harness({ private: true });
    h.adapter.sendMessage.mockResolvedValueOnce({ messageId: "om_source" });
    await h.service.deliverIdentityTask("substitute", h.task.id, "回答");
    expect(h.adapter.createSubstituteRelayChat).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ authorizedUserOpenId: "ou_owner", peerOpenId: "ou_peer" }),
      "token",
    );
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(2);
    expect(h.adapter.sendMessage.mock.calls[0]![1]).toMatchObject({
      chatId: "oc_relay",
      content: expect.stringContaining("问题"),
    });
    expect(h.adapter.sendMessage.mock.calls[1]![1]).toMatchObject({
      chatId: "oc_relay",
      replyMessageId: "om_source",
      replyInThread: true,
    });
    expect(h.tasks.get(h.task.id)?.identityDelivery).toMatchObject({
      chatId: "oc_relay",
      status: "sent",
    });
  });

  it.each([false, true])(
    "review leaves groups untouched until approval (private=%s)",
    async (privateChat) => {
      const h = await harness({ review: true, private: privateChat });
      await h.service.registerIdentityBotTransport(h.task, {}, "agent", "/tmp");
      await h.service.deliverIdentityTask("substitute", h.task.id, "草稿");
      expect(h.tasks.get(h.task.id)?.identityDelivery).toMatchObject({
        status: "review",
        body: "草稿",
      });
      expect(h.getToken).not.toHaveBeenCalled();
      expect(h.lookup).not.toHaveBeenCalled();
      expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
      expect(h.adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
      expect(h.adapter.sendMessage).not.toHaveBeenCalled();
      await h.service.deliverIdentityTask("substitute", h.task.id, "审核后的回答", true);
      expect(h.tasks.get(h.task.id)?.identityDelivery).toMatchObject({
        status: "sent",
        chatId: privateChat ? "oc_relay" : "oc_source",
        body: "审核后的回答",
      });
    },
  );

  it("does not invite, create or send for an unrelated OAuth owner", async () => {
    const h = await harness({ private: true });
    h.oauth.email = "other@example.com";
    await expect(h.service.deliverIdentityTask("substitute", h.task.id, "回答")).rejects.toThrow(
      "同一用户",
    );
    expect(h.adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
  });

  it("stops when the configuration is disabled during destination lookup", async () => {
    const h = await harness();
    h.lookup.mockImplementationOnce(async () => {
      h.config.enabled = false;
      return { chats: new Map(), chatters: new Map() };
    });
    await expect(h.service.deliverIdentityTask("substitute", h.task.id, "回答")).rejects.toThrow(
      "已停用",
    );
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
  });

  it("claims one answer when two completions race", async () => {
    const h = await harness();
    await Promise.all([
      h.service.deliverIdentityTask("substitute", h.task.id, "回答"),
      h.service.deliverIdentityTask("substitute", h.task.id, "回答"),
    ]);
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("claims one answer in the original topic when two completions race", async () => {
    const h = await harness({
      topic: true,
      disclosure: { enabled: true, prompt: "【机器人代答】" },
    });
    await Promise.all([
      h.service.deliverIdentityTask("substitute", h.task.id, "回答"),
      h.service.deliverIdentityTask("substitute", h.task.id, "回答"),
    ]);
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.adapter.sendMessage.mock.calls[0]![1]).toMatchObject({
      replyMessageId: "om_root",
      replyInThread: true,
    });
  });

  it.each([false, true])(
    "registers the native bot transport only at final delivery (private=%s)",
    async (privateChat) => {
      const h = await harness({ private: privateChat });
      await h.tasks.attachAgent(h.task.id, "agent", h.task.createdAt, h.task);
      let context: { receivingBotId?: string } | null = null;
      const create = vi.fn().mockImplementation(async (input) => input);
      const bind = vi.fn().mockImplementation(async (input) => {
        context = { ...input, receivingBotId: "bot" };
        return context;
      });
      const register = vi.fn().mockReturnValue(true);
      let finish!: (result: { messageId: string }) => void;
      let started!: () => void;
      const sending = new Promise<{ messageId: string }>((resolve) => {
        finish = resolve;
      });
      const began = new Promise<void>((resolve) => {
        started = resolve;
      });
      const complete = vi.fn().mockImplementation(() => {
        started();
        return sending;
      });
      Object.assign(h.service, {
        agentManager: { getAgent: () => ({ id: "agent", cwd: h.config.target.cwd }) },
        invocationContexts: { create, bind, getCurrentLarkInvocationContext: () => context },
        transport: { register, complete, release: vi.fn() },
      });
      await h.service.registerIdentityBotTransport(h.task, {}, "agent", h.config.target.cwd);
      expect(create).not.toHaveBeenCalled();
      const delivery = h.service.deliverIdentityTask("substitute", h.task.id, "回答");
      await began;
      await h.service.deliverIdentityTask("substitute", h.task.id, "重复回答");
      finish({ messageId: "om_final" });
      await delivery;
      expect(complete).toHaveBeenCalledTimes(1);
      expect(register).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ chatId: privateChat ? "oc_relay" : "oc_source" }),
      );
      if (privateChat) expect(register.mock.calls[0]![1]).toBe("om_answer");
      expect(complete).toHaveBeenCalledWith(
        "agent",
        "回答",
        "456",
        undefined,
        false,
        false,
        undefined,
        undefined,
      );
      expect(h.tasks.get(h.task.id)?.identityDelivery?.messageId).toBe("om_final");
    },
  );

  it("does not repeat an uncertain private forwarding after reopening the task store", async () => {
    const h = await harness({ private: true });
    h.adapter.sendMessage.mockRejectedValueOnce(new Error("timeout"));
    await expect(h.service.deliverIdentityTask("substitute", h.task.id, "回答")).rejects.toThrow(
      "timeout",
    );
    expect(h.tasks.get(h.task.id)?.identityDelivery?.status).toBe("unknown");
    const reopened = await LarkSubstituteTaskStore.open(h.config.target.cwd);
    Object.assign(h.service, { substituteTaskStore: reopened });
    await h.service.deliverIdentityTask("substitute", h.task.id, "回答");
    expect(h.adapter.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.adapter.createSubstituteRelayChat).toHaveBeenCalledTimes(1);
  });
});

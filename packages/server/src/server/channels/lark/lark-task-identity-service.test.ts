import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, it, vi } from "vitest";
import { LarkSubstituteModeSchema } from "@getpaseo/protocol/messages";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";
import { LarkGroupMessageProcessorSchema } from "@getpaseo/protocol/messages";
import { LarkSubstituteDebouncer } from "./lark-substitute-debounce.js";
import { personalTaskEvent } from "./lark-task-identity-adapter.js";
import { evaluateLarkRuleTreePolicy } from "./lark-rule-tree.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

interface IdentityServiceHarness {
  taskIdentityDirectory(identity: unknown, event: NormalizedLarkMessageEvent): Promise<unknown>;
  scanPersonalSubstitute(modeId: string): Promise<void>;
  syncPersonalSubstitutePolling(): void;
  executeIdentitySubstitute(...args: unknown[]): Promise<void>;
  deliverIdentityTask(kind: string, taskId: string, body: string): Promise<void>;
  observePersonalTaskMessage(input: unknown): Promise<boolean>;
  substituteTaskStore: LarkSubstituteTaskStore;
  normalizeTaskIdentityConfig(config: unknown, allowBotReply?: boolean): unknown;
  syncBotSubstitutePolling(): void;
  handleIdentitySubstituteAgentEvent(agent: unknown): Promise<boolean>;
  prepareIdentityTransportDelivery(context: unknown, body: string): Promise<boolean>;
}

it.each(["manual", "echo", "late", "other-chat", "concurrent-manual"] as const)(
  "checks personal owner replies before delayed execution: %s",
  async (kind) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "lark-manual-history-"));
    const now = Date.now();
    const user = { type: "user" as const, accountId: "account" };
    const mode = LarkSubstituteModeSchema.parse({
      id: "mode",
      name: "mode",
      botId: "",
      readIdentity: user,
      enabled: true,
      delaySeconds: 600,
      disclosure: {},
      target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    });
    const message: LarkIncomingMessage = {
      messageId: "11",
      chatId: "10",
      fromId: "2",
      type: 4,
      chatType: 1,
      content: "question",
      createTime: now,
      position: 11,
      cid: "",
      atUserIds: [],
      atMe: false,
      rootId: "",
      parentId: "",
      threadId: "",
      raw: {},
    };
    const manual = {
      ...message,
      messageId: "12",
      position: 12,
      fromId: "1",
      chatId: kind === "other-chat" ? "20" : message.chatId,
      createTime: now + (kind === "late" ? 601_000 : 300_000),
      content: "我已处理",
    };
    let release!: () => void;
    const deferred = new Promise<void>((resolve) => {
      release = resolve;
    });
    const history = vi.fn(async () => {
      if (kind === "concurrent-manual") await deferred;
      return kind === "concurrent-manual" ? [] : [manual];
    });
    const dispatch = vi.fn(async () => {});
    const tasks = await LarkSubstituteTaskStore.open(home);
    const debouncer = new LarkSubstituteDebouncer();
    try {
      const task = await tasks.enqueue(
        {
          modeId: mode.id,
          modeName: mode.name,
          botId: "",
          source: "private_scan",
          chatId: message.chatId,
          chatName: null,
          messageId: message.messageId,
          senderOpenId: message.fromId,
          senderName: null,
          content: message.content,
          rawMessage: { createTime: now, chatType: 1 },
          scheduledAt: new Date(now + 600_000).toISOString(),
          identity: { read: user, reply: user, configUpdatedAt: mode.updatedAt },
          configurationSnapshot: mode,
        },
        new Date(now).toISOString(),
      );
      const service: IdentityServiceHarness = Object.assign(
        Object.create(LarkChannelService.prototype),
        {
          logger: pino({ level: "silent" }),
          substituteTaskStore: tasks,
          substituteModeStore: { get: () => mode },
          groupMessageProcessorTaskStore: {
            list: () => [],
            hasIdentityDeliveryMessage: () => false,
          },
          substituteDebouncer: debouncer,
          scheduledIdentitySubstituteTasks: new Map(),
          requireTaskIdentity: () => {},
          dispatchNativeIdentitySubstitute: dispatch,
          personalQuestions: { consumeReply: vi.fn().mockResolvedValue(false) },
          commandIdentityTransport: { isEcho: vi.fn().mockReturnValue(false) },
          commandTasks: { store: { list: () => [] } },
          userIdentity: {
            store: {
              account: (accountId: string) =>
                accountId === user.accountId
                  ? { id: user.accountId, userId: "1", name: "本人", region: "feishu" }
                  : null,
              isEcho: () => kind === "echo",
            },
            runtime: {
              requireConnection: () => ({
                account: { userId: "1", name: "本人", region: "feishu" },
                client: {
                  history,
                  lookup: async () => ({ chats: new Map(), chatters: new Map() }),
                },
              }),
            },
          },
        },
      );
      const execution = service.executeIdentitySubstitute(task, personalTaskEvent(message), {
        mode,
        substituteUser: { openId: "1", name: "本人", email: null },
      });
      if (kind === "concurrent-manual") {
        await vi.waitFor(() => expect(history).toHaveBeenCalledTimes(1));
        await service.observePersonalTaskMessage({
          accountId: user.accountId,
          version: 1,
          source: "realtime",
          message: manual,
        });
        release();
      }
      await execution;
      const skipped = kind === "manual" || kind === "concurrent-manual";
      expect(tasks.get(task.id)?.status).toBe(skipped ? "skipped" : "pending");
      expect(dispatch).toHaveBeenCalledTimes(skipped ? 0 : 1);
      if (skipped) {
        const reopened = await LarkSubstituteTaskStore.open(home);
        expect(reopened.get(task.id)?.status).toBe("skipped");
      }
    } finally {
      release();
      await debouncer.clear();
      await rm(home, { recursive: true, force: true });
    }
  },
);

it.each([
  ["7718392746146270228", 4, "收到消息，处理中"],
  ["7718392888572267518", 14, "你好，收到你的消息，来 @ 你一下 👋"],
])(
  "matches the bot whitelist for personal message %s with USER fromType",
  async (id, type, content) => {
    const event = personalTaskEvent({
      messageId: id,
      type,
      content,
      fromId: "7662292923593051339",
      chatId: "7663111815336873258",
      chatType: 2,
      createTime: 1797078351,
      rootId: "7718392737845808071",
      threadId: "7718392737845808071",
      parentId: "",
      position: 1,
      cid: "",
      atUserIds: [],
      atMe: false,
      raw: { fromType: 1, type, status: 1 },
    } as LarkIncomingMessage);
    const service: IdentityServiceHarness = Object.assign(
      Object.create(LarkChannelService.prototype),
      {
        userIdentity: {
          runtime: {
            requireConnection: () => ({
              client: {
                lookup: async () => ({
                  chats: new Map(),
                  chatters: new Map([
                    [event.openId, { id: event.openId, name: "袁昌旺的paseo_mac", type: 2 }],
                  ]),
                }),
              },
            }),
          },
        },
      },
    );
    await service.taskIdentityDirectory({ type: "user", accountId: "personal" }, event);
    const result = await evaluateLarkRuleTreePolicy(
      {
        id: "bots",
        type: "leaf",
        scope: "conversation",
        rule: { id: "bot", type: "bot" },
      },
      null,
      { event },
      true,
    );
    expect(event.senderType).toBe("app");
    expect(event.rawMessage).toMatchObject({ fromType: 1, senderChatterType: 2 });
    expect(result.proceed).toBe(true);
  },
);

it.each([1, 0, undefined])(
  "does not treat a bot-like name as bot identity when chatter type is %s",
  async (type) => {
    const event = personalTaskEvent({
      messageId: "human",
      fromId: "human",
      type: 4,
      chatId: "123",
      chatType: 2,
      content: "收到消息，处理中",
      createTime: 1,
      rootId: "",
      threadId: "",
      parentId: "",
      position: 1,
      cid: "",
      atUserIds: [],
      atMe: false,
      raw: { fromType: 1 },
    });
    const service: IdentityServiceHarness = Object.assign(
      Object.create(LarkChannelService.prototype),
      {
        userIdentity: {
          runtime: {
            requireConnection: () => ({
              client: {
                lookup: async () => ({
                  chats: new Map(),
                  chatters: new Map([
                    [event.openId, { id: event.openId, name: "袁昌旺的paseo_mac", type }],
                  ]),
                }),
              },
            }),
          },
        },
      },
    );
    await service.taskIdentityDirectory({ type: "user", accountId: "personal" }, event);
    expect(
      (
        await evaluateLarkRuleTreePolicy(
          {
            id: "bots",
            type: "leaf",
            scope: "conversation",
            rule: { id: "bot", type: "bot" },
          },
          null,
          { event },
          true,
        )
      ).proceed,
    ).toBe(false);
  },
);

it("does not upgrade a sender to bot when the gateway lookup fails", async () => {
  const event = personalTaskEvent({
    messageId: "failure",
    fromId: "unknown",
    type: 4,
    chatId: "123",
    chatType: 2,
    content: "question",
    createTime: 1,
    rootId: "",
    threadId: "",
    parentId: "",
    position: 1,
    cid: "",
    atUserIds: [],
    atMe: false,
    raw: { fromType: 1 },
  });
  const service: IdentityServiceHarness = Object.assign(
    Object.create(LarkChannelService.prototype),
    {
      userIdentity: {
        runtime: {
          requireConnection: () => ({
            client: {
              lookup: async () => {
                throw new Error("unavailable");
              },
            },
          }),
        },
      },
    },
  );
  await expect(
    service.taskIdentityDirectory({ type: "user", accountId: "personal" }, event),
  ).rejects.toThrow("unavailable");
  expect(event.senderType).toBe("user");
});

it("allows bot evaluation for mapped personal reads but explicitly rejects personal evaluation", () => {
  const user = { type: "user" as const, accountId: "account" },
    bot = { type: "bot" as const, botId: "bot" };
  const service: IdentityServiceHarness = Object.assign(
    Object.create(LarkChannelService.prototype),
    {
      store: { getBot: () => ({ config: { appId: "app", appSecret: "secret" } }) },
      userIdentity: { store: { account: () => ({ state: "connected" }), credentials: () => ({}) } },
    },
  );
  const input = {
    botId: "bot",
    readIdentity: user,
    replyIdentity: bot,
    replyMode: "quote",
    sendMode: "review",
    answerEvaluationEnabled: true,
    replyChatBindings: [{ sourceChatId: "123", destinationChatId: "oc_destination" }],
  };
  expect(service.normalizeTaskIdentityConfig(input, true)).toMatchObject({
    replyIdentity: bot,
    answerEvaluationEnabled: true,
  });
  expect(() => service.normalizeTaskIdentityConfig(input)).toThrow("同一身份");
  expect(
    service.normalizeTaskIdentityConfig({ ...input, replyChatBindings: [] }, true),
  ).toMatchObject({ replyIdentity: bot, replyChatBindings: [] });
  expect(() =>
    service.normalizeTaskIdentityConfig(
      {
        ...input,
        replyChatBindings: [{ sourceChatId: "oc_wrong", destinationChatId: "oc_destination" }],
      },
      true,
    ),
  ).toThrow("原会话必须使用数字");
  expect(() =>
    service.normalizeTaskIdentityConfig(
      { ...input, replyChatBindings: [{ sourceChatId: "123", destinationChatId: "456" }] },
      true,
    ),
  ).toThrow("个人会话数字 ID");
  expect(() =>
    service.normalizeTaskIdentityConfig(
      {
        ...input,
        replyChatBindings: [
          input.replyChatBindings[0],
          { sourceChatId: "123", destinationChatId: "oc_other" },
        ],
      },
      true,
    ),
  ).toThrow("映射存在冲突");
  expect(() =>
    service.normalizeTaskIdentityConfig({ ...input, readIdentity: bot, replyIdentity: user }, true),
  ).toThrow("同一身份");
  expect(() =>
    service.normalizeTaskIdentityConfig(
      { ...input, replyIdentity: { type: "user", accountId: "other" } },
      true,
    ),
  ).toThrow("同一身份");
  expect(() =>
    service.normalizeTaskIdentityConfig(
      { ...input, readIdentity: bot, replyIdentity: { type: "bot", botId: "other" } },
      true,
    ),
  ).toThrow("同一身份");
  expect(() => service.normalizeTaskIdentityConfig({ ...input, replyIdentity: user })).toThrow(
    "个人回复身份不支持",
  );
});

it("keeps explicitly selected bot modes on bot pollers and never submits personal modes", () => {
  const now = new Date().toISOString();
  const base = LarkSubstituteModeSchema.parse({
    id: "bot-mode",
    name: "mode",
    enabled: true,
    botId: "bot",
    readIdentity: { type: "bot", botId: "bot" },
    disclosure: {},
    target: { kind: "workspace", provider: "claude", cwd: os.tmpdir(), workspaceId: null },
    createdAt: now,
    updatedAt: now,
  });
  const pollers = [vi.fn(), vi.fn(), vi.fn()];
  const service: IdentityServiceHarness = Object.assign(
    Object.create(LarkChannelService.prototype),
    {
      substituteModeStore: {
        list: () => [
          base,
          { ...base, id: "user-mode", readIdentity: { type: "user", accountId: "account" } },
        ],
      },
      substitutePrivatePoller: { sync: pollers[0] },
      substituteGroupPoller: { sync: pollers[1] },
      substituteUserMentionPoller: { sync: pollers[2] },
    },
  );
  service.syncBotSubstitutePolling();
  expect(pollers.map((poller) => poller.mock.calls)).toEqual([[[[base]]], [[[base]]], [[[base]]]]);
});

it.each(["substitute", "group"] as const)(
  "resolves %s reply routing only once and rechecks disable during a deferred lookup",
  async (kind) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "identity-lookup-guard-"));
    try {
      const now = new Date().toISOString(),
        user = { type: "user" as const, accountId: "account" };
      const common = {
        id: "config",
        name: "config",
        enabled: true,
        botId: "",
        readIdentity: user,
        disclosure: {},
        target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
        createdAt: now,
        updatedAt: now,
      };
      const config =
        kind === "substitute"
          ? LarkSubstituteModeSchema.parse(common)
          : LarkGroupMessageProcessorSchema.parse(common);
      const substitutes = await LarkSubstituteTaskStore.open(home),
        groups = await LarkGroupMessageProcessorTaskStore.open(home);
      const identity = {
        read: user,
        reply: user,
        readAccountVersion: 1,
        replyAccountVersion: 1,
        readUserId: "1",
        replyUserId: "1",
        readRegion: "feishu" as const,
        replyRegion: "feishu" as const,
        configUpdatedAt: now,
      };
      const source = {
        botId: "",
        chatId: "123",
        chatName: null,
        messageId: "456",
        senderOpenId: "2",
        senderName: null,
        content: "question",
        scheduledAt: null,
        identity,
      };
      const task =
        kind === "substitute"
          ? await substitutes.enqueue(
              {
                ...source,
                modeId: "config",
                modeName: "config",
                source: "group_listener",
                configurationSnapshot: LarkSubstituteModeSchema.parse(common),
              },
              now,
            )
          : await groups.enqueue(
              {
                ...source,
                processorId: "config",
                processorName: "config",
                source: "listener",
                senderKind: "human",
                senderAppId: null,
                senderUnionId: null,
                configurationSnapshot: LarkGroupMessageProcessorSchema.parse(common),
              },
              now,
            );
      let release!: () => void;
      const deferred = new Promise<void>((resolve) => {
        release = resolve;
      });
      const lookup = vi.fn(async () => {
        await deferred;
        return { chats: new Map(), chatters: new Map() };
      });
      const sendText = vi.fn().mockResolvedValue({ messageId: "789" });
      let enabled = true;
      const service: IdentityServiceHarness = Object.assign(
        Object.create(LarkChannelService.prototype),
        {
          substituteTaskStore: substitutes,
          groupMessageProcessorTaskStore: groups,
          substituteModeStore: { get: () => ({ ...config, enabled }) },
          groupMessageProcessorStore: { get: () => ({ ...config, enabled }) },
          voiceStopped: false,
          userIdentity: {
            runtime: {
              requireConnection: () => ({
                account: { version: 1, userId: "1", region: "feishu" },
                client: { lookup, sendText },
              }),
            },
          },
        },
      );
      const first = service.deliverIdentityTask(kind, task.id, "answer");
      await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
      enabled = false;
      release();
      await expect(first).rejects.toThrow("停用");
      expect(sendText).not.toHaveBeenCalled();
      enabled = true;
      const store = kind === "substitute" ? substitutes : groups;
      await store.updateIdentityDelivery(task.id, {
        ...store.get(task.id)!.identityDelivery!,
        status: "review",
      });
      lookup.mockClear();
      await service.deliverIdentityTask(kind, task.id, "answer");
      expect(sendText).toHaveBeenCalledTimes(1);
      expect(lookup).toHaveBeenCalledTimes(1);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

it("does not scan an unanswered private message after an owner reply inside the recent cutoff", async () => {
  const now = new Date().toISOString();
  const user = { type: "user" as const, accountId: "account" };
  const mode = LarkSubstituteModeSchema.parse({
    id: "mode",
    name: "mode",
    enabled: true,
    botId: "",
    readIdentity: user,
    disclosure: {},
    privateScan: {
      enabled: true,
      intervalMinutes: 30,
      lookbackMinutes: 60,
      excludeRecentMinutes: 10,
    },
    target: { kind: "workspace", provider: "claude", cwd: os.tmpdir(), workspaceId: null },
    createdAt: now,
    updatedAt: now,
  });
  const candidate = {
    messageId: "11",
    chatId: "10",
    fromId: "2",
    type: 4,
    chatType: 1,
    content: "question",
    createTime: Date.now() - 30 * 60000,
    position: 11,
    cid: "",
    atUserIds: [],
    atMe: false,
    rootId: "",
    parentId: "",
    threadId: "",
    raw: {},
  };
  const reply = {
    ...candidate,
    messageId: "reply",
    fromId: "1",
    createTime: Date.now() - 30000,
    position: 12,
  };
  const history = vi.fn().mockResolvedValue([candidate, reply]);
  const admitIdentitySubstitute = vi.fn();
  const service: IdentityServiceHarness = Object.assign(
    Object.create(LarkChannelService.prototype),
    {
      substituteModeStore: { get: () => mode },
      admitIdentitySubstitute,
      isPersonalTaskEcho: () => false,
      taskHistory: vi.fn().mockResolvedValue([{ openId: "1", createTime: Date.now() - 30000 }]),
      userIdentity: {
        store: { isEcho: () => false },
        runtime: {
          requireConnection: () => ({
            account: { userId: "1" },
            client: { listChats: async () => [{ id: "10", type: 1, name: "peer" }], history },
          }),
        },
      },
    },
  );
  await service.scanPersonalSubstitute("mode");
  expect(admitIdentitySubstitute).not.toHaveBeenCalled();
});

it("keeps personal private and group scan timers at their own configured intervals", () => {
  vi.useFakeTimers();
  try {
    const now = new Date().toISOString();
    const mode = LarkSubstituteModeSchema.parse({
      id: "mode",
      name: "mode",
      enabled: true,
      botId: "",
      readIdentity: { type: "user", accountId: "account" },
      disclosure: {},
      privateScan: {
        enabled: true,
        intervalMinutes: 10,
        lookbackMinutes: 60,
        excludeRecentMinutes: 0,
      },
      groupScan: {
        enabled: true,
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: 0,
      },
      target: { kind: "workspace", provider: "claude", cwd: os.tmpdir(), workspaceId: null },
      createdAt: now,
      updatedAt: now,
    });
    const scanPersonalSubstitute = vi.fn().mockResolvedValue(undefined);
    const service: IdentityServiceHarness = Object.assign(
      Object.create(LarkChannelService.prototype),
      {
        personalSubstituteTimers: new Map(),
        substituteModeStore: { list: () => [mode] },
        scanPersonalSubstitute,
        logger: pino({ enabled: false }),
      },
    );
    service.syncPersonalSubstitutePolling();
    vi.advanceTimersByTime(20 * 60000);
    expect(scanPersonalSubstitute.mock.calls).toEqual([
      ["mode", undefined, "private"],
      ["mode", undefined, "private"],
    ]);
    vi.advanceTimersByTime(10 * 60000);
    expect(scanPersonalSubstitute.mock.calls.slice(2)).toEqual([
      ["mode", undefined, "private"],
      ["mode", undefined, "group"],
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps same-bot automatic substitute replies on the existing transport after an identity edit", async () => {
  const now = new Date().toISOString();
  const bot = { type: "bot" as const, botId: "original" };
  const config = LarkSubstituteModeSchema.parse({
    id: "mode",
    name: "mode",
    enabled: true,
    botId: "original",
    readIdentity: bot,
    disclosure: {},
    target: { kind: "workspace", provider: "claude", cwd: os.tmpdir(), workspaceId: null },
    createdAt: now,
    updatedAt: now,
  });
  const task = {
    id: "task",
    modeId: "mode",
    status: "pending",
    configurationSnapshot: config,
    identity: { read: bot, reply: bot, configUpdatedAt: now },
  };
  const event = { chatId: "oc_chat", messageId: "om_source", text: "question", chatType: "group" };
  const handleIncomingEvent = vi.fn();
  const service: IdentityServiceHarness = Object.assign(
    Object.create(LarkChannelService.prototype),
    {
      substituteTaskStore: { get: () => task, isCurrentSource: () => true },
      claimPersonalTaskTopic: vi.fn().mockResolvedValue(true),
      substituteModeStore: { get: () => ({ ...config, botId: "new" }) },
      requireTaskIdentity: vi.fn(),
      handleIncomingEvent,
      identityReadBot: () => ({ id: "original", config: {} }),
    },
  );
  await service.executeIdentitySubstitute(task, event, { mode: config });
  expect(handleIncomingEvent).toHaveBeenCalledWith(
    "original",
    event,
    expect.objectContaining({ substituteTaskId: "task", matchedSubstituteMode: { mode: config } }),
  );
});

it("retries a pinned task with the current mode target and keeps the pinned identity", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "lark-retry-target-"));
  try {
    const tasks = await LarkSubstituteTaskStore.open(home);
    const now = new Date().toISOString();
    const bot = { type: "bot" as const, botId: "bot" };
    const identity = { read: bot, reply: bot, configUpdatedAt: now };
    const stale = LarkSubstituteModeSchema.parse({
      id: "mode",
      name: "mode",
      enabled: true,
      botId: "bot",
      readIdentity: bot,
      replyIdentity: bot,
      disclosure: {},
      target: {
        kind: "workspace",
        provider: "old-provider",
        model: "old-model",
        cwd: "/old",
        workspaceId: null,
      },
      createdAt: now,
      updatedAt: now,
    });
    const current = LarkSubstituteModeSchema.parse({
      ...stale,
      target: {
        kind: "workspace",
        provider: "new-provider",
        model: "new-model",
        cwd: "/new",
        workspaceId: null,
      },
      updatedAt: new Date(Date.now() + 1_000).toISOString(),
    });
    const task = await tasks.enqueue(
      {
        modeId: "mode",
        modeName: "mode",
        botId: "bot",
        source: "group_listener",
        chatId: "oc_chat",
        chatName: null,
        messageId: "om_retry",
        senderOpenId: "ou_user",
        senderName: null,
        content: "question",
        scheduledAt: null,
        identity,
        configurationSnapshot: stale,
      },
      now,
    );
    await tasks.markCompleted(task.id, "failed", now, "provider error", "processing");
    const retryPinnedIdentitySubstitute = vi.fn().mockResolvedValue(undefined);
    const service: IdentityServiceHarness = Object.assign(
      Object.create(LarkChannelService.prototype),
      {
        logger: pino({ level: "silent" }),
        substituteTaskStore: tasks,
        substituteModeStore: { get: () => current },
        retryPinnedIdentitySubstitute,
      },
    );
    expect(await service.retrySubstituteTasks([task.id])).toEqual([task.id]);
    await vi.waitFor(() => expect(retryPinnedIdentitySubstitute).toHaveBeenCalledTimes(1));
    const [retried] = retryPinnedIdentitySubstitute.mock.calls[0]!;
    expect(retried.identity).toEqual(identity);
    expect(retried.configurationSnapshot?.target).toEqual(current.target);
    expect(tasks.get(task.id)).toMatchObject({
      status: "pending",
      identity,
      configurationSnapshot: { target: current.target },
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("refreshes a pending pinned task's target and matched mode before execution", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "lark-execute-target-"));
  try {
    const tasks = await LarkSubstituteTaskStore.open(home);
    const now = new Date().toISOString();
    const bot = { type: "bot" as const, botId: "original" };
    const identity = { read: bot, reply: bot, configUpdatedAt: now };
    const stale = LarkSubstituteModeSchema.parse({
      id: "mode",
      name: "mode",
      enabled: true,
      botId: "original",
      readIdentity: bot,
      replyIdentity: bot,
      disclosure: {},
      target: {
        kind: "workspace",
        provider: "old-provider",
        model: "old-model",
        cwd: "/old",
        workspaceId: null,
      },
      createdAt: now,
      updatedAt: now,
    });
    const current = LarkSubstituteModeSchema.parse({
      ...stale,
      target: {
        kind: "workspace",
        provider: "new-provider",
        model: "new-model",
        cwd: "/new",
        workspaceId: null,
      },
      updatedAt: new Date(Date.now() + 1_000).toISOString(),
    });
    const task = await tasks.enqueue(
      {
        modeId: "mode",
        modeName: "mode",
        botId: "original",
        source: "group_listener",
        chatId: "oc_chat",
        chatName: null,
        messageId: "om_source",
        senderOpenId: "ou_user",
        senderName: null,
        content: "question",
        scheduledAt: null,
        identity,
        configurationSnapshot: stale,
      },
      now,
    );
    const event = {
      chatId: "oc_chat",
      messageId: "om_source",
      text: "question",
      chatType: "group",
    };
    const handleIncomingEvent = vi.fn();
    const service: IdentityServiceHarness = Object.assign(
      Object.create(LarkChannelService.prototype),
      {
        logger: pino({ level: "silent" }),
        substituteTaskStore: tasks,
        substituteModeStore: { get: () => current },
        claimPersonalTaskTopic: vi.fn().mockResolvedValue(true),
        requireTaskIdentity: vi.fn(),
        handleIncomingEvent,
        identityReadBot: () => ({ id: "original", config: {} }),
      },
    );
    await service.executeIdentitySubstitute(task, event, { mode: stale });
    expect(handleIncomingEvent).toHaveBeenCalledWith(
      "original",
      event,
      expect.objectContaining({
        substituteTaskId: task.id,
        matchedSubstituteMode: { mode: current },
      }),
    );
    expect(tasks.get(task.id)).toMatchObject({
      identity,
      configurationSnapshot: { target: current.target },
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it.each(
  ([undefined, "direct", "quote", "thread"] as const).flatMap((replyMode) => [
    { replyMode, threadId: null, rootId: "om_quote" },
    { replyMode, threadId: "omt_topic", rootId: "om_topic" },
    { replyMode, threadId: "omt_topic", rootId: null },
  ]),
)(
  "preserves bot reply mode $replyMode for thread $threadId and root $rootId",
  async ({ replyMode, threadId, rootId }) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "identity-bot-"));
    try {
      const tasks = await LarkSubstituteTaskStore.open(home);
      const now = new Date().toISOString();
      const bot = { type: "bot" as const, botId: "bot" };
      const config = LarkSubstituteModeSchema.parse({
        id: "mode",
        name: "mode",
        enabled: true,
        botId: "bot",
        readIdentity: bot,
        replyMode,
        disclosure: {},
        target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
        createdAt: now,
        updatedAt: now,
      });
      const task = await tasks.enqueue(
        {
          modeId: "mode",
          modeName: "mode",
          botId: "bot",
          source: "group_listener",
          chatId: "oc_chat",
          chatName: null,
          messageId: "om_source",
          rawMessage: { rootId, threadId },
          senderOpenId: "ou_peer",
          senderName: null,
          content: "question",
          scheduledAt: null,
          configurationSnapshot: config,
          identity: { read: bot, reply: bot, configUpdatedAt: now },
        },
        now,
      );
      const sendMessage = vi.fn().mockResolvedValue({ messageId: "om_reply" });
      const service: IdentityServiceHarness = Object.assign(
        Object.create(LarkChannelService.prototype),
        {
          substituteTaskStore: tasks,
          substituteModeStore: { get: () => config },
          voiceStopped: false,
          store: { getBot: () => ({ id: "bot", config: { enabled: true } }) },
          adapter: { sendMessage },
        },
      );
      await service.deliverIdentityTask("substitute", task.id, "answer");
      expect(sendMessage.mock.calls[0]![1]).toMatchObject({ chatId: "oc_chat" });
      if (replyMode === "direct" && !threadId)
        expect(sendMessage.mock.calls[0]![1]).not.toHaveProperty("replyMessageId");
      else
        expect(sendMessage.mock.calls[0]![1]).toMatchObject({
          replyMessageId: rootId ?? threadId,
          replyInThread: Boolean(threadId) || replyMode !== "quote",
        });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

it("sends a pinned personal task after selector changes, but blocks logout and never repeats unknown delivery", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "identity-service-"));
  try {
    const tasks = await LarkSubstituteTaskStore.open(home);
    const now = new Date().toISOString();
    const user = { type: "user" as const, accountId: "account" };
    const config = LarkSubstituteModeSchema.parse({
      id: "mode",
      name: "mode",
      enabled: true,
      botId: "",
      readIdentity: user,
      disclosure: {},
      target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
      createdAt: now,
      updatedAt: now,
    });
    const task = await tasks.enqueue(
      {
        modeId: "mode",
        modeName: "mode",
        botId: "",
        source: "group_listener",
        chatId: "123",
        chatName: null,
        messageId: "456",
        senderOpenId: "2",
        senderName: null,
        content: "question",
        scheduledAt: null,
        configurationSnapshot: config,
        identity: {
          read: user,
          reply: user,
          readAccountVersion: 1,
          replyAccountVersion: 1,
          readUserId: "1",
          replyUserId: "1",
          readRegion: "feishu",
          replyRegion: "feishu",
          configUpdatedAt: now,
        },
      },
      now,
    );
    const sendText = vi.fn().mockResolvedValue({ messageId: "789" });
    let loggedOut = false;
    const service: IdentityServiceHarness = Object.assign(
      Object.create(LarkChannelService.prototype),
      {
        substituteTaskStore: tasks,
        substituteModeStore: {
          get: () => ({ ...config, replyIdentity: { type: "bot", botId: "new" } }),
        },
        store: { getBot: () => null },
        logger: pino({ enabled: false }),
        voiceStopped: false,
        userIdentity: {
          runtime: {
            requireConnection: (_id: string, version?: number) => {
              if (loggedOut || version !== 1) throw new Error("logged out");
              return {
                account: { version: 1, userId: "1", region: "feishu" },
                client: { sendText },
              };
            },
          },
          store: { recordEcho: vi.fn() },
        },
      },
    );
    await service.deliverIdentityTask("substitute", task.id, "answer");
    expect(sendText).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "123",
        text: "@2 【机器人代答】\n\nanswer",
        mentions: [{ userId: "2", content: "2", offset: 0 }],
        requestId: expect.any(String),
      }),
    );
    await service.deliverIdentityTask("substitute", task.id, "answer");
    expect(sendText).toHaveBeenCalledTimes(1);
    const next = await tasks.enqueue({ ...task, messageId: "457", scheduledAt: null }, now);
    loggedOut = true;
    await expect(service.deliverIdentityTask("substitute", next.id, "answer")).rejects.toThrow(
      "logged out",
    );
    expect(sendText).toHaveBeenCalledTimes(1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("cannot send an old answer when the source refreshes during reply-target lookup", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "identity-source-race-"));
  try {
    const tasks = await LarkSubstituteTaskStore.open(home);
    const now = new Date().toISOString();
    const user = { type: "user" as const, accountId: "account" };
    const config = LarkSubstituteModeSchema.parse({
      id: "mode",
      name: "mode",
      enabled: true,
      botId: "",
      readIdentity: user,
      disclosure: {},
      target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
      createdAt: now,
      updatedAt: now,
    });
    const input = {
      modeId: "mode",
      modeName: "mode",
      botId: "",
      source: "group_listener" as const,
      chatId: "123",
      chatName: null,
      messageId: "456",
      senderOpenId: "2",
      senderName: null,
      content: "old question",
      rawMessage: { type: 14 },
      scheduledAt: null,
      configurationSnapshot: config,
      refreshSource: true,
      identity: { read: user, reply: user, configUpdatedAt: now },
    };
    const task = await tasks.enqueue(input, now);
    let release!: () => void;
    const lookup = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const send = vi.fn().mockResolvedValue("789");
    const service: IdentityServiceHarness = Object.assign(
      Object.create(LarkChannelService.prototype),
      {
        substituteTaskStore: tasks,
        assertIdentityTaskDelivery: vi.fn(),
        personalIdentityReplyTarget: lookup,
        sendIdentityTaskText: send,
      },
    );
    const sending = service.deliverIdentityTask("substitute", task.id, "old answer");
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
    const current = await tasks.enqueue({ ...input, content: "final question" }, now);
    release();
    await sending;
    expect(send).not.toHaveBeenCalled();
    expect(tasks.get(task.id)).toMatchObject({ content: "final question", status: "pending" });
    expect(tasks.get(task.id)?.identityDelivery).toBeUndefined();
    lookup.mockResolvedValue(undefined);
    await service.deliverIdentityTask("substitute", current.id, "final answer");
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ content: "final question" }),
      expect.objectContaining({ body: "final answer" }),
      undefined,
      false,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it.each(["idle", "error"])(
  "ignores an old Agent's %s event after the task binds a new Agent",
  async (lifecycle) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "identity-agent-race-"));
    try {
      const tasks = await LarkSubstituteTaskStore.open(home);
      const now = new Date().toISOString();
      const user = { type: "user" as const, accountId: "account" };
      const input = {
        modeId: "mode",
        modeName: "mode",
        botId: "",
        source: "group_listener" as const,
        chatId: "123",
        chatName: null,
        messageId: "456",
        senderOpenId: "2",
        senderName: null,
        content: "old",
        scheduledAt: null,
        refreshSource: true,
        identity: { read: user, reply: user, configUpdatedAt: now },
      };
      const task = await tasks.enqueue(input, now);
      await tasks.markRunning(task.id, now);
      await tasks.attachAgent(task.id, "old-agent", now);
      const current = await tasks.enqueue({ ...input, content: "final" }, now);
      await tasks.markRunning(task.id, now);
      await tasks.attachAgent(task.id, "new-agent", now, current);
      const deliver = vi.fn();
      const service: IdentityServiceHarness = Object.assign(
        Object.create(LarkChannelService.prototype),
        {
          substituteTaskStore: tasks,
          deliverIdentityTask: deliver,
          identitySubstituteRelays: new Map([
            ["old-agent", { taskId: task.id, hasSeenRunning: true }],
          ]),
        },
      );
      expect(await service.handleIdentitySubstituteAgentEvent({ id: "old-agent", lifecycle })).toBe(
        true,
      );
      expect(deliver).not.toHaveBeenCalled();
      expect(tasks.get(task.id)).toMatchObject({
        content: "final",
        status: "running",
        agentId: "new-agent",
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
it("does not let an old native Agent's bot stream claim the refreshed personal task", async () => {
  const begin = vi.fn();
  const service: IdentityServiceHarness = Object.assign(
    Object.create(LarkChannelService.prototype),
    {
      identityTransportTask: () => ({
        kind: "substitute",
        task: {
          id: "task",
          agentId: "new-agent",
          identity: { read: { type: "user", accountId: "personal" } },
        },
      }),
      commandDeliveryBindings: { canDeliver: vi.fn().mockReturnValue(undefined) },
      beginBotTaskDelivery: begin,
    },
  );
  expect(
    await service.prepareIdentityTransportDelivery({ agentId: "old-agent" }, "old answer"),
  ).toBe(false);
  expect(begin).not.toHaveBeenCalled();
});

it("rechecks a disabled config after durable intent and never sends", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "identity-disabled-"));
  try {
    const tasks = await LarkSubstituteTaskStore.open(home);
    const now = new Date().toISOString(),
      user = { type: "user" as const, accountId: "account" };
    const config = LarkSubstituteModeSchema.parse({
      id: "mode",
      name: "mode",
      enabled: true,
      botId: "",
      readIdentity: user,
      disclosure: {},
      target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
      createdAt: now,
      updatedAt: now,
    });
    const task = await tasks.enqueue(
      {
        modeId: "mode",
        modeName: "mode",
        botId: "",
        source: "group_listener",
        chatId: "123",
        chatName: null,
        messageId: "456",
        senderOpenId: "2",
        senderName: null,
        content: "question",
        scheduledAt: null,
        configurationSnapshot: config,
        identity: {
          read: user,
          reply: user,
          readAccountVersion: 1,
          replyAccountVersion: 1,
          readUserId: "1",
          replyUserId: "1",
          readRegion: "feishu",
          replyRegion: "feishu",
          configUpdatedAt: now,
        },
      },
      now,
    );
    let enabled = true;
    const begin = tasks.beginIdentityDelivery.bind(tasks);
    vi.spyOn(tasks, "beginIdentityDelivery").mockImplementation(async (...args) => {
      const result = await begin(...args);
      enabled = false;
      return result;
    });
    const sendText = vi.fn().mockResolvedValue({ messageId: "789" });
    const service: IdentityServiceHarness = Object.assign(
      Object.create(LarkChannelService.prototype),
      {
        substituteTaskStore: tasks,
        substituteModeStore: { get: () => ({ ...config, enabled }) },
        voiceStopped: false,
        userIdentity: {
          runtime: {
            requireConnection: () => ({
              account: { version: 1, userId: "1", region: "feishu" },
              client: { sendText },
            }),
          },
        },
      },
    );
    await expect(service.deliverIdentityTask("substitute", task.id, "answer")).rejects.toThrow(
      "停用",
    );
    expect(sendText).not.toHaveBeenCalled();
    expect(tasks.get(task.id)?.identityDelivery?.status).toBe("discarded");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it.each(["user-bot", "bot-user"] as const)(
  "uses only the tagged mapped destination for %s replies",
  async (direction) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "identity-mixed-"));
    try {
      const tasks = await LarkSubstituteTaskStore.open(home),
        now = new Date().toISOString();
      const user = { type: "user" as const, accountId: "account" },
        bot = { type: "bot" as const, botId: "bot" };
      const read = direction === "user-bot" ? user : bot,
        reply = direction === "user-bot" ? bot : user;
      const source = direction === "user-bot" ? "123" : "oc_source",
        destination = direction === "user-bot" ? "oc_target" : "789";
      const config = LarkSubstituteModeSchema.parse({
        id: "mode",
        name: "mode",
        enabled: true,
        botId: "bot",
        readIdentity: read,
        replyIdentity: reply,
        disclosure: {},
        replyChatBindings: [
          {
            sourceChatId: source,
            destinationChatId: destination,
            readIdentity: read,
            replyIdentity: reply,
          },
        ],
        target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
        createdAt: now,
        updatedAt: now,
      });
      const task = await tasks.enqueue(
        {
          modeId: "mode",
          modeName: "mode",
          botId: "bot",
          source: "group_listener",
          chatId: source,
          chatName: null,
          messageId: "456",
          senderOpenId: "2",
          senderName: null,
          content: "question",
          scheduledAt: null,
          configurationSnapshot: config,
          identity: {
            read,
            reply,
            readAccountVersion: 1,
            replyAccountVersion: 1,
            readUserId: "1",
            replyUserId: "1",
            readRegion: "feishu",
            replyRegion: "feishu",
            configUpdatedAt: now,
          },
        },
        now,
      );
      const sendText = vi.fn().mockResolvedValue({ messageId: "999" }),
        sendMessage = vi.fn().mockResolvedValue({ messageId: "om_reply" });
      const service: IdentityServiceHarness = Object.assign(
        Object.create(LarkChannelService.prototype),
        {
          substituteTaskStore: tasks,
          substituteModeStore: { get: () => config },
          voiceStopped: false,
          store: { getBot: () => ({ id: "bot", config: { enabled: true } }) },
          adapter: { sendMessage },
          userIdentity: {
            runtime: {
              requireConnection: () => ({
                account: { version: 1, userId: "1", region: "feishu" },
                client: { sendText },
              }),
            },
          },
        },
      );
      await service.deliverIdentityTask("substitute", task.id, "answer");
      expect(tasks.get(task.id)?.identityDelivery).toMatchObject({
        chatId: destination,
        status: "sent",
      });
      const payload =
        direction === "user-bot" ? sendMessage.mock.calls[0]![1] : sendText.mock.calls[0]![0];
      expect(payload).toMatchObject({ chatId: destination });
      expect(payload).not.toHaveProperty("rootId");
      expect(payload).not.toHaveProperty("replyMessageId");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

it("persists an uncertain send, exposes the error and never sends again after reopen", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "identity-uncertain-"));
  try {
    const tasks = await LarkSubstituteTaskStore.open(home),
      now = new Date().toISOString();
    const bot = { type: "bot" as const, botId: "bot" };
    const config = LarkSubstituteModeSchema.parse({
      id: "mode",
      name: "mode",
      enabled: true,
      botId: "bot",
      readIdentity: bot,
      disclosure: {},
      target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
      createdAt: now,
      updatedAt: now,
    });
    const task = await tasks.enqueue(
      {
        modeId: "mode",
        modeName: "mode",
        botId: "bot",
        source: "group_listener",
        chatId: "oc_chat",
        chatName: null,
        messageId: "om_source",
        senderOpenId: "ou_peer",
        senderName: null,
        content: "question",
        scheduledAt: null,
        configurationSnapshot: config,
        identity: { read: bot, reply: bot, configUpdatedAt: now },
      },
      now,
    );
    const sendMessage = vi.fn().mockRejectedValue(new Error("lost ack"));
    const service: IdentityServiceHarness = Object.assign(
      Object.create(LarkChannelService.prototype),
      {
        substituteTaskStore: tasks,
        substituteModeStore: { get: () => config },
        voiceStopped: false,
        store: { getBot: () => ({ id: "bot", config: { enabled: true } }) },
        adapter: { sendMessage },
      },
    );
    await expect(service.deliverIdentityTask("substitute", task.id, "answer")).rejects.toThrow(
      "lost ack",
    );
    service.substituteTaskStore = await LarkSubstituteTaskStore.open(home);
    await service.deliverIdentityTask("substitute", task.id, "answer");
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(service.substituteTaskStore.get(task.id)!.identityDelivery!.status).toBe("unknown");
    expect(await service.substituteTaskStore.resetFailedForRetry([task.id], now)).toEqual([]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it.each(["disabled", "outside", "replied"] as const)(
  "backfill never admits %s private messages",
  async (reason) => {
    const now = new Date().toISOString(),
      user = { type: "user" as const, accountId: "account" };
    const mode = LarkSubstituteModeSchema.parse({
      id: "mode",
      name: "mode",
      enabled: true,
      botId: "",
      readIdentity: user,
      disclosure: {},
      privateScan: {
        enabled: reason !== "disabled",
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: 10,
      },
      target: { kind: "workspace", provider: "claude", cwd: os.tmpdir(), workspaceId: null },
      createdAt: now,
      updatedAt: now,
    });
    const admitIdentitySubstitute = vi.fn().mockResolvedValue(true);
    const service: IdentityServiceHarness = Object.assign(
      Object.create(LarkChannelService.prototype),
      {
        substituteModeStore: { list: () => [mode] },
        substituteTaskStore: { list: () => [], hasIdentityDeliveryMessage: () => false },
        groupMessageProcessorTaskStore: { list: () => [], hasIdentityDeliveryMessage: () => false },
        groupMessageProcessorStore: { list: () => [] },
        taskIdentityDirectory: async () => null,
        admitIdentitySubstitute,
        enqueueGroupMessageProcessorEvents: vi.fn().mockResolvedValue(false),
        personalQuestions: { consumeReply: vi.fn().mockResolvedValue(false) },
        commandIdentityTransport: { isEcho: vi.fn().mockReturnValue(false) },
        commandTasks: { store: { list: () => [] } },
        userIdentity: {
          store: {
            account: (accountId: string) =>
              accountId === user.accountId ? { id: user.accountId, userId: "1" } : null,
          },
          runtime: { requireConnection: () => ({ account: { userId: "1" } }) },
        },
        taskHistory: async () => [{ openId: "1", createTime: Date.now() - 1000 }],
      },
    );
    await service.observePersonalTaskMessage({
      accountId: "account",
      version: 1,
      source: "backfill",
      message: {
        messageId: "11",
        chatId: "10",
        fromId: "2",
        type: 4,
        chatType: 1,
        content: "question",
        createTime: Date.now() - (reason === "outside" ? 120 : 30) * 60000,
        position: 11,
        cid: "",
        atUserIds: [],
        atMe: false,
        rootId: "",
        parentId: "",
        threadId: "",
        raw: {},
      },
    });
    expect(admitIdentitySubstitute).not.toHaveBeenCalled();
  },
);

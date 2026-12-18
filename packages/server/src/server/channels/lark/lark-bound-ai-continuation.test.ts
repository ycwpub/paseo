import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const promptMocks = vi.hoisted(() => ({ sendPromptToAgent: vi.fn() }));

vi.mock("../../agent/agent-prompt.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../agent/agent-prompt.js")>();
  return { ...actual, sendPromptToAgent: promptMocks.sendPromptToAgent };
});

import { LarkChannelService } from "./lark-channel-service.js";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

const ACCOUNT = "personal-1";
const USER = "user-1";
const CHAT = "chat-1";
const ROOT = "root-1";
const AGENT = "agent-1";
const TASK = "task-1";

function aiMessage(content = "/ai 继续讨论"): LarkIncomingMessage {
  return {
    messageId: "msg-ai-1",
    chatId: CHAT,
    fromId: USER,
    type: 4,
    chatType: 1,
    content,
    createTime: Date.now(),
    position: 1,
    cid: "",
    atUserIds: [],
    atMe: false,
    rootId: ROOT,
    parentId: "",
    threadId: ROOT,
    raw: { fromType: 1, status: 1 },
  } as unknown as LarkIncomingMessage;
}

interface HarnessOptions {
  status?: string;
  delivery?: { requestId: string; status: string } | null;
  owner?: unknown;
  agentRecord?: unknown;
}

interface ContinuationInput {
  accountId: string;
  userId: string;
  message: LarkIncomingMessage;
}

interface HarnessService {
  handleBoundTopicAiContinuation(input: ContinuationInput): Promise<boolean>;
  handleBoundTopicAiContinuationEvent(event: { id: string; lifecycle?: string }): Promise<void>;
  reviewIdentityTask(
    kind: "substitute" | "group",
    taskId: string,
    decision: string,
  ): Promise<unknown>;
  boundTopicAiQueues: Map<string, unknown[]>;
  deliverIdentityTask: ReturnType<typeof vi.fn>;
  agentManager: { getLastAssistantMessage: ReturnType<typeof vi.fn> };
}

interface MutableSubstituteStore {
  get: ReturnType<typeof vi.fn>;
  updateIdentityDelivery?: ReturnType<typeof vi.fn>;
  markCompleted?: ReturnType<typeof vi.fn>;
}

function buildHarness(options: HarnessOptions = {}) {
  const task: Record<string, unknown> = {
    id: TASK,
    status: options.status ?? "completed",
    agentId: AGENT,
    chatId: CHAT,
    identity: {
      read: { type: "user", accountId: ACCOUNT },
      reply: { type: "user", accountId: ACCOUNT },
    },
    identityDelivery:
      options.delivery === null
        ? undefined
        : (options.delivery ?? {
            requestId: "req-old",
            chatId: CHAT,
            body: "上一轮回答",
            status: "sent",
          }),
  };
  const substituteStore: MutableSubstituteStore = { get: vi.fn(() => task) };
  const groupStore = { get: vi.fn(() => null) };
  const owner =
    options.owner === undefined
      ? {
          kind: "substitute" as const,
          taskId: TASK,
          accountId: ACCOUNT,
          chatId: CHAT,
          rootId: ROOT,
          messageId: "om-source",
        }
      : options.owner;
  const service = Object.assign(Object.create(LarkChannelService.prototype), {
    logger: pino({ level: "silent" }),
    relayPreparations: new Map<string, Promise<unknown>>(),
    boundTopicAiQueues: new Map<string, unknown[]>(),
    boundTopicAiContinuations: new Map<string, unknown>(),
    topicClaims: { topicOwner: vi.fn(() => owner) },
    initializeTaskTopicClaims: vi.fn(async () => undefined),
    substituteTaskStore: substituteStore,
    groupMessageProcessorTaskStore: groupStore,
    agentStorage: {
      get: vi.fn(async () =>
        options.agentRecord === null
          ? null
          : (options.agentRecord ?? { id: AGENT, workspaceId: "ws-1", labels: {} }),
      ),
    },
    assertIdentityTaskDelivery: vi.fn(),
    agentManager: {
      hasInFlightRun: vi.fn(() => false),
      getAgent: vi.fn(() => undefined),
      getPendingPermissions: vi.fn(() => []),
      getLastAssistantMessage: vi.fn().mockResolvedValue("新的回答"),
    },
    deliverIdentityTask: vi.fn(async () => undefined),
  }) as unknown as HarnessService;
  return { service, task, substituteStore };
}

describe("bound topic /ai continuation routing", () => {
  beforeEach(() => {
    promptMocks.sendPromptToAgent.mockReset();
  });

  it("continues in the bound agent and suppresses the custom command path", async () => {
    const { service } = buildHarness();
    promptMocks.sendPromptToAgent.mockResolvedValue(undefined);
    const handled = await service.handleBoundTopicAiContinuation({
      accountId: ACCOUNT,
      userId: USER,
      message: aiMessage(),
    });
    expect(handled).toBe(true);
    expect(promptMocks.sendPromptToAgent).toHaveBeenCalledTimes(1);
    expect(promptMocks.sendPromptToAgent.mock.calls[0]![0]).toMatchObject({
      agentId: AGENT,
      prompt: "继续讨论",
    });
  });

  it("returns false when the topic is not bound so custom /ai can run", async () => {
    const { service } = buildHarness({ owner: null });
    const handled = await service.handleBoundTopicAiContinuation({
      accountId: ACCOUNT,
      userId: USER,
      message: aiMessage(),
    });
    expect(handled).toBe(false);
    expect(promptMocks.sendPromptToAgent).not.toHaveBeenCalled();
  });

  it("falls back when the bound agent record is missing", async () => {
    const { service } = buildHarness({ agentRecord: null });
    const handled = await service.handleBoundTopicAiContinuation({
      accountId: ACCOUNT,
      userId: USER,
      message: aiMessage(),
    });
    expect(handled).toBe(false);
    expect(promptMocks.sendPromptToAgent).not.toHaveBeenCalled();
  });

  it("does not interrupt a task whose first round is still active", async () => {
    const { service } = buildHarness({ status: "running" });
    const handled = await service.handleBoundTopicAiContinuation({
      accountId: ACCOUNT,
      userId: USER,
      message: aiMessage(),
    });
    expect(handled).toBe(false);
    expect(promptMocks.sendPromptToAgent).not.toHaveBeenCalled();
  });

  it("ignores non-/ai messages", async () => {
    const { service } = buildHarness();
    const handled = await service.handleBoundTopicAiContinuation({
      accountId: ACCOUNT,
      userId: USER,
      message: aiMessage("你好"),
    });
    expect(handled).toBe(false);
    expect(promptMocks.sendPromptToAgent).not.toHaveBeenCalled();
  });

  it("defers attachment-bearing /ai to the custom command pipeline instead of dropping files", async () => {
    const { service } = buildHarness();
    const message = aiMessage("/ai 看这张图");
    message.raw = { fromType: 1, status: 1, imageKey: "img_v3_key" };
    const handled = await service.handleBoundTopicAiContinuation({
      accountId: ACCOUNT,
      userId: USER,
      message,
    });
    expect(handled).toBe(false);
    expect(promptMocks.sendPromptToAgent).not.toHaveBeenCalled();
  });

  it("processes a duplicated source event only once", async () => {
    const { service } = buildHarness();
    promptMocks.sendPromptToAgent.mockResolvedValue(undefined);
    const message = aiMessage("/ai 重复投递");
    message.messageId = "msg-dup-1";
    const first = service.handleBoundTopicAiContinuation({
      accountId: ACCOUNT,
      userId: USER,
      message,
    });
    // The second delivery arrives before the first await chain settles.
    const second = await service.handleBoundTopicAiContinuation({
      accountId: ACCOUNT,
      userId: USER,
      message,
    });
    expect(second).toBe(false);
    expect(await first).toBe(true);
    expect(promptMocks.sendPromptToAgent).toHaveBeenCalledTimes(1);
  });

  it("queues a follow-up while the previous answer is pending review and flushes on discard", async () => {
    const harness = buildHarness({
      delivery: { requestId: "req-review", status: "review" },
    });
    promptMocks.sendPromptToAgent.mockResolvedValue(undefined);
    const { service, task } = harness;

    const handled = await service.handleBoundTopicAiContinuation({
      accountId: ACCOUNT,
      userId: USER,
      message: aiMessage("/ai 第二条"),
    });
    expect(handled).toBe(true);
    expect(promptMocks.sendPromptToAgent).not.toHaveBeenCalled();
    expect(service.boundTopicAiQueues.get(AGENT)).toHaveLength(1);

    harness.substituteStore.updateIdentityDelivery = vi.fn(
      async (_id: string, delivery: unknown) => {
        task.identityDelivery = delivery;
        return task;
      },
    );
    harness.substituteStore.markCompleted = vi.fn(async () => task);

    await service.reviewIdentityTask("substitute", TASK, "discard");
    expect(promptMocks.sendPromptToAgent).toHaveBeenCalledTimes(1);
    expect(promptMocks.sendPromptToAgent.mock.calls[0]![0]).toMatchObject({
      agentId: AGENT,
      prompt: "第二条",
    });
  });

  it("serializes concurrent turns and delivers the completed round once", async () => {
    const { service } = buildHarness();
    let releaseFirst: () => void = () => undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    promptMocks.sendPromptToAgent.mockReturnValueOnce(firstGate).mockResolvedValue(undefined);
    service.agentManager.getLastAssistantMessage.mockResolvedValueOnce("上一轮回答");

    const firstMessage = aiMessage("/ai 第一条");
    firstMessage.messageId = "msg-first";
    const first = service.handleBoundTopicAiContinuation({
      accountId: ACCOUNT,
      userId: USER,
      message: firstMessage,
    });
    await vi.waitFor(() => expect(promptMocks.sendPromptToAgent).toHaveBeenCalledTimes(1));
    // Prompt admission resolves; the agent turn itself is still in flight (continuation entry kept).
    releaseFirst();
    await first;

    const secondMessage = aiMessage("/ai 第二条");
    secondMessage.messageId = "msg-second";
    const second = await service.handleBoundTopicAiContinuation({
      accountId: ACCOUNT,
      userId: USER,
      message: secondMessage,
    });
    expect(second).toBe(true);
    expect(promptMocks.sendPromptToAgent).toHaveBeenCalledTimes(1);
    expect(service.boundTopicAiQueues.get(AGENT)).toHaveLength(1);

    // Simulate the agent running then completing; the continuation event owns delivery and flushes.
    await service.handleBoundTopicAiContinuationEvent({ id: AGENT, lifecycle: "running" });
    await service.handleBoundTopicAiContinuationEvent({ id: AGENT, lifecycle: "idle" });

    expect(service.deliverIdentityTask).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(promptMocks.sendPromptToAgent).toHaveBeenCalledTimes(2));
    expect(promptMocks.sendPromptToAgent.mock.calls[1]![0]).toMatchObject({ prompt: "第二条" });
  }, 15000);
});

describe("continuation identity delivery slot guard", () => {
  const homes: string[] = [];
  const now = "2026-12-18T00:00:00.000Z";
  const identity = {
    read: { type: "user" as const, accountId: ACCOUNT },
    reply: { type: "user" as const, accountId: ACCOUNT },
    configUpdatedAt: now,
  };
  const delivery = (requestId: string, status: "sent" | "review" | "sending" | "discarded") => ({
    requestId,
    chatId: CHAT,
    body: "回答",
    status,
  });

  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  it("substitute store only lets a terminal slot start a new round", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-bound-ai-sub-"));
    homes.push(home);
    const store = await LarkSubstituteTaskStore.open(home);
    const task = await store.enqueue(
      {
        modeId: "mode",
        modeName: "模式",
        botId: "",
        source: "private_scan",
        chatId: CHAT,
        chatName: null,
        messageId: "om-1",
        senderOpenId: USER,
        senderName: null,
        content: "问题",
        rawMessage: { createTime: Date.now() },
        scheduledAt: null,
        identity,
      },
      now,
    );
    expect(
      await store.beginContinuationIdentityDelivery(task.id, delivery("r1", "sent")),
    ).not.toBeNull();
    // A terminal slot may be replaced by a new review round.
    expect(
      await store.beginContinuationIdentityDelivery(task.id, delivery("r2", "review")),
    ).not.toBeNull();
    // review/sending slots are locked.
    expect(
      await store.beginContinuationIdentityDelivery(task.id, delivery("r3", "sending")),
    ).toBeNull();
    expect(store.get(task.id)!.identityDelivery!.requestId).toBe("r2");
    // After the review is discarded, a new round can claim the slot.
    await store.updateIdentityDelivery(task.id, delivery("r2", "discarded"));
    expect(
      await store.beginContinuationIdentityDelivery(task.id, delivery("r4", "sent")),
    ).not.toBeNull();
    expect(store.get(task.id)!.identityDelivery!.requestId).toBe("r4");
  });

  it("group store applies the same terminal-slot guard", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-bound-ai-group-"));
    homes.push(home);
    const store = await LarkGroupMessageProcessorTaskStore.open(home);
    const task = await store.enqueue(
      {
        processorId: "processor",
        processorName: "处理器",
        botId: "",
        source: "listener",
        chatId: CHAT,
        chatName: null,
        messageId: "om-1",
        senderOpenId: USER,
        senderName: null,
        content: "问题",
        scheduledAt: null,
        identity,
      },
      now,
    );
    expect(
      await store.beginContinuationIdentityDelivery(task.id, delivery("r1", "sent")),
    ).not.toBeNull();
    expect(
      await store.beginContinuationIdentityDelivery(task.id, delivery("r2", "review")),
    ).not.toBeNull();
    expect(
      await store.beginContinuationIdentityDelivery(task.id, delivery("r3", "sent")),
    ).toBeNull();
    expect(store.get(task.id)!.identityDelivery!.requestId).toBe("r2");
  });
});

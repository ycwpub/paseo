import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { LarkCommandRuntime, type LarkCommandRuntimeOptions } from "./lark-command-runtime.js";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkChannelService } from "./lark-channel-service.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
const deferred = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};
const event = (id: string) => ({
  eventId: id,
  messageId: id,
  chatId: "chat",
  chatType: "p2p" as const,
  openId: "self",
  displayName: "Self",
  topicName: "",
  unionId: null,
  text: "request",
  rootMessageId: null,
  threadId: null,
  createTime: Date.now(),
});
async function harness(options: Partial<LarkCommandRuntimeOptions> = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-lifecycle-"));
  homes.push(home);
  const store = await LarkCommandStore.open(home);
  const run = vi.fn<LarkCommandRuntimeOptions["run"]>(async () => ({
    agentId: "agent",
    text: "answer",
  }));
  const reply = vi.fn<LarkCommandRuntimeOptions["reply"]>(async () => "sent");
  const cancel = vi.fn(async () => {});
  const runtime = new LarkCommandRuntime({
    store,
    run,
    reply,
    cancel,
    changed: () => {},
    validate: async () => {},
    ...options,
  });
  await runtime.initialize();
  const config = await runtime.create({
    botId: "bot",
    command: "c1",
    name: "Task",
    description: "",
    prompt: "",
    enabled: true,
    target: { kind: "workspace", cwd: home, projectId: "original", workspaceId: null },
  });
  return { runtime, config, store, run, reply, cancel };
}
test("credential revision isolates reusable sessions", async () => {
  let version = 1;
  const h = await harness({
    captureIdentity: (config) => ({
      read: { type: "bot", botId: config.botId! },
      reply: { type: "bot", botId: config.botId! },
      configUpdatedAt: "effective",
      readBotCredentialFingerprint: String(version),
      replyBotCredentialFingerprint: String(version),
    }),
  });
  await h.runtime.execute(h.config, event("one"));
  version++;
  await h.runtime.execute(h.config, event("two"));
  expect(h.run.mock.calls[1]?.[0].agentId).toBeNull();
});
test.each(["disable", "delete"])(
  "%s during async resolution prevents admission",
  async (operation) => {
    const gate = deferred();
    let wait = false;
    const h = await harness({
      resolveConfig: async (config) => {
        if (wait) await gate.promise;
        return config;
      },
    });
    wait = true;
    const work = h.runtime.execute(h.config, event("race"));
    await h.store.update(h.config.id, { enabled: false }, new Date().toISOString());
    if (operation === "delete") await h.store.delete(h.config.id);
    gate.release();
    await work;
    expect(h.store.listExecutions()).toEqual([]);
    expect(h.run).not.toHaveBeenCalled();
    expect(h.reply).not.toHaveBeenCalled();
  },
);
test("connection loss during capture is silently consumed without execution", async () => {
  const h = await harness({
    captureIdentity: () => {
      throw new Error("个人账号已断开");
    },
  });
  await expect(h.runtime.execute(h.config, event("lost"))).resolves.toBeUndefined();
  expect(h.store.listExecutions()).toEqual([]);
  expect(h.reply).not.toHaveBeenCalled();
});
test.each(["delete", "pause"])(
  "%s aborts unsent running output and protects original history",
  async (operation) => {
    const gate = deferred();
    const h = await harness();
    h.run.mockImplementation(async () => {
      await gate.promise;
      return { agentId: "agent", text: "late" };
    });
    const work = h.runtime.execute(h.config, event("running"));
    await vi.waitFor(() => expect(h.run).toHaveBeenCalledOnce());
    const execution = h.store.listExecutions()[0]!;
    if (operation === "delete") await h.runtime.delete(h.config.id);
    else
      await h.runtime.mutateExecutions("pause", {
        configId: h.config.id,
        executionIds: [execution.id],
      });
    gate.release();
    await work;
    expect(h.reply).not.toHaveBeenCalled();
    expect(h.store.getExecution(execution.id)).toMatchObject({
      status: operation === "delete" ? "cancelled" : "paused",
      configurationSnapshot: { target: { projectId: "original" } },
    });
  },
);
test("recovery cancels forged pending work and fences ambiguous send without model or resend", async () => {
  const h = await harness();
  const execution = await h.store.admitExecution(
    {
      configId: h.config.id,
      messageId: "forged",
      request: "request",
      attachments: [],
      chatId: "chat",
      senderOpenId: "other",
      senderName: null,
      chatName: null,
      rootId: null,
      threadId: null,
    },
    new Date().toISOString(),
    h.config,
  );
  await h.store.updateExecution(
    execution!.id,
    {
      status: "running",
      identityDelivery: { requestId: "cid", chatId: "chat", body: "answer", status: "sending" },
    },
    new Date().toISOString(),
  );
  await h.runtime.initialize();
  expect(h.store.getExecution(execution!.id)).toMatchObject({
    status: "cancelled",
    identityDelivery: { status: "unknown" },
  });
  expect(h.run).not.toHaveBeenCalled();
  expect(h.reply).not.toHaveBeenCalled();
});
test("command retention is frozen, Project-bound, and never falls back to mutable bot settings", () => {
  const owner = {
    paseoHome: "/tmp",
    store: {
      getBotRetentionSettings: vi.fn(() => ({
        id: "bot",
        target: { projectId: "project" },
        autoDeleteAgent: true,
        autoArchiveDays: 0,
      })),
    },
    substituteModeStore: { list: () => [] },
    groupMessageProcessorStore: { list: () => [] },
    substituteTaskStore: { listAgentMetadata: () => [] },
    groupMessageProcessorTaskStore: { listAgentMetadata: () => [] },
  };
  const record = {
    id: "agent",
    labels: {
      channel: "lark",
      "lark.botId": "bot",
      "lark.commandConfigId": "config",
      "lark.commandRetention": JSON.stringify({
        projectId: "project",
        autoArchiveAgent: true,
        autoDeleteAgent: false,
        autoArchiveDays: 3,
      }),
    },
  };
  const resolve = (projectId: string) =>
    LarkChannelService.prototype.resolveTaskRetentionPolicy.call(
      owner as never,
      record as never,
      projectId,
    );
  expect(resolve("project")).toMatchObject({ action: "archive", days: 3 });
  expect(resolve("other")).toBeNull();
  expect(owner.store.getBotRetentionSettings).not.toHaveBeenCalled();
  record.labels["lark.commandRetention"] = "invalid";
  expect(resolve("project")).toBeNull();
});
test("unsent and ambiguous command deliveries protect Agent from Project sweeps", () => {
  const owner = {
    userIdentity: { store: { protectedAgent: () => false } },
    commandTasks: {
      store: {
        listExecutions: () => [
          { agentId: "agent", status: "failed", identityDelivery: { status: "unknown" } },
        ],
      },
    },
    replyDeliveries: new Map(),
    pendingRelays: new Map(),
    pendingGroupMessageProcessorRelays: new Map(),
    relayPreparations: new Map(),
    queuedRelays: new Map(),
    substituteTaskStore: { listAgentMetadata: () => [] },
    groupMessageProcessorTaskStore: { listAgentMetadata: () => [] },
  };
  expect(
    LarkChannelService.prototype.isProjectAutoArchiveProtected.call(owner as never, "agent"),
  ).toBe(true);
});

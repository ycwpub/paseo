import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkCommandRuntime, type LarkCommandRunInput } from "./lark-command-runtime.js";
import type { LarkCommandConfigCreateInput } from "@getpaseo/protocol/channel/lark/command-types";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import * as privateFiles from "../../private-files.js";
import * as asyncStorage from "../async-storage.js";

const homes: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
const configInput: LarkCommandConfigCreateInput = {
  name: "Task",
  description: "Alert",
  command: "c1",
  enabled: true,
  botId: "bot",
  prompt: "Read only",
  target: {
    kind: "workspace",
    provider: "claude",
    model: "model",
    cwd: "/repo",
    workspaceId: null,
    projectId: "project",
  },
};
function event(
  id: string,
  changes: Partial<NormalizedLarkMessageEvent> = {},
): NormalizedLarkMessageEvent {
  return {
    eventId: `evt-${id}`,
    messageId: id,
    chatId: "chat",
    chatType: "group",
    rootMessageId: "root",
    threadId: "thread",
    openId: "human",
    unionId: null,
    displayName: "Human",
    topicName: "Alerts",
    text: id,
    createTime: Date.now(),
    ...changes,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function fixture(
  run?: (input: LarkCommandRunInput) => Promise<{ agentId: string; text: string }>,
) {
  const home = await mkdtemp(path.join(os.tmpdir(), "lark-command-runtime-"));
  homes.push(home);
  const store = await LarkCommandStore.open(home);
  const calls: LarkCommandRunInput[] = [];
  const reply = vi.fn(async () => "reply");
  const cancel = vi.fn(async () => {});
  const changed = vi.fn();
  const runtime = new LarkCommandRuntime({
    store,
    validate: async () => {},
    changed,
    reply,
    cancel,
    run: async (input) => {
      calls.push(input);
      const agentId = input.agentId ?? `agent-${calls.length}`;
      await input.onAgent(agentId);
      return run ? run(input) : { agentId, text: input.event.text };
    },
  });
  await runtime.initialize();
  const config = await runtime.create(configInput);
  return { home, store, runtime, config, calls, reply, cancel, changed };
}
test("review options override the admitted snapshot without forking the topic session", async () => {
  const h = await fixture();
  await h.runtime.execute(h.config, event("review-zero"), { kind: "mode", mode: 0 });
  expect(h.calls[0]!.execution.configurationSnapshot.target).toMatchObject({
    review: { enabled: true, mode: 0 },
  });
  await h.runtime.execute(h.config, event("review-follow"), { kind: "disable" });
  expect(h.calls[1]!.agentId).toBe("agent-1");
  expect(h.calls[1]!.execution.configurationSnapshot.target).toMatchObject({
    review: { enabled: false },
  });
  const configured = await h.runtime.update(h.config.id, {
    target: {
      ...configInput.target,
      review: { enabled: true, mode: 2, provider: "openai", model: "gpt-5" },
    },
  });
  await h.runtime.execute(configured!, event("review-off"), { kind: "disable" });
  expect(h.calls[2]!.execution.configurationSnapshot.target).toMatchObject({
    review: { enabled: false, mode: 2, provider: "openai", model: "gpt-5" },
  });
});

test("persists dedupe/result/agent, serializes topic reuse and isolates tasks/chats/targets", async () => {
  const h = await fixture();
  await Promise.all([
    h.runtime.execute(h.config, event("one")),
    h.runtime.execute(h.config, event("two")),
  ]);
  expect(h.calls.map((call) => call.agentId)).toEqual([null, "agent-1"]);
  await h.runtime.execute(h.config, event("one"));
  expect(h.calls).toHaveLength(2);
  expect(h.store.listExecutions().find((entry) => entry.messageId === "one")).toMatchObject({
    status: "completed",
    result: "one",
    agentId: "agent-1",
    replyMessageId: "reply",
    rootId: "root",
  });
  const other = await h.runtime.create({ ...configInput, command: "c2" });
  await h.runtime.execute(other, event("three"));
  await h.runtime.execute(h.config, event("four", { chatId: "other" }));
  const updated = await h.runtime.update(h.config.id, {
    target: { ...configInput.target, model: "new-model" },
  });
  await h.runtime.execute(updated!, event("five"));
  expect(h.calls.slice(2).map((call) => call.agentId)).toEqual([null, null, null]);
  expect((await LarkCommandStore.open(h.home)).listExecutions()).toEqual(h.store.listExecutions());
  expect(h.changed).toHaveBeenCalledTimes(3);
});
test("edits and disabling affect new admissions only; queued requests keep snapshots", async () => {
  const gate = deferred<{ agentId: string; text: string }>();
  const h = await fixture(async (input) =>
    input.event.messageId === "one"
      ? gate.promise
      : { agentId: input.agentId!, text: input.execution.configurationSnapshot.prompt },
  );
  const first = h.runtime.execute(h.config, event("one"));
  await vi.waitFor(() => expect(h.calls).toHaveLength(1));
  const second = h.runtime.execute(h.config, event("two"));
  await vi.waitFor(() => expect(h.store.listExecutions()).toHaveLength(2));
  await h.runtime.update(h.config.id, { prompt: "New prompt", enabled: false });
  gate.resolve({ agentId: "agent-1", text: "done" });
  await Promise.all([first, second]);
  expect(h.calls[1]!.execution.configurationSnapshot.prompt).toBe("Read only");
  expect(h.calls[1]!.agentId).toBe("agent-1");
});
test("edits during source claiming cannot replace an already admitted configuration snapshot", async () => {
  const h = await fixture();
  const gate = deferred<void>();
  const admit = h.store.admitExecution.bind(h.store);
  vi.spyOn(h.store, "admitExecution").mockImplementationOnce(async (...args) => {
    await gate.promise;
    return admit(...args);
  });
  const running = h.runtime.execute(h.config, event("claim-race"));
  await h.runtime.update(h.config.id, { prompt: "edited after admission" });
  gate.resolve();
  await running;
  expect(h.calls[0]!.execution.configurationSnapshot.prompt).toBe("Read only");
});
test("returning to a previous target starts a new configuration-version session", async () => {
  const h = await fixture();
  await h.runtime.execute(h.config, event("original"));
  await h.runtime.update(h.config.id, { target: { ...configInput.target, model: "other" } });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const restored = await h.runtime.update(h.config.id, { target: configInput.target });
  await h.runtime.execute(restored!, event("restored"));
  expect(h.calls[1]!.agentId).toBeNull();
});
test("a rejected persistence operation does not poison the next queued request", async () => {
  const h = await fixture();
  const gate = deferred<void>();
  vi.spyOn(h.store, "updateExecution")
    .mockImplementationOnce(async () => {
      await gate.promise;
      throw new Error("disk failed");
    })
    .mockRejectedValueOnce(new Error("disk failed again"));
  const broken = expect(h.runtime.execute(h.config, event("broken"))).rejects.toThrow(
    "disk failed again",
  );
  await vi.waitFor(() => expect(h.store.updateExecution).toHaveBeenCalledOnce());
  const next = h.runtime.execute(h.config, event("next"));
  const finished = Promise.allSettled([next]);
  await vi.waitFor(() => expect(h.store.listExecutions()).toHaveLength(2));
  gate.resolve();
  await broken;
  expect((await finished)[0]!.status).toBe("fulfilled");
  expect(h.calls.map((call) => call.event.messageId)).toEqual(["next"]);
  expect(h.store.listExecutions().find((entry) => entry.messageId === "next")?.status).toBe(
    "completed",
  );
});
test("topic round limits are isolated by task and topic", async () => {
  const { MAX_LARK_SUBSTITUTE_BOT_REPLIES } = await import("./lark-substitute-bot-loop-guard.js");
  const h = await fixture();
  for (let i = 0; i <= MAX_LARK_SUBSTITUTE_BOT_REPLIES; i++)
    await h.runtime.execute(h.config, event(`round-${i}`));
  expect(h.calls).toHaveLength(MAX_LARK_SUBSTITUTE_BOT_REPLIES);
  expect(h.store.listExecutions().some((entry) => entry.error?.includes("最大轮次"))).toBe(true);
  const other = await h.runtime.create({ ...configInput, command: "c2" });
  await h.runtime.execute(other, event("other-task"));
  await h.runtime.execute(h.config, event("other-topic", { rootMessageId: "other-root" }));
  expect(h.calls).toHaveLength(MAX_LARK_SUBSTITUTE_BOT_REPLIES + 2);
});
test("private commands share a task budget across message roots and target revisions", async () => {
  const h = await fixture();
  for (let i = 0; i < 10; i++)
    await h.runtime.execute(
      h.config,
      event(`private-${i}`, { chatType: "p2p", rootMessageId: null, threadId: null }),
    );
  const updated = await h.runtime.update(h.config.id, {
    target: { ...configInput.target, model: "new-model" },
  });
  for (let i = 10; i < 13; i++)
    await h.runtime.execute(
      updated!,
      event(`private-${i}`, {
        chatType: "p2p",
        rootMessageId: `root-${i}`,
        threadId: `thread-${i}`,
      }),
    );
  expect(h.calls).toHaveLength(10);
  expect(h.store.listExecutions().filter((entry) => entry.status === "failed")).toHaveLength(3);
  expect(h.store.listExecutions().filter((entry) => entry.status === "completed")).toHaveLength(10);
  const other = await h.runtime.create({ ...configInput, command: "c2" });
  await h.runtime.execute(other, event("other-private-task", { chatType: "p2p" }));
  await h.runtime.execute(
    updated!,
    event("other-private-chat", { chatType: "p2p", chatId: "other" }),
  );
  expect(h.calls).toHaveLength(12);
});
test("private commands serialize and reuse chat/task context while target versions stay isolated", async () => {
  const gate = deferred<{ agentId: string; text: string }>();
  const h = await fixture(async (input) =>
    input.event.messageId === "private-first"
      ? gate.promise
      : { agentId: input.agentId ?? "agent-new", text: "answer" },
  );
  const first = h.runtime.execute(
    h.config,
    event("private-first", { chatType: "p2p", rootMessageId: null, threadId: null }),
  );
  await vi.waitFor(() => expect(h.calls).toHaveLength(1));
  const second = h.runtime.execute(
    h.config,
    event("private-second", { chatType: "p2p", rootMessageId: null, threadId: null }),
  );
  await vi.waitFor(() => expect(h.store.listExecutions()).toHaveLength(2));
  const callsBeforeRelease = h.calls.length;
  gate.resolve({ agentId: "agent-1", text: "first answer" });
  await Promise.all([first, second]);
  expect(callsBeforeRelease).toBe(1);
  expect(h.calls.map((call) => call.agentId)).toEqual([null, "agent-1"]);
  const updated = await h.runtime.update(h.config.id, {
    target: { ...configInput.target, model: "new-model" },
  });
  await h.runtime.execute(updated!, event("new-target", { chatType: "p2p" }));
  expect(h.calls[2]!.agentId).toBeNull();
});

test("real private topics isolate Agent reuse from each other and ordinary chat", async () => {
  const h = await fixture();
  for (const [id, root] of [
    ["a", "10"],
    ["b", "20"],
    ["c", "10"],
    ["d", null],
  ] as const) {
    await h.runtime.execute(
      h.config,
      event(id, { chatType: "p2p", rootMessageId: root, threadId: root }),
    );
  }
  expect(h.calls.map((call) => call.agentId)).toEqual([null, null, "agent-1", null]);
});

test("independent private threads isolate reuse without root metadata", async () => {
  const h = await fixture();
  for (const [id, thread] of [
    ["a", "10"],
    ["b", "20"],
    ["c", "10"],
  ] as const) {
    await h.runtime.execute(
      h.config,
      event(id, { chatType: "p2p", rootMessageId: null, threadId: thread }),
    );
  }
  expect(h.calls.map((call) => call.agentId)).toEqual([null, null, "agent-1"]);
});

test("an Agent previously shared across private topics cannot donate its mixed context", async () => {
  const h = await fixture();
  await h.runtime.execute(
    h.config,
    event("a", { chatType: "p2p", rootMessageId: "10", threadId: "10" }),
  );
  await h.runtime.execute(
    h.config,
    event("b", { chatType: "p2p", rootMessageId: "20", threadId: "20" }),
  );
  const second = h.store.listExecutions().find((entry) => entry.messageId === "b")!;
  await h.store.updateExecution(second.id, { agentId: "agent-1" }, new Date().toISOString());
  await h.runtime.execute(
    h.config,
    event("c", { chatType: "p2p", rootMessageId: "10", threadId: "10" }),
  );
  expect(h.calls[2]!.agentId).toBeNull();
});
test.each(["pause", "delete", "config"] as const)(
  "%s cancels pending/inflight and blocks late output, preserving config-deletion history",
  async (operation) => {
    const gate = deferred<{ agentId: string; text: string }>();
    const h = await fixture(async () => gate.promise);
    const first = h.runtime.execute(h.config, event("one"));
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    const second = h.runtime.execute(h.config, event("two"));
    await vi.waitFor(() => expect(h.store.listExecutions()).toHaveLength(2));
    const ids = h.store.listExecutions().map((entry) => entry.id);
    if (operation === "config") await h.runtime.delete(h.config.id);
    else await h.runtime.mutateExecutions(operation, { configId: h.config.id, executionIds: ids });
    expect(h.calls[0]!.admission.signal.aborted).toBe(true);
    expect(h.cancel).toHaveBeenCalledWith("agent-1");
    gate.resolve({ agentId: "agent-1", text: "late" });
    await Promise.all([first, second]);
    expect(h.calls).toHaveLength(1);
    expect(h.reply).not.toHaveBeenCalled();
    expect(h.store.listExecutions().map((entry) => entry.status)).toEqual(
      operation === "delete"
        ? []
        : [
            operation === "config" ? "cancelled" : "paused",
            operation === "config" ? "cancelled" : "paused",
          ],
    );
    if (operation === "delete") {
      await h.runtime.execute(h.config, event("one"));
      expect(h.calls).toHaveLength(1);
    }
  },
);
test("failure is persisted and replied once, and never reuses a failed session", async () => {
  const h = await fixture(async () => {
    throw new Error("provider failed");
  });
  await h.runtime.execute(h.config, event("one"));
  expect(h.store.listExecutions()[0]).toMatchObject({
    status: "failed",
    error: "provider failed",
    agentId: "agent-1",
  });
  expect(h.reply).toHaveBeenCalledTimes(1);
  await h.runtime.execute(h.config, event("two"));
  expect(h.calls[1]!.agentId).toBeNull();
});
test.each(["config", "delete", "pause"] as const)(
  "%s mutation cancels an active failed job before its failure reply",
  async (operation) => {
    const h = await fixture(async () => {
      throw new Error("provider failed");
    });
    const failed = deferred<void>();
    const resume = deferred<void>();
    const update = h.store.updateExecution.bind(h.store);
    vi.spyOn(h.store, "updateExecution").mockImplementation(async (...args) => {
      const execution = await update(...args);
      if (args[1].status === "failed") {
        failed.resolve();
        await resume.promise;
      }
      return execution;
    });
    const running = h.runtime.execute(h.config, event("failure-race"));
    await failed.promise;
    expect(h.store.listExecutions()[0]!.status).toBe("failed");
    if (operation === "config") await h.runtime.delete(h.config.id);
    else
      await h.runtime.mutateExecutions(operation, {
        configId: h.config.id,
        executionIds: [h.calls[0]!.execution.id],
      });
    const aborted = h.calls[0]!.admission.signal.aborted;
    resume.resolve();
    await running;
    expect(aborted).toBe(true);
    expect(h.reply).not.toHaveBeenCalled();
    expect(h.cancel).toHaveBeenCalledWith("agent-1");
    expect(h.store.listExecutions().map((entry) => entry.status)).toEqual(
      { config: ["cancelled"], delete: [], pause: ["paused"] }[operation],
    );
  },
);
test("keeps the native result when delivery fails", async () => {
  const h = await fixture();
  h.reply.mockRejectedValue(new Error("delivery failed"));
  await h.runtime.execute(h.config, event("answer"));
  expect(h.store.listExecutions()[0]).toMatchObject({
    status: "failed",
    error: "delivery failed",
    result: "answer",
    agentId: "agent-1",
  });
});
test("long-running queued commands have no fixed 30-minute admission deadline", async () => {
  const gate = deferred<{ agentId: string; text: string }>();
  const h = await fixture(async () => gate.promise);
  vi.useFakeTimers();
  try {
    const first = h.runtime.execute(h.config, event("long-first"));
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    const second = h.runtime.execute(h.config, event("long-pending"));
    await vi.waitFor(() => expect(h.store.listExecutions()).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000 + 1);
    expect(
      h.store
        .listExecutions()
        .map((entry) => entry.status)
        .sort(),
    ).toEqual(["pending", "running"]);
    expect(h.reply).not.toHaveBeenCalled();
    gate.resolve({ agentId: "agent-1", text: "done" });
    await Promise.all([first, second]);
    expect(h.reply).toHaveBeenCalledTimes(2);
    expect(h.store.listExecutions().map((entry) => entry.status)).toEqual([
      "completed",
      "completed",
    ]);
  } finally {
    vi.useRealTimers();
  }
});
test("recovered running/pending records are cancelled rather than redispatched", async () => {
  const h = await fixture();
  await h.store.createExecution(
    {
      configId: h.config.id,
      messageId: "old",
      request: "old",
      attachments: [],
      chatId: "chat",
      chatName: null,
      rootId: "root",
      threadId: "thread",
      senderOpenId: "human",
      senderName: null,
    },
    new Date().toISOString(),
  );
  const next = new LarkCommandRuntime({
    store: await LarkCommandStore.open(h.home),
    validate: async () => {},
    changed: () => {},
    run: async () => {
      throw new Error("should not run");
    },
    cancel: async () => {},
    reply: h.reply,
  });
  await next.initialize();
  await next.execute(h.config, event("old"));
  expect(next.store.listExecutions()[0]!.status).toBe("cancelled");
});
test("deleting history does not erase durable source dedupe after restart", async () => {
  const h = await fixture();
  await h.runtime.execute(h.config, event("one"));
  await h.runtime.mutateExecutions("delete", {
    executionIds: h.store.listExecutions().map((entry) => entry.id),
  });
  const run = vi.fn(async () => ({ agentId: "unexpected", text: "unexpected" }));
  const next = new LarkCommandRuntime({
    store: await LarkCommandStore.open(h.home),
    validate: async () => {},
    changed: () => {},
    run,
    cancel: async () => {},
    reply: h.reply,
  });
  await next.initialize();
  await next.execute(h.config, event("one"));
  expect(run).not.toHaveBeenCalled();
  expect(next.store.listExecutions()).toEqual([]);
});

test.each(["before", "after"] as const)(
  "restart %s admission write never loses a claimed source",
  async (boundary) => {
    const h = await fixture();
    const writes: { executions: unknown[]; sources?: string[] }[] = [];
    const writeText = privateFiles.writePrivateFileAtomic;
    const writeBinary = asyncStorage.writePrivateBinaryAtomic;
    async function interrupt(file: string, data: string, write: () => Promise<void>) {
      if (!file.endsWith("lark-command-executions.json")) return write();
      writes.push(JSON.parse(data));
      if (boundary === "after") await write();
      throw new Error("simulated process crash");
    }
    vi.spyOn(privateFiles, "writePrivateFileAtomic").mockImplementation((file, data) =>
      interrupt(file, data, () => writeText(file, data)),
    );
    vi.spyOn(asyncStorage, "writePrivateBinaryAtomic").mockImplementation((file, data) =>
      interrupt(file, Buffer.from(data as Uint8Array).toString("utf8"), () =>
        writeBinary(file, data),
      ),
    );
    await expect(h.runtime.execute(h.config, event("crash"))).rejects.toThrow(
      "simulated process crash",
    );
    vi.restoreAllMocks();
    const run = vi.fn(async () => ({ agentId: "agent", text: "answer" }));
    const next = new LarkCommandRuntime({
      store: await LarkCommandStore.open(h.home),
      validate: async () => {},
      changed: () => {},
      run,
      cancel: async () => {},
      reply: h.reply,
    });
    await next.initialize();
    await next.execute(h.config, event("crash"));
    await next.execute(h.config, event("crash"));
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      sources: [JSON.stringify(["bot", "crash"])],
      executions: [expect.objectContaining({ status: "pending", messageId: "crash" })],
    });
    expect(next.store.listExecutions()).toHaveLength(1);
    expect(next.store.listExecutions()[0]?.status).toBe(
      boundary === "before" ? "completed" : "cancelled",
    );
    expect(run).toHaveBeenCalledTimes(boundary === "before" ? 1 : 0);
  },
);

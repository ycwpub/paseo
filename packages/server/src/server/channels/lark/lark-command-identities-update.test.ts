import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type {
  LarkCommandConfigCreateInput,
  LarkCommandConfigUpdateInput,
} from "@getpaseo/protocol/channel/lark/command-types";
import { LarkCommandRuntime, type LarkCommandRuntimeOptions } from "./lark-command-runtime.js";
import { commandIdentity } from "./lark-command-config.js";
import { LarkCommandStore } from "./lark-command-store.js";
import { commandQualityFixture } from "./lark-command-quality-fixture.js";

test("FR1 saved bot converts to a disabled offline user through service validation and persistence", async () => {
  const h = await commandQualityFixture();
  try {
    const original = await h.create("Keep the prompt");
    const account = await h.service.userIdentity.store.connect({
      account: { userId: "42", name: "Self" },
      credentials: {
        region: "feishu",
        userId: "42",
        cookies: { session: "isolated-test-session" },
        savedAt: 1,
        appKey: "test-key",
        csrfToken: "test-csrf",
        deviceId: "test-device",
        webAppId: "1",
      },
    });
    expect(() => h.service.userIdentity.runtime.requireConnection(account.id)).toThrow();
    const identity = { type: "user" as const, accountId: account.id };
    const updated = await h.service.commandTasks.update(original.id, {
      identity,
      enabled: false,
      targetMode: "custom",
      replyMode: "direct",
      answerEvaluationEnabled: false,
    });
    expect(updated).toMatchObject({
      id: original.id,
      identity,
      enabled: false,
      targetMode: "custom",
      target: original.target,
      replyMode: "direct",
      prompt: original.prompt,
      createdAt: original.createdAt,
    });
    expect(updated?.botId).toBeUndefined();
    const store = h.service.commandTasks.store;
    const persisted = store.get(original.id)!;
    expect(persisted.identity).toEqual(identity);
    expect(persisted.botId).toBeUndefined();
    expect(Date.parse(persisted.updatedAt)).toBeGreaterThan(Date.parse(original.updatedAt));
    const disk = JSON.parse(
      await readFile(path.join(h.home, "channels", "lark-command-tasks.json"), "utf8"),
    );
    expect(disk.configs).toEqual([persisted]);
    expect(disk.configs[0]).not.toHaveProperty("botId");
    expect((await LarkCommandStore.open(h.home)).get(original.id)).toEqual(persisted);
    expect(() => h.service.userIdentity.runtime.requireConnection(account.id)).toThrow();
    expect(store.listExecutions()).toEqual([]);
    expect(h.created).toEqual([]);
    expect(h.sends).toEqual([]);
  } finally {
    await h.close();
  }
});

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
const now = "2026-12-14T00:00:00.000Z";
const input: LarkCommandConfigCreateInput = {
  botId: "one",
  identity: { type: "bot", botId: "one" },
  command: "convert",
  name: "Saved task",
  description: "Keep description",
  prompt: "Keep prompt",
  enabled: false,
  targetMode: "custom",
  target: { kind: "workspace", cwd: "/repo", workspaceId: null, projectId: "project" },
  replyMode: "quote",
  replyMentionSender: false,
  autoArchiveAgent: true,
  autoDeleteAgent: false,
  autoArchiveDays: 3,
};
async function fixture(options: Partial<LarkCommandRuntimeOptions> = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-identities-update-"));
  const store = await LarkCommandStore.open(home);
  const validate = vi.fn<LarkCommandRuntimeOptions["validate"]>(async (config) => {
    commandIdentity(config);
  });
  const changed = vi.fn<LarkCommandRuntimeOptions["changed"]>();
  const run = vi.fn<LarkCommandRuntimeOptions["run"]>(async () => ({
    agentId: "agent",
    text: "answer",
  }));
  const cancel = vi.fn<LarkCommandRuntimeOptions["cancel"]>(async () => {});
  const reply = vi.fn<LarkCommandRuntimeOptions["reply"]>(async () => "sent");
  const runtime = new LarkCommandRuntime({
    store,
    validate,
    changed,
    run,
    cancel,
    reply,
    ...options,
  });
  cleanups.push(async () => {
    await runtime.stop();
    await rm(home, { recursive: true, force: true });
  });
  await runtime.initialize();
  return { home, store, runtime, validate, changed, run, cancel, reply };
}
type UpdatePath = "runtime" | "store";
function update(
  h: Awaited<ReturnType<typeof fixture>>,
  via: UpdatePath,
  id: string,
  changes: LarkCommandConfigUpdateInput,
) {
  return via === "runtime"
    ? h.runtime.update(id, changes)
    : h.store.update(id, changes, "2026-12-14T00:00:01.000Z");
}

test.each(["runtime", "store"] as const)(
  "FR1 legacy botId-only updates a canonical bot via %s",
  async (via) => {
    const h = await fixture();
    const original = await h.store.create(input, now);
    const updated = await update(h, via, original.id, { botId: "two" });
    expect(updated).toEqual({
      ...original,
      botId: "two",
      identity: { type: "bot", botId: "two" },
      updatedAt: updated!.updatedAt,
    });
    expect(h.store.get(original.id)).toEqual(updated);
    expect((await LarkCommandStore.open(h.home)).get(original.id)).toEqual(updated);
  },
);

test.each(["runtime", "store"] as const)(
  "FR1 coverage bot to user clears an explicitly undefined legacy field via %s",
  async (via) => {
    const h = await fixture();
    const original = await h.store.create(input, now);
    const identity = { type: "user" as const, accountId: "personal" };
    const updated = await update(h, via, original.id, { identity, botId: undefined });
    expect(updated).toEqual({
      ...original,
      identity,
      botId: undefined,
      updatedAt: updated!.updatedAt,
    });
    expect((await LarkCommandStore.open(h.home)).get(original.id)).toEqual(updated);
  },
);

test.each(["runtime", "store"] as const)(
  "FR1 coverage bot to bot preserves inherited mode and reply settings via %s",
  async (via) => {
    const h = await fixture();
    const original = await h.store.create({ ...input, targetMode: "inherit" }, now);
    const identity = { type: "bot" as const, botId: "two" };
    const updated = await update(h, via, original.id, { identity });
    expect(updated).toEqual({ ...original, identity, botId: "two", updatedAt: updated!.updatedAt });
    expect((await LarkCommandStore.open(h.home)).get(original.id)).toEqual(updated);
  },
);

test.each(["runtime", "store"] as const)(
  "FR1 coverage user to bot sets the new legacy bot field via %s",
  async (via) => {
    const h = await fixture();
    const original = await h.store.create(
      { ...input, botId: undefined, identity: { type: "user", accountId: "personal" } },
      now,
    );
    const identity = { type: "bot" as const, botId: "two" };
    const updated = await update(h, via, original.id, { identity });
    expect(updated).toEqual({ ...original, identity, botId: "two", updatedAt: updated!.updatedAt });
    expect((await LarkCommandStore.open(h.home)).get(original.id)).toEqual(updated);
  },
);

test.each(["runtime", "store"] as const)(
  "FR1 coverage identity transition rejects duplicate disabled user and bot commands via %s",
  async (via) => {
    const h = await fixture();
    const original = await h.store.create(input, now);
    const user = { type: "user" as const, accountId: "personal" };
    const bot = { type: "bot" as const, botId: "two" };
    await h.store.create({ ...input, botId: undefined, identity: user }, now);
    await h.store.create({ ...input, botId: "two", identity: bot }, now);
    const before = h.store.list();
    await expect(update(h, via, original.id, { identity: user })).rejects.toMatchObject({
      reason: "duplicate_command",
      message: "同一个人账号已存在 /convert 指令任务（停用任务也占用指令名）",
    });
    await expect(update(h, via, original.id, { identity: bot })).rejects.toMatchObject({
      reason: "duplicate_command",
      message: "同一机器人已存在 /convert 指令任务（停用任务也占用指令名）",
    });
    expect(h.store.list()).toEqual(before);
    expect((await LarkCommandStore.open(h.home)).list()).toEqual(before);
    expect(h.changed).not.toHaveBeenCalled();
  },
);

test.each(["runtime", "store"] as const)(
  "FR1 coverage explicit user or mismatched bot conflicts are rejected without writes via %s",
  async (via) => {
    const h = await fixture();
    const original = await h.store.create(input, now);
    const file = path.join(h.home, "channels", "lark-command-tasks.json");
    const before = await readFile(file, "utf8");
    await expect(
      update(h, via, original.id, {
        identity: { type: "user", accountId: "personal" },
        botId: "one",
      }),
    ).rejects.toThrow("指令任务身份与机器人不一致");
    await expect(
      update(h, via, original.id, { identity: { type: "bot", botId: "two" }, botId: "one" }),
    ).rejects.toThrow("指令任务身份与机器人不一致");
    expect(h.store.get(original.id)).toEqual(original);
    expect(await readFile(file, "utf8")).toBe(before);
    expect(h.changed).not.toHaveBeenCalled();
  },
);

test.each(["runtime", "store"] as const)(
  "FR1 coverage legacy botId-only records remain editable without adding identity via %s",
  async (via) => {
    const h = await fixture();
    const original = await h.store.create({ ...input, identity: undefined }, now);
    const updated = await update(h, via, original.id, { botId: "two" });
    expect(updated).toEqual({ ...original, botId: "two", updatedAt: updated!.updatedAt });
    expect(updated!.identity).toBeUndefined();
    expect(commandIdentity(updated!)).toEqual({ type: "bot", botId: "two" });
    expect((await LarkCommandStore.open(h.home)).get(original.id)).toEqual(updated);
  },
);

test.each(["runtime", "store"] as const)(
  "FR1 coverage unrelated partial updates ignore undefined identity fields via %s",
  async (via) => {
    const h = await fixture();
    const original = await h.store.create(input, now);
    const updated = await update(h, via, original.id, {
      name: "Renamed",
      identity: undefined,
      botId: undefined,
    });
    expect(updated).toEqual({ ...original, name: "Renamed", updatedAt: updated!.updatedAt });
    expect((await LarkCommandStore.open(h.home)).get(original.id)).toEqual(updated);
  },
);

test("FR1 coverage validation and changed notification agree with the persisted normalized identity", async () => {
  const h = await fixture();
  const original = await h.store.create(input, now);
  const updated = await h.runtime.update(original.id, {
    identity: { type: "user", accountId: "personal" },
  });
  expect(h.validate).toHaveBeenCalledExactlyOnceWith({ ...updated, updatedAt: original.updatedAt });
  expect(h.changed).toHaveBeenCalledExactlyOnceWith([updated]);
  expect(h.store.get(original.id)).toEqual(updated);
});

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test("FR1 coverage updating identity keeps running snapshots frozen and leaves cancellation to pause", async () => {
  const started = deferred();
  const finish = deferred();
  const h = await fixture({
    run: async ({ onAgent }) => {
      await onAgent("old-agent");
      started.release();
      await finish.promise;
      return { agentId: "old-agent", text: "late answer" };
    },
  });
  const original = await h.runtime.create({ ...input, enabled: true });
  const running = h.runtime.execute(original, {
    eventId: "message",
    messageId: "message",
    chatId: "chat",
    chatType: "p2p",
    openId: "self",
    unionId: null,
    displayName: "Self",
    topicName: "",
    text: "/convert request",
    rootMessageId: null,
    threadId: null,
    createTime: Date.parse(now),
  });
  try {
    await started.promise;
    const identity = { type: "user" as const, accountId: "personal" };
    await h.runtime.update(original.id, {
      identity,
      enabled: false,
      replyMode: "direct",
      target: { ...original.target, projectId: "new-project" },
    });
    const execution = h.store.listExecutions()[0]!;
    expect(execution.status).toBe("running");
    expect(execution.configurationSnapshot).toEqual(original);
    expect(h.store.listExecutions({ identity })).toEqual([]);
    expect(h.store.listExecutions({ botId: "one" })).toEqual([execution]);
    expect(h.cancel).not.toHaveBeenCalled();
    expect(
      await h.runtime.mutateExecutions("pause", {
        configId: original.id,
        executionIds: [execution.id],
      }),
    ).toEqual([execution.id]);
    finish.release();
    await running;
    expect(h.store.getExecution(execution.id)).toMatchObject({
      status: "paused",
      configurationSnapshot: original,
    });
    expect(h.cancel).toHaveBeenCalledWith("old-agent");
    expect(h.reply).not.toHaveBeenCalled();
    expect((await LarkCommandStore.open(h.home)).getExecution(execution.id)).toEqual(
      h.store.getExecution(execution.id),
    );
  } finally {
    finish.release();
    await running;
  }
});

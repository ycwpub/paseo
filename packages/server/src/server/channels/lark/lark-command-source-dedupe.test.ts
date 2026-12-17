import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type { LarkCommandConfigCreateInput } from "@getpaseo/protocol/channel/lark/command-types";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkCommandRuntime } from "./lark-command-runtime.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

const homes: string[] = [];
const now = "2026-12-17T00:00:00.000Z";
const configInput: LarkCommandConfigCreateInput = {
  name: "Task",
  description: "",
  command: "c1",
  botId: "one",
  enabled: true,
  target: { kind: "workspace", cwd: "/repo", workspaceId: null, projectId: "project" },
  prompt: "",
};
const source = {
  messageId: "message",
  request: "body",
  attachments: [],
  chatId: "chat",
  chatName: null,
  rootId: null,
  threadId: null,
  senderOpenId: "sender",
  senderName: null,
};

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function fixture() {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-source-dedupe-"));
  homes.push(home);
  return { home, store: await LarkCommandStore.open(home) };
}

test.each(["bot-message", "identity-config-message"] as const)(
  "retains a deleted bot task's %s claim across reload and other tasks",
  async (format) => {
    const { home, store } = await fixture();
    const config = await store.create(configInput, now);
    const other = await store.create({ ...configInput, command: "c2" }, now);
    const record = await store.admitExecution({ ...source, configId: config.id }, now, config);
    expect(record?.status).toBe("pending");
    await store.deleteExecutions({ executionIds: [record!.id] });
    await store.delete(config.id);
    const filePath = path.join(home, "channels", "lark-command-executions.json");
    const claim =
      format === "bot-message"
        ? JSON.stringify(["one", source.messageId])
        : JSON.stringify(["bot:one", config.id, source.messageId]);
    await writeFile(filePath, JSON.stringify({ version: 1, executions: [], sources: [claim] }));

    const reopened = await LarkCommandStore.open(home);
    expect(await reopened.admitExecution({ ...source, configId: other.id }, now, other)).toBeNull();
    expect(reopened.listExecutions()).toEqual([]);
    const anotherBot = await reopened.create({ ...configInput, botId: "two" }, now);
    expect(
      await reopened.admitExecution({ ...source, configId: anotherBot.id }, now, anotherBot),
    ).toMatchObject({ configId: anotherBot.id, messageId: source.messageId });
    expect(
      await reopened.admitExecution(
        { ...source, messageId: "new-message", configId: other.id },
        now,
        other,
      ),
    ).toMatchObject({ configId: other.id, messageId: "new-message" });
    const reloaded = await LarkCommandStore.open(home);
    expect(await reloaded.admitExecution({ ...source, configId: other.id }, now, other)).toBeNull();
    expect(JSON.parse(await readFile(filePath, "utf8")).executions).toHaveLength(2);
  },
);

test("legacy and explicit bot identities share one atomic source claim", async () => {
  const { home, store } = await fixture();
  const legacy = await store.create(configInput, now);
  const explicit = await store.create(
    { ...configInput, command: "c2", botId: undefined, identity: { type: "bot", botId: "one" } },
    now,
  );
  const records = await Promise.all([
    store.admitExecution({ ...source, configId: legacy.id }, now, legacy),
    store.admitExecution({ ...source, configId: explicit.id }, now, explicit),
  ]);
  expect(records[0]).toMatchObject({ configId: legacy.id, status: "pending" });
  expect(records[1]).toBeNull();
  const reopened = await LarkCommandStore.open(home);
  expect(reopened.listExecutions()).toEqual([records[0]]);
  expect(
    await reopened.admitExecution({ ...source, configId: explicit.id }, now, explicit),
  ).toBeNull();
});

test("personal commands retain task and account isolation without colliding with bots", async () => {
  const { home, store } = await fixture();
  const personalInput: LarkCommandConfigCreateInput = {
    ...configInput,
    botId: undefined,
    identity: { type: "user", accountId: "one" },
  };
  const first = await store.create(personalInput, now);
  const second = await store.create({ ...personalInput, command: "c2" }, now);
  const anotherAccount = await store.create(
    { ...personalInput, identity: { type: "user", accountId: "two" } },
    now,
  );
  const bot = await store.create(configInput, now);
  for (const config of [first, second, anotherAccount, bot]) {
    expect(
      await store.admitExecution({ ...source, configId: config.id }, now, config),
    ).toMatchObject({ configId: config.id, status: "pending" });
  }
  const reopened = await LarkCommandStore.open(home);
  expect(reopened.listExecutions()).toHaveLength(4);
  for (const config of [first, second, anotherAccount, bot]) {
    expect(
      await reopened.admitExecution({ ...source, configId: config.id }, now, config),
    ).toBeNull();
  }
});

test("runtime executes and replies once across bot tasks, deletion and restart", async () => {
  const { home, store } = await fixture();
  const calls: string[] = [];
  const replies: string[] = [];
  function runtimeFor(current: LarkCommandStore) {
    return new LarkCommandRuntime({
      store: current,
      validate: async () => {},
      changed: () => {},
      cancel: async () => {},
      run: async ({ execution, onAgent }) => {
        calls.push(execution.configId);
        await onAgent("agent");
        return { agentId: "agent", text: "answer" };
      },
      reply: async (execution) => {
        replies.push(execution.configId);
        return "reply";
      },
    });
  }
  const event: NormalizedLarkMessageEvent = {
    eventId: "event",
    messageId: source.messageId,
    chatId: source.chatId,
    chatType: "p2p",
    rootMessageId: null,
    threadId: null,
    openId: "sender",
    unionId: null,
    displayName: "Sender",
    topicName: "",
    text: "request",
    createTime: Date.parse(now),
  };
  const runtime = runtimeFor(store);
  await runtime.initialize();
  const first = await runtime.create(configInput);
  const second = await runtime.create({ ...configInput, command: "c2" });
  await runtime.execute(first, event);
  await runtime.execute(second, event);
  expect(calls).toEqual([first.id]);
  expect(replies).toEqual([first.id]);
  await runtime.mutateExecutions("delete", {
    executionIds: store.listExecutions().map((execution) => execution.id),
  });
  await runtime.delete(first.id);
  await runtime.stop();
  const reopened = await LarkCommandStore.open(home);
  const restarted = runtimeFor(reopened);
  await restarted.initialize();
  await restarted.execute(second, event);
  expect(calls).toEqual([first.id]);
  expect(replies).toEqual([first.id]);
  expect(reopened.listExecutions()).toEqual([]);
  await restarted.stop();
});

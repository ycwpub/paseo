import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import { z } from "zod";
import { writePrivateFileAtomic } from "../../private-files.js";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkCommandRuntime } from "./lark-command-runtime.js";
import { LarkCommandIdentityTransport } from "./lark-command-identity-transport.js";
import { handleLarkUserCommandIncoming } from "./lark-user-command-ingress.js";
import { LarkUserRuntime, type PersonalMessageObservation } from "./user-session/runtime.js";
import { LarkUserStore } from "./user-session/store.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

const startedAt = 1_800_000_000_000;
const login = {
  account: { userId: "123", name: "Self" },
  credentials: {
    userId: "123",
    region: "feishu" as const,
    cookies: {},
    savedAt: startedAt,
    deviceId: "device",
    appKey: "app",
    csrfToken: "csrf",
    webAppId: "web",
  },
};
function message(id: string, time: number): LarkIncomingMessage {
  return {
    messageId: id,
    chatId: "200",
    fromId: "123",
    type: 2,
    chatType: 1,
    content: "/c1 request",
    rootId: "",
    parentId: "",
    threadId: "",
    position: 1,
    cid: "",
    atUserIds: [],
    atMe: false,
    createTime: time,
    raw: { fromType: 1 },
  };
}
function protocol(messages: LarkIncomingMessage[]) {
  let callbacks!: Parameters<LarkProtocolClientLike["start"]>[0];
  let backfill: LarkIncomingMessage[] = [];
  const windows: number[] = [];
  const sent: string[] = [];
  const sentIds = new Set<string>();
  const client: LarkProtocolClientLike = {
    start: (input) => {
      callbacks = input;
    },
    stop: () => {},
    reconnect: () => {},
    sendText: async ({ text }) => {
      sent.push(text);
      const messageId = `reply-${sent.length}`;
      sentIds.add(messageId);
      return { messageId };
    },
    messagesByIds: async (ids) => [
      ...messages.filter((entry) => ids.includes(entry.messageId)),
      ...ids
        .filter((id) => sentIds.has(id))
        .map((messageId) => ({ messageId }) as LarkIncomingMessage),
    ],
    syncRecent: async (since, options) => {
      windows.push(since);
      const selected = backfill.filter((entry) => entry.createTime >= since);
      for (const entry of selected)
        await (options?.onMessage ?? ((value) => callbacks.onMessage(value, { backfill: true })))(
          entry,
        );
      return selected.length;
    },
  };
  return {
    client,
    windows,
    sent,
    backfill: (entries: LarkIncomingMessage[]) => {
      backfill = entries;
    },
    status: (state: "connected" | "reconnecting") => callbacks.onStatus({ state }),
    realtime: (entry: LarkIncomingMessage) => callbacks.onMessage(entry),
  };
}
function executionHarness(
  home: string,
  users: LarkUserStore,
  commands: LarkCommandStore,
  adapter: ReturnType<typeof protocol>,
  beforeAnswer: () => Promise<void> = async () => {},
) {
  const observed: PersonalMessageObservation[] = [];
  const modelCalls: string[] = [];
  const agents: string[] = [];
  const legacyCalls: string[] = [];
  const botReplies: string[] = [];
  const personal = new LarkUserRuntime({
    store: users,
    createClient: () => adapter.client,
    run: async (input) => {
      legacyCalls.push(input.task.id);
      return { agentId: "legacy", text: "unexpected" };
    },
  });
  const transport = new LarkCommandIdentityTransport({
    store: commands,
    users,
    personal,
    paseoHome: home,
    logger: pino({ level: "silent" }),
    botConfig: () => null,
    botSend: async (_botId, _event, text) => {
      botReplies.push(text);
      return "unexpected";
    },
  });
  const runtime = new LarkCommandRuntime({
    store: commands,
    validate: async () => {},
    changed: () => {},
    run: async (input) => {
      modelCalls.push(input.event.messageId);
      const agentId = `agent-${input.event.messageId}`;
      agents.push(agentId);
      await beforeAnswer();
      return { agentId, text: `answer-${input.event.messageId}` };
    },
    cancel: async () => {},
    captureIdentity: (config) => transport.capture(config),
    verifyIdentity: (execution) => transport.verify(execution),
    reply: (execution, event, text, admission) =>
      transport.reply(execution, event, text, admission),
  });
  personal.observeMessages(
    async (input) => {
      observed.push(input);
      if (input.commandEligible === false) return false;
      const account = users.account(input.accountId)!;
      return handleLarkUserCommandIncoming({
        accountId: account.id,
        userId: account.userId,
        message: input.message,
        configs: commands.list(),
        execute: (config, event) => runtime.execute(config, event),
        reply: (event, text) => transport.replyUsage(account.id, input.version, event, text),
      });
    },
    () => false,
  );
  return { personal, runtime, observed, modelCalls, agents, legacyCalls, botReplies };
}
async function configure(
  harness: ReturnType<typeof executionHarness>,
  home: string,
  accountId: string,
) {
  await harness.runtime.initialize();
  await harness.runtime.create({
    identity: { type: "user", accountId },
    command: "c1",
    name: "Task",
    description: "",
    prompt: "",
    enabled: true,
    target: { kind: "workspace", cwd: home, workspaceId: null, projectId: "project" },
  });
}

test("first history stays ineligible through stop/start and store reload with a nonzero cursor", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-history-restart-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(startedAt);
  const history = message("100", startedAt - 10_000);
  const duringConnection = message("101", startedAt + 500);
  const offline = message("102", startedAt + 1_500);
  const afterReload = message("103", startedAt + 3_500);
  const messages = [history, duringConnection, offline, afterReload];
  let harness: ReturnType<typeof executionHarness> | undefined;
  try {
    const users = new LarkUserStore(home);
    await users.initialize();
    const account = await users.connect(login);
    const commands = await LarkCommandStore.open(home);
    const adapter = protocol(messages);
    harness = executionHarness(home, users, commands, adapter);
    await configure(harness, home, account.id);
    await harness.personal.start();
    adapter.backfill([history]);
    vi.setSystemTime(startedAt + 1_000);
    adapter.status("connected");
    await harness.personal.drain();
    expect(users.cursor(account.id)).toBe(startedAt + 1_000);
    expect(
      harness.observed.map((entry) => [entry.message.messageId, entry.commandEligible]),
    ).toEqual([["100", false]]);
    expect(commands.listExecutions()).toEqual([]);
    expect(harness.modelCalls).toEqual([]);
    expect(harness.agents).toEqual([]);
    expect(adapter.sent).toEqual([]);
    await adapter.realtime(duringConnection);
    await adapter.realtime(duringConnection);
    expect(harness.modelCalls).toEqual(["101"]);

    await harness.personal.stop();
    vi.setSystemTime(startedAt + 2_000);
    await harness.personal.start();
    adapter.backfill([history, duringConnection, offline]);
    vi.setSystemTime(startedAt + 3_000);
    adapter.status("connected");
    await harness.personal.drain();
    await adapter.realtime(offline);
    expect(adapter.windows.at(-1)).toBe(startedAt + 1_000 - 30_000);
    expect(
      harness.observed
        .filter((entry) => entry.message.messageId === "100")
        .map((entry) => entry.commandEligible),
    ).toEqual([false, false]);
    expect(harness.modelCalls).toEqual(["101", "102"]);
    expect(harness.agents).toEqual(["agent-101", "agent-102"]);
    expect(adapter.sent).toEqual([
      "@123 【机器人代答】\n\nanswer-101",
      "@123 【机器人代答】\n\nanswer-102",
    ]);
    expect(
      commands
        .listExecutions()
        .map((entry) => entry.messageId)
        .sort(),
    ).toEqual(["101", "102"]);

    await harness.runtime.stop();
    await harness.personal.stop();
    const reloadedUsers = new LarkUserStore(home);
    await reloadedUsers.initialize();
    expect(reloadedUsers.cursor(account.id)).toBe(startedAt + 3_000);
    const reloadedCommands = await LarkCommandStore.open(home);
    const reloadedAdapter = protocol(messages);
    harness = executionHarness(home, reloadedUsers, reloadedCommands, reloadedAdapter);
    await harness.runtime.initialize();
    vi.setSystemTime(startedAt + 4_000);
    await harness.personal.start();
    reloadedAdapter.backfill(messages);
    vi.setSystemTime(startedAt + 5_000);
    reloadedAdapter.status("connected");
    await harness.personal.drain();
    await reloadedAdapter.realtime(afterReload);
    expect(reloadedAdapter.windows).toEqual([startedAt + 3_000 - 30_000]);
    expect(
      harness.observed.map((entry) => [entry.message.messageId, entry.commandEligible]),
    ).toEqual([
      ["100", false],
      ["101", true],
      ["102", true],
      ["103", true],
      ["103", true],
    ]);
    expect(harness.modelCalls).toEqual(["103"]);
    expect(harness.agents).toEqual(["agent-103"]);
    expect(reloadedAdapter.sent).toEqual(["@123 【机器人代答】\n\nanswer-103"]);
    expect(
      reloadedCommands
        .listExecutions()
        .map((entry) => entry.messageId)
        .sort(),
    ).toEqual(["101", "102", "103"]);
    expect(harness.legacyCalls).toEqual([]);
    expect(harness.botReplies).toEqual([]);
  } finally {
    await harness?.runtime.stop();
    await harness?.personal.stop();
    vi.useRealTimers();
    await rm(home, { recursive: true, force: true });
  }
});

test("legacy cursor without a history fence excludes overlap history but preserves downtime messages", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-history-legacy-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(startedAt);
  let harness: ReturnType<typeof executionHarness> | undefined;
  try {
    const originalUsers = new LarkUserStore(home);
    await originalUsers.initialize();
    const account = await originalUsers.connect(login);
    await originalUsers.setCursor(account.id, startedAt + 1_000, account.version);
    const persisted = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(await readFile(originalUsers.filePath, "utf8")));
    delete persisted.commandStartTimes;
    await writePrivateFileAtomic(originalUsers.filePath, JSON.stringify(persisted));
    const users = new LarkUserStore(home);
    await users.initialize();
    expect(users.cursor(account.id)).toBe(startedAt + 1_000);
    const history = message("100", startedAt - 10_000);
    const oldOverlap = message("101", startedAt + 500);
    const offline = message("102", startedAt + 1_500);
    const commands = await LarkCommandStore.open(home);
    const adapter = protocol([history, oldOverlap, offline]);
    harness = executionHarness(home, users, commands, adapter);
    await configure(harness, home, account.id);
    vi.setSystemTime(startedAt + 5_000);
    await harness.personal.start();
    adapter.backfill([history, oldOverlap, offline]);
    vi.setSystemTime(startedAt + 6_000);
    adapter.status("connected");
    await harness.personal.drain();
    await adapter.realtime(offline);
    expect(adapter.windows).toEqual([startedAt + 1_000 - 30_000]);
    expect(harness.modelCalls).toEqual(["102"]);
    expect(
      harness.observed.map((entry) => [entry.message.messageId, entry.commandEligible]),
    ).toEqual([
      ["100", false],
      ["101", false],
      ["102", true],
      ["102", true],
    ]);
    expect(harness.agents).toEqual(["agent-102"]);
    expect(adapter.sent).toEqual(["@123 【机器人代答】\n\nanswer-102"]);
    expect(commands.listExecutions().map((entry) => entry.messageId)).toEqual(["102"]);
    expect(harness.legacyCalls).toEqual([]);
    expect(harness.botReplies).toEqual([]);
  } finally {
    await harness?.runtime.stop();
    await harness?.personal.stop();
    vi.useRealTimers();
    await rm(home, { recursive: true, force: true });
  }
});

test("credential rollover fences old output and keeps slow-handshake and reconnect messages", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-history-version-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(startedAt);
  let harness: ReturnType<typeof executionHarness> | undefined;
  let release!: () => void;
  const answerReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const modelEntered = new Promise<void>((resolve) => {
    entered = resolve;
  });
  try {
    const users = new LarkUserStore(home);
    await users.initialize();
    const account = await users.connect(login);
    const old = message("100", startedAt + 1_000);
    const beforeNewConnection = message("101", startedAt + 1_500);
    const duringHandshake = message("102", startedAt + 3_000);
    const disconnected = message("103", startedAt + 63_000);
    const adapter = protocol([old, beforeNewConnection, duringHandshake, disconnected]);
    const commands = await LarkCommandStore.open(home);
    harness = executionHarness(home, users, commands, adapter, async () => {
      entered();
      await answerReady;
    });
    await configure(harness, home, account.id);
    await harness.personal.start();
    vi.setSystemTime(startedAt + 500);
    adapter.status("connected");
    await harness.personal.drain();
    const oldExecution = adapter.realtime(old);
    await modelEntered;
    vi.setSystemTime(startedAt + 2_000);
    const replacement = await users.connect(login);
    expect(replacement.version).toBe(account.version + 1);
    await harness.personal.refresh();
    release();
    await oldExecution;
    expect(adapter.sent).toEqual([]);
    expect(commands.listExecutions().map((entry) => entry.status)).toEqual(["cancelled"]);

    // The first handshake of this credential version lasts longer than the overlap.
    adapter.backfill([old, beforeNewConnection, duringHandshake]);
    vi.setSystemTime(startedAt + 62_000);
    adapter.status("connected");
    await harness.personal.drain();
    await adapter.realtime(duringHandshake);
    expect(adapter.windows.at(-1)).toBe(startedAt + 500 - 30_000);
    expect(harness.modelCalls).toEqual(["100", "102"]);
    expect(adapter.sent).toEqual(["@123 【机器人代答】\n\nanswer-102"]);
    expect(
      harness.observed.map((entry) => [entry.message.messageId, entry.commandEligible]),
    ).toEqual([
      ["100", true],
      ["100", false],
      ["101", false],
      ["102", true],
      ["102", true],
    ]);
    adapter.status("reconnecting");
    adapter.backfill([duringHandshake, disconnected]);
    vi.setSystemTime(startedAt + 64_000);
    adapter.status("connected");
    await harness.personal.drain();
    await adapter.realtime(disconnected);
    expect(harness.modelCalls).toEqual(["100", "102", "103"]);
    expect(adapter.sent).toEqual([
      "@123 【机器人代答】\n\nanswer-102",
      "@123 【机器人代答】\n\nanswer-103",
    ]);
    expect(
      commands
        .listExecutions()
        .toSorted((a, b) => a.messageId.localeCompare(b.messageId))
        .map((entry) => [entry.messageId, entry.status]),
    ).toEqual([
      ["100", "cancelled"],
      ["102", "completed"],
      ["103", "completed"],
    ]);
    expect(harness.legacyCalls).toEqual([]);
    expect(harness.botReplies).toEqual([]);
  } finally {
    release();
    await harness?.runtime.stop();
    await harness?.personal.stop();
    vi.useRealTimers();
    await rm(home, { recursive: true, force: true });
  }
});

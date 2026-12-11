import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import { WecomChannelStore } from "./wecom-channel-store.js";
import { WecomRuntime } from "./wecom-runtime.js";
import type { WecomExecutionPort } from "./wecom-execution-port.js";
import type { WecomMessage } from "./wecom-messages.js";
import type { WecomTransport } from "./wecom-transport.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function fixture() {
  const home = await mkdtemp(path.join(os.tmpdir(), "wecom-runtime-"));
  const store = new WecomChannelStore({ paseoHome: home, logger: pino({ level: "silent" }) });
  store.configure({
    botId: "bot",
    secret: "secret",
    enabled: true,
    ownerUserId: "owner",
    verifiedAt: 1,
    allowedUsers: ["owner", "member"],
    provider: "codex",
    modeId: "read-only",
    cwd: home,
  });
  let agent = 0;
  const execution = {
    validate: vi.fn<WecomExecutionPort["validate"]>(async (input) => input),
    create: vi.fn<WecomExecutionPort["create"]>(async () => `agent-${++agent}`),
    exists: vi.fn<WecomExecutionPort["exists"]>(async () => true),
    run: vi.fn<WecomExecutionPort["run"]>(async () => "answer"),
    respond: vi.fn<WecomExecutionPort["respond"]>(async () => {}),
  };
  const transport = {
    isConnected: true,
    reply: vi.fn(async () => {}),
    card: vi.fn(async () => {}),
    updateCard: vi.fn(async () => {}),
  } as unknown as WecomTransport;
  let current = true;
  const runtime = new WecomRuntime({
    paseoHome: home,
    store,
    execution,
    now: Date.now,
    isCurrent: () => current,
  });
  const send = (input: Partial<WecomMessage> = {}) =>
    runtime.message(
      {
        botId: "bot",
        userId: "owner",
        conversationId: "chat",
        chatType: "group",
        messageId: "first",
        requestId: "request",
        text: "first",
        pureText: true,
        ...input,
      },
      transport,
    );
  const state = async () =>
    JSON.parse(await readFile(path.join(home, "channels", "wecom", "runtime.json"), "utf8"));
  cleanups.push(async () => {
    runtime.stop();
    await runtime.flush();
    await rm(home, { recursive: true, force: true });
  });
  return {
    store,
    execution,
    transport,
    runtime,
    send,
    state,
    disconnect: () => {
      current = false;
    },
  };
}

it("queues ordinary same-chat messages across users, keeps other chats independent and claims duplicates once", async () => {
  const f = await fixture();
  const started = deferred();
  const release = deferred();
  f.execution.run.mockImplementation(async (_agent, text) => {
    if (text === "first") {
      started.resolve();
      await release.promise;
    }
    return "answer";
  });
  const first = f.send();
  await started.promise;
  const second = f.send({ messageId: "second", text: "second", userId: "member" });
  const duplicate = f.send({ messageId: "second", text: "duplicate", userId: "member" });
  try {
    await f.send({ messageId: "other", conversationId: "other", text: "other" });
    expect(f.execution.run.mock.calls.map((call) => call[1])).toEqual(["first", "other"]);
    expect((await f.state()).messages[JSON.stringify(["bot", "second"])]).toBeUndefined();
  } finally {
    release.resolve();
    await Promise.all([first, second, duplicate]);
  }
  expect(f.execution.run.mock.calls.map((call) => call[1])).toEqual(["first", "other", "second"]);
  expect(
    Object.values((await f.state()).messages).map((row) => (row as { state: string }).state),
  ).toEqual(["completed", "completed", "completed"]);
  await f.send({ messageId: "second", userId: "member" });
  expect(f.execution.run).toHaveBeenCalledTimes(3);
  expect(f.transport.reply).not.toHaveBeenCalledWith(
    expect.anything(),
    "WeCom conversation is busy.",
  );
});

it("continues the chat queue after a failed turn and reuses its binding", async () => {
  const f = await fixture();
  const started = deferred();
  const release = deferred();
  f.execution.run.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    throw new Error("failed");
  });
  const first = f.send();
  await started.promise;
  const second = f.send({ messageId: "second", text: "second" });
  release.resolve();
  await Promise.all([first, second]);
  expect(f.execution.run).toHaveBeenCalledTimes(2);
  expect(f.execution.create).toHaveBeenCalledOnce();
  const messages = (await f.state()).messages;
  expect(messages[JSON.stringify(["bot", "first"])].state).toBe("uncertain");
  expect(messages[JSON.stringify(["bot", "second"])].state).toBe("completed");
});

it.each(["allowlist", "owner", "bot", "disabled", "connection", "stop"])(
  "rechecks live %s authorization after waiting without claiming the queued message",
  async (change) => {
    const f = await fixture();
    const started = deferred();
    const release = deferred();
    f.execution.run.mockImplementation(async () => {
      started.resolve();
      await release.promise;
      return "answer";
    });
    const first = f.send();
    await started.promise;
    const second = f.send({ messageId: "second" });
    if (change === "allowlist") f.store.configure({ allowedUsers: [] });
    if (change === "owner") f.store.configure({ ownerUserId: undefined });
    if (change === "bot") f.store.configure({ botId: "new-bot", secret: "new-secret" });
    if (change === "disabled") f.store.configure({ enabled: false });
    if (change === "connection") f.disconnect();
    if (change === "stop") f.runtime.stop();
    release.resolve();
    await Promise.all([first, second]);
    expect(f.execution.run).toHaveBeenCalledTimes(1);
    expect((await f.state()).messages[JSON.stringify(["bot", "second"])]).toBeUndefined();
  },
);

it("rejects unauthorized same-chat messages immediately while an authorized turn waits", async () => {
  const f = await fixture();
  const started = deferred();
  const release = deferred();
  f.execution.run.mockImplementation(async () => {
    started.resolve();
    await release.promise;
    return "answer";
  });
  const first = f.send();
  await started.promise;
  try {
    await f.send({ messageId: "intruder", userId: "intruder" });
    expect(f.transport.reply).toHaveBeenCalledWith("request", "WeCom access denied.");
  } finally {
    release.resolve();
    await first;
  }
});

it("reads live bot execution configuration after waiting before creating the next user's agent", async () => {
  const f = await fixture();
  const started = deferred();
  const release = deferred();
  f.execution.run.mockImplementation(async (_agent, text) => {
    if (text === "first") {
      started.resolve();
      await release.promise;
    }
    return "answer";
  });
  const first = f.send();
  await started.promise;
  const second = f.send({ messageId: "second", text: "second", userId: "member" });
  f.store.configure({ model: "new-model", modeId: "ask" });
  release.resolve();
  await Promise.all([first, second]);
  expect(f.execution.create).toHaveBeenLastCalledWith(
    expect.objectContaining({ model: "new-model", modeId: "ask" }),
    expect.objectContaining({ userId: "member" }),
  );
});

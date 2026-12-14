import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkCommandRuntime } from "./lark-command-runtime.js";
import { LarkCommandIdentityTransport } from "./lark-command-identity-transport.js";
import { handleLarkUserCommandIncoming } from "./lark-user-command-ingress.js";
import { LarkUserRuntime, type PersonalMessageObservation } from "./user-session/runtime.js";
import { LarkUserStore } from "./user-session/store.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

test("first connection excludes pre-start slash history while connection and reconnect backfill deduplicate", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-spec-history-"));
  const startedAt = 1_800_000_000_000;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(startedAt);
  let personal: LarkUserRuntime | undefined;
  let runtime: LarkCommandRuntime | undefined;
  try {
    const users = new LarkUserStore(home);
    await users.initialize();
    const account = await users.connect({
      account: { userId: "123", name: "Self" },
      credentials: {
        userId: "123",
        region: "feishu",
        cookies: {},
        savedAt: startedAt,
        deviceId: "device",
        appKey: "app",
        csrfToken: "csrf",
        webAppId: "web",
      },
    });
    const message = (id: string, time: number): LarkIncomingMessage => ({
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
    });
    const history = message("100", startedAt - 10_000);
    const duringConnection = message("101", startedAt + 1_000);
    const afterReconnect = message("102", startedAt + 65_000);
    const messages = [history, duringConnection, afterReconnect];
    let callbacks!: Parameters<LarkProtocolClientLike["start"]>[0];
    let backfill = [history];
    const windows: number[] = [];
    const send = vi.fn<LarkProtocolClientLike["sendText"]>(async () => ({ messageId: "300" }));
    const client: LarkProtocolClientLike = {
      start: (input) => {
        callbacks = input;
      },
      stop: () => {},
      reconnect: () => {},
      sendText: send,
      messagesByIds: async (ids) => messages.filter((entry) => ids.includes(entry.messageId)),
      syncRecent: async (since, options) => {
        windows.push(since);
        for (const entry of backfill.filter((candidate) => candidate.createTime >= since)) {
          await (options?.onMessage ?? ((value) => callbacks.onMessage(value, { backfill: true })))(
            entry,
          );
        }
        return backfill.length;
      },
    };
    const legacyRun = vi.fn(async () => ({ agentId: "substitute", text: "unexpected" }));
    personal = new LarkUserRuntime({ store: users, createClient: () => client, run: legacyRun });
    const commands = await LarkCommandStore.open(home);
    const botSend = vi.fn(async () => "unexpected");
    const transport = new LarkCommandIdentityTransport({
      store: commands,
      users,
      personal,
      paseoHome: home,
      logger: pino({ level: "silent" }),
      botConfig: () => null,
      botSend,
    });
    const run = vi.fn(async () => ({ agentId: "command-agent", text: "answer" }));
    runtime = new LarkCommandRuntime({
      store: commands,
      validate: async () => {},
      changed: () => {},
      run,
      cancel: async () => {},
      captureIdentity: (config) => transport.capture(config),
      verifyIdentity: (execution) => transport.verify(execution),
      reply: (execution, event, text, admission) =>
        transport.reply(execution, event, text, admission),
    });
    await runtime.initialize();
    await runtime.create({
      identity: { type: "user", accountId: account.id },
      command: "c1",
      name: "Task",
      description: "",
      prompt: "",
      enabled: true,
      target: { kind: "workspace", cwd: home, workspaceId: null, projectId: "project" },
    });
    const observed: PersonalMessageObservation[] = [];
    const commandRuntime = runtime;
    personal.observeMessages(
      async (input) => {
        observed.push(input);
        if (input.commandEligible === false) return false;
        return handleLarkUserCommandIncoming({
          accountId: account.id,
          userId: account.userId,
          message: input.message,
          configs: commands.list(),
          execute: (config, event) => commandRuntime.execute(config, event),
          reply: (event, text) => transport.replyUsage(account.id, account.version, event, text),
        });
      },
      () => false,
    );
    await personal.start();
    callbacks.onStatus({ state: "connected" });
    await personal.drain();
    expect(observed.map((input) => input.message.messageId)).toEqual(["100"]);
    expect(commands.listExecutions()).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(legacyRun).not.toHaveBeenCalled();

    // A slow first handshake must not lose messages arriving more than 30 seconds before it ends.
    await personal.stop();
    await users.setCursor(account.id, 0, account.version);
    vi.setSystemTime(startedAt);
    await personal.start();
    backfill = [history, duringConnection];
    vi.setSystemTime(startedAt + 60_000);
    callbacks.onStatus({ state: "connected" });
    await personal.drain();
    await callbacks.onMessage(duringConnection);
    expect(run).toHaveBeenCalledTimes(1);
    expect(commands.listExecutions().map((entry) => entry.messageId)).toEqual(["101"]);
    expect(windows.at(-1)).toBe(startedAt - 30_000);

    vi.setSystemTime(startedAt + 120_000);
    backfill = [duringConnection, afterReconnect];
    callbacks.onStatus({ state: "reconnecting" });
    callbacks.onStatus({ state: "connected" });
    await personal.drain();
    await callbacks.onMessage(afterReconnect);
    expect(run).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(2);
    expect(
      commands
        .listExecutions()
        .map((entry) => entry.messageId)
        .sort(),
    ).toEqual(["101", "102"]);
    expect(commands.listExecutions().map((entry) => entry.agentId)).toEqual([
      "command-agent",
      "command-agent",
    ]);
    expect(botSend).not.toHaveBeenCalled();

    // Manual scans pass a mode ID and never reach the command observer.
    const beforeScan = observed.length;
    await personal.receive(
      account.id,
      account.version,
      message("103", startedAt + 119_000),
      "backfill",
      "manual-mode",
    );
    expect(observed).toHaveLength(beforeScan);
    expect(run).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    await runtime?.stop();
    await personal?.stop();
    vi.useRealTimers();
    await rm(home, { recursive: true, force: true });
  }
});

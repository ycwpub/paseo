import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import { WecomChannelStore } from "./wecom-channel-store.js";
import { WecomManagementStore } from "./wecom-management-store.js";
import { WecomAutomation } from "./wecom-automation.js";
import type { WecomMessage } from "./wecom-messages.js";
import type { WecomTransport } from "./wecom-transport.js";
import type { WecomAutomationTask } from "@getpaseo/protocol/messages";
import type { WecomExecutionPort } from "./wecom-execution-port.js";
import { createWecomPaseoExecution } from "./wecom-paseo-execution.js";
import { writePrivateFileAtomic } from "../../private-files.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
async function fixture(tasks: WecomAutomationTask[] = [task("one")]) {
  const home = await mkdtemp(path.join(os.tmpdir(), "wecom-automation-"));
  const state = new WecomManagementStore(home);
  await state.initialize();
  state.state.tasks = tasks;
  tasks.forEach((entry) => {
    state.state.revisions[entry.id] = "revision";
  });
  const store = new WecomChannelStore({ paseoHome: home, logger: pino({ level: "silent" }) });
  store.configure({
    botId: "bot",
    secret: "secret",
    enabled: true,
    ownerUserId: "user",
    verifiedAt: 1,
    allowedUsers: ["user"],
    provider: "codex",
    cwd: home,
    modeId: "ask",
    thinkingOptionId: "high",
  });
  let agent = 0;
  const execution = {
    validate: vi.fn<WecomExecutionPort["validate"]>(async (input) => input),
    create: vi.fn<WecomExecutionPort["create"]>(async () => `agent-${++agent}`),
    exists: vi.fn<WecomExecutionPort["exists"]>(async () => true),
    run: vi.fn<WecomExecutionPort["run"]>(async () => "answer"),
    respond: vi.fn<WecomExecutionPort["respond"]>(async () => {}),
  };
  const automation = new WecomAutomation({ home, state, execution });
  const reply = vi.fn<WecomTransport["reply"]>(async () => {});
  const card = vi.fn<WecomTransport["card"]>(async () => {});
  const transport = {
    isConnected: true,
    reply,
    card,
    updateCard: vi.fn(async () => {}),
  } as unknown as WecomTransport;
  cleanups.push(async () => {
    await automation.stop();
    await rm(home, { recursive: true, force: true });
  });
  const send = (input: Partial<WecomMessage> = {}, current = () => true) =>
    automation.message(
      "legacy",
      store,
      {
        botId: "bot",
        userId: "user",
        conversationId: "chat",
        chatType: "single",
        messageId: "message",
        requestId: "request",
        text: "hello",
        pureText: true,
        ...input,
      },
      transport,
      current,
    );
  return { home, state, store, execution, automation, transport, reply, card, send };
}
function task(id: string): WecomAutomationTask {
  return { id, botKey: "legacy", kind: "proxy", name: id, enabled: true, prompt: `prompt-${id}` };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
it("quality runtime retains the persisted Project diagnostic after archival", async () => {
  const f = await fixture();
  let archivedAt: number | null = null;
  const getProject = vi.fn().mockImplementation(async () => ({ rootPath: f.home, archivedAt }));
  const native = createWecomPaseoExecution({
    paseoHome: f.home,
    manager: {
      getAgent: vi.fn(),
      getPendingPermissions: vi.fn(),
      streamAgent: vi.fn(),
      cancelAgentRun: vi.fn(),
      respondToPermission: vi.fn(),
    },
    validateAgentConfiguration: vi.fn().mockResolvedValue([]),
    getProject,
    getStoredAgent: vi.fn(),
    ensureLoaded: vi.fn(),
    createAgent: vi.fn(),
  });
  f.store.configure({ projectId: "project" });
  await native.validate(f.store.getConfig()!);
  archivedAt = Date.now();
  f.execution.validate.mockImplementation(native.validate);
  await f.send();
  expect(getProject).toHaveBeenLastCalledWith("project");
  expect(f.reply).toHaveBeenCalledWith("request", "WeCom task failed.");
  expect(f.state.state.logs[0]).toMatchObject({
    status: "failed",
    error: "wecom_project_not_found",
    agentId: null,
  });
  const restored = new WecomManagementStore(f.home);
  await restored.initialize();
  expect(restored.state.logs[0]).toMatchObject({
    status: "failed",
    error: "wecom_project_not_found",
  });
  expect(f.execution.create).not.toHaveBeenCalled();
  expect(f.execution.run).not.toHaveBeenCalled();
});

it("quality runtime keeps sanitized failures rather than the generic reply", async () => {
  const f = await fixture();
  f.execution.run.mockRejectedValue(new Error("upstream failed with secret"));
  await f.send();
  expect(f.reply).toHaveBeenCalledWith("request", "WeCom task failed.");
  expect(f.state.state.logs[0]).toMatchObject({ status: "failed", error: "wecom_task_failed" });
  const restored = new WecomManagementStore(f.home);
  await restored.initialize();
  expect(restored.state.logs[0]!.error).toBe("wecom_task_failed");
  expect(JSON.stringify(restored.state.logs)).not.toContain("secret");
});

it("quality runtime records a generic failure when the message limit has no prior diagnostic", async () => {
  const f = await fixture();
  const file = path.join(
    f.home,
    "task-runtimes",
    "one",
    "revision",
    "channels",
    "wecom",
    "runtime.json",
  );
  await writePrivateFileAtomic(
    file,
    JSON.stringify({
      version: 1,
      bindings: {},
      permissions: {},
      messages: Object.fromEntries(
        Array.from({ length: 5000 }, (_, id) => [
          JSON.stringify(["bot", String(id)]),
          { at: Date.now(), state: "completed" },
        ]),
      ),
    }),
  );
  await f.send();
  expect(f.reply).toHaveBeenCalledWith("request", "WeCom message limit reached.");
  expect(f.state.state.logs[0]).toMatchObject({
    status: "failed",
    error: "WeCom message limit reached.",
    agentId: null,
  });
  expect(f.execution.create).not.toHaveBeenCalled();
  expect(f.execution.run).not.toHaveBeenCalled();
});

it("queues same-chat callbacks without consuming dedup and runs other chats independently", async () => {
  const f = await fixture();
  const started = deferred();
  const release = deferred();
  f.execution.run.mockImplementation(async (_agent, text) => {
    if (text.endsWith("first")) {
      started.resolve();
      await release.promise;
    }
    return "answer";
  });
  const first = f.send({ messageId: "first", text: "first" });
  await started.promise;
  const second = f.send({ messageId: "second", text: "second" });
  const duplicate = f.send({ messageId: "second", text: "second" });
  try {
    await f.send({ messageId: "other", conversationId: "other", text: "other" });
    expect(f.state.state.logs.map((log) => [log.messageId, log.status])).toEqual([
      ["first", "running"],
      ["other", "completed"],
    ]);
  } finally {
    release.resolve();
    await Promise.all([first, second, duplicate]);
  }
  expect(f.execution.run.mock.calls.map((call) => call[1].split("\n").at(-1))).toEqual([
    "first",
    "other",
    "second",
  ]);
  expect(f.state.state.logs.map((log) => log.status)).toEqual([
    "completed",
    "completed",
    "completed",
  ]);
});
it("runs every matching task serially, deduplicates and records native agent bindings", async () => {
  const f = await fixture([task("one"), task("two")]);
  await f.send();
  await f.send();
  expect(f.execution.run).toHaveBeenCalledTimes(2);
  expect(f.execution.run.mock.calls.map((call) => call[1])).toEqual([
    expect.stringContaining("prompt-one"),
    expect.stringContaining("prompt-two"),
  ]);
  expect(f.state.state.logs.map((log) => [log.status, log.agentId])).toEqual([
    ["completed", "agent-1"],
    ["completed", "agent-2"],
  ]);
  expect(f.execution.validate).toHaveBeenCalledWith(
    expect.objectContaining({ modeId: "ask", thinkingOptionId: "high" }),
  );
});
it.each(["edited", "disabled", "deleted"])(
  "fences a later task %s while an earlier task is awaiting execution",
  async (change) => {
    const f = await fixture([task("one"), task("two")]);
    const started = deferred();
    const release = deferred();
    f.execution.run.mockImplementation(async () => {
      started.resolve();
      await release.promise;
      return "answer";
    });
    const running = f.send();
    await started.promise;
    f.automation.invalidate("two");
    f.state.state.tasks =
      change === "deleted"
        ? [task("one")]
        : [task("one"), { ...task("two"), prompt: "new-prompt", enabled: change !== "disabled" }];
    f.state.state.revisions.two = "new-revision";
    release.resolve();
    await running;
    expect(f.execution.run).toHaveBeenCalledTimes(1);
    expect(f.state.state.logs[1]).toMatchObject({
      taskId: "two",
      status: "cancelled",
      error: "wecom_task_changed",
      agentId: null,
    });
    f.state.state.tasks = [task("one"), { ...task("two"), prompt: "new-prompt" }];
    await f.send({ messageId: "next" });
    expect(f.execution.run.mock.calls[2]![1]).toContain("new-prompt");
    expect(f.state.state.logs.at(-1)).toMatchObject({ taskId: "two", status: "completed" });
  },
);
it("rechecks the bot allowlist after a queued callback waits", async () => {
  const f = await fixture();
  const started = deferred();
  const release = deferred();
  f.execution.run.mockImplementation(async () => {
    started.resolve();
    await release.promise;
    return "answer";
  });
  const running = f.send();
  await started.promise;
  const queued = f.send({ messageId: "queued" });
  f.store.configure({ allowedUsers: [] });
  release.resolve();
  await Promise.all([running, queued]);
  expect(f.execution.run).toHaveBeenCalledTimes(1);
  expect(f.state.state.logs).toHaveLength(1);
});
it("does not fall through to ordinary execution when a queued task is deleted", async () => {
  const f = await fixture();
  const started = deferred();
  const release = deferred();
  f.execution.run.mockImplementation(async () => {
    started.resolve();
    await release.promise;
    return "answer";
  });
  const running = f.send();
  await started.promise;
  const queued = f.send({ messageId: "queued" });
  f.automation.invalidate("one");
  f.state.state.tasks = [];
  delete f.state.state.revisions.one;
  release.resolve();
  await running;
  expect(await queued).toBe(true);
  expect(f.execution.run).toHaveBeenCalledTimes(1);
});
it.each([
  { modeId: "full-access" },
  { modeId: "unknown" },
  { provider: "claude", modeId: "read-only" },
  { provider: "claude", modeId: "" },
])(
  "rejects persisted task permission overrides before rule or task execution: %j",
  async (override) => {
    const row = { ...task("ceiling"), ...override };
    row.whitelist = {
      id: "root",
      type: "leaf",
      scope: "message",
      rule: { id: "ai", type: "ai", description: "match" },
    };
    const f = await fixture([row]);
    f.store.configure({ modeId: "read-only" });
    await f.state.save();
    const restored = new WecomManagementStore(f.home);
    await restored.initialize();
    const automation = new WecomAutomation({
      home: f.home,
      state: restored,
      execution: f.execution,
    });
    try {
      await automation.message(
        "legacy",
        f.store,
        {
          botId: "bot",
          userId: "user",
          conversationId: "chat",
          chatType: "single",
          messageId: "persisted",
          requestId: "request",
          text: "hello",
          pureText: true,
        },
        f.transport,
        () => true,
      );
      expect(f.execution.validate).not.toHaveBeenCalled();
      expect(f.execution.create).not.toHaveBeenCalled();
      expect(f.execution.run).not.toHaveBeenCalled();
      expect(restored.state.logs[0]).toMatchObject({
        status: "failed",
        agentId: null,
        error: expect.stringMatching(/Task permissions must inherit.*edit the bot/),
      });
    } finally {
      await automation.stop();
    }
  },
);

it("rechecks task permission overrides against the live bot even with a cached agent", async () => {
  const f = await fixture([{ ...task("ceiling"), modeId: "ask" }]);
  await f.send();
  f.store.configure({ modeId: "read-only" });
  await f.send({ messageId: "restricted" });
  expect(f.execution.run).toHaveBeenCalledTimes(1);
  expect(f.state.state.logs.at(-1)).toMatchObject({ status: "failed", agentId: null });
});

it("does not let an allow-all task bypass the bot user ceiling", async () => {
  const f = await fixture();
  await f.send({ userId: "intruder" });
  expect(f.execution.create).not.toHaveBeenCalled();
  expect(f.reply).not.toHaveBeenCalled();
});
it("evaluates actual Python against the callback and fails closed on non-boolean", async () => {
  const row = task("python");
  row.whitelist = {
    id: "root",
    type: "and",
    children: [
      {
        id: "python",
        type: "leaf",
        scope: "message",
        rule: {
          id: "rule",
          type: "python",
          script: "result = message['marker'] == 7 and value == 'hello'",
        },
      },
    ],
  };
  const f = await fixture([row]);
  await f.send({ rawMessage: { marker: 7 } });
  expect(f.state.state.logs[0]!.status).toBe("completed");
  await f.send({ messageId: "no", rawMessage: { marker: 8 } });
  expect(f.state.state.logs[1]!.status).toBe("skipped");
  row.whitelist = {
    id: "invalid",
    type: "leaf",
    scope: "message",
    rule: { id: "bad", type: "python", script: "result = 'true'" },
  };
  await f.send({ messageId: "invalid" });
  expect(f.state.state.logs[2]!.status).toBe("failed");
  expect(f.state.state.logs[2]!.error).toBe(
    "wecom_rule_non_boolean: node=invalid; reason=Python rule must assign a bool to result",
  );
  expect(f.execution.run).toHaveBeenCalledTimes(1);
});
it.each([
  {
    type: "python" as const,
    script: "raise ValueError(message['secret'])",
    reason: "Python ValueError",
    code: "wecom_rule_python_failed",
  },
  {
    type: "python" as const,
    script: "while True: pass",
    reason: "Python rule timed out or terminated",
    code: "wecom_rule_python_timeout",
  },
  {
    type: "ai" as const,
    description: "check",
    reason: "AI rule must return true or false",
    code: "wecom_rule_non_boolean",
  },
])(
  "retains sanitized actionable rule diagnostics: $code $reason",
  async ({ type, reason, code, ...rule }) => {
    const row = task("diagnostic");
    row.whitelist = {
      id: "root",
      type: "and",
      children: [
        {
          id: "secret-leaf",
          type: "leaf",
          scope: "message",
          rule:
            type === "ai"
              ? { id: "rule", type, description: rule.description! }
              : { id: "rule", type, script: rule.script! },
        },
      ],
    };
    const f = await fixture([row]);
    f.execution.run.mockResolvedValue("secret");
    await f.send({ rawMessage: { secret: "secret" } });
    expect(f.state.state.logs[0]).toMatchObject({
      status: "failed",
      agentId: null,
      error: `${code}: node=redacted-leaf; reason=${reason}`,
    });
    expect(f.reply).not.toHaveBeenCalled();
    expect(
      f.execution.run.mock.calls.every((call) => call[1].startsWith("Evaluate this rule")),
    ).toBe(true);
  },
);
it("a blocked approval does not block another conversation and disabling revokes its card", async () => {
  const f = await fixture();
  let blocked!: () => void;
  const started = new Promise<void>((resolve) => {
    blocked = resolve;
  });
  f.execution.run.mockImplementation(async (agent, text, permission, signal) => {
    if (text.includes("block")) {
      await permission({ id: "permission", description: "approve" });
      blocked();
      await new Promise<void>((resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }),
      );
    }
    return "answer";
  });
  const running = f.send({ text: "block" });
  await started;
  await f.send({ messageId: "other", conversationId: "other" });
  expect(f.reply).toHaveBeenCalledWith("request", "answer");
  const sent = f.card.mock.calls[0]![1] as { task_id: string; button_list: Array<{ key: string }> };
  f.automation.invalidate("one");
  f.state.state.tasks[0]!.enabled = false;
  await running;
  await f.automation.card(
    {
      botId: "bot",
      userId: "user",
      conversationId: "chat",
      chatType: "single",
      messageId: "card",
      requestId: "card-request",
      taskId: sent.task_id,
      eventKey: sent.button_list[0].key,
      receivedAt: Date.now(),
    },
    f.transport,
  );
  expect(f.execution.respond).not.toHaveBeenCalled();
  expect(f.state.state.logs.find((log) => log.messageId === "message")!.status).toBe("cancelled");
});
it("reuses bindings on a new live connection rather than retaining a closed connection predicate", async () => {
  const f = await fixture();
  let current = true;
  await f.send({}, () => current);
  current = false;
  await f.send({ messageId: "new" }, () => true);
  expect(f.execution.run).toHaveBeenCalledTimes(2);
  expect(f.state.state.logs[1]!.status).toBe("completed");
});

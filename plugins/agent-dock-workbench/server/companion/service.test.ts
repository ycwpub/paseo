import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createPaseoApi, DaemonClient, type PaseoAgent } from "@getpaseo/client";
import { CompanionService } from "./service.js";
import { defaultLifecycleConfig } from "../../shared/companion.js";
import type {
  PluginServerContext,
  PluginSessionOpenRequest,
  AgentToolContext,
} from "@getpaseo/plugin/server";
import { contributeCompanion } from "./index.js";
import { fixture } from "./fixtures.js";

test("adopts real agents, persists nickname and protects the main from companion archive", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  await f.service.command({ type: "main.rename", name: "协调员" });
  await expect(f.service.command({ type: "agent.archive", agentId: "main" })).rejects.toThrow(
    "主 Agent",
  );
  expect(f.handle("main").archive).not.toHaveBeenCalled();
  const restored = new CompanionService({ file: f.file, paseo: f.paseo });
  expect((await restored.snapshot()).companions[0]).toMatchObject({
    agentId: "main",
    name: "协调员",
    generation: 1,
    state: "active",
  });
  expect(JSON.parse(await readFile(f.file, "utf8")).mainAgentId).toBe("main");
  expect(await f.service.coordinatorContext()).toContain("用户停止后必须经用户明确同意");
});

test("explicit takeover moves released work without resuming stopped tasks or sending drafts", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "old", name: "Old" });
  await f.service.command({
    type: "task.plan",
    title: "Stopped",
    notes: "",
    doneWhen: ["Check"],
    inheritCwd: false,
  });
  const task = (await f.service.snapshot()).tasks[0];
  await f.service.pauseTask(task.id, "User stopped");
  await f.service.command({
    type: "watch.create",
    name: "Watch",
    command: "exit 1",
    cwd: f.directory,
    mode: "repeat",
    intervalSeconds: 60,
    timeoutSeconds: 1,
    cooldownSeconds: 0,
    confirmed: true,
  });
  await f.service.command({
    type: "draft.create",
    channel: "agent_message",
    target: "old",
    body: "Unsent",
  });
  await f.service.command({ type: "chat.open", title: "Chat", text: "Hello", inheritCwd: false });
  await f.service.command({ type: "main.release", confirmed: true });
  await f.service.command({ type: "main.adopt", agentId: "new", name: "New" });
  const command = { type: "main.takeover" as const, fromAgentId: "old", confirmed: true };
  await expect(f.service.command(command, "agent")).rejects.toThrow();
  await expect(f.service.command({ ...command, confirmed: false })).rejects.toThrow();
  const before = f.calls.length;
  const state = await f.service.command(command);
  for (const list of [state.tasks, state.watches, state.drafts, state.sideChats])
    expect(list.every((item) => item.ownerAgentId === "new")).toBe(true);
  expect(state.tasks[0]).toMatchObject({ state: "needs_user", pausedAt: expect.any(String) });
  expect(state.drafts[0]).toMatchObject({ state: "pending", target: "old" });
  expect(f.calls).toHaveLength(before);
  expect(state.takeovers[0].items).toHaveLength(4);
  await f.service.command(command);
  expect(
    (await new CompanionService({ file: f.file, paseo: f.paseo }).snapshot()).takeovers,
  ).toHaveLength(1);
});

async function sentTask(f: Awaited<ReturnType<typeof fixture>>) {
  await f.service.command({ type: "main.adopt", agentId: "main", name: "Main" });
  const plan = await f.service.command({
    type: "task.plan",
    title: "Recover",
    notes: "",
    doneWhen: ["Evidence"],
    inheritCwd: false,
  });
  return (await f.service.command({ type: "task.start", taskId: plan.tasks[0].id, consent: false }))
    .tasks[0];
}

async function replyEvidence(
  f: Awaited<ReturnType<typeof fixture>>,
  agentId: string,
  messageId: string,
) {
  const timeline = f.handle(agentId).timeline;
  const page = await timeline.refetch();
  vi.mocked(timeline.refetch).mockResolvedValue({
    ...page,
    epoch: "epoch",
    error: null,
    hasOlder: false,
    hasNewer: false,
    reset: false,
    gap: false,
    staleCursor: false,
    entries: [
      {
        provider: "codex",
        seqStart: 1,
        seqEnd: 1,
        timestamp: "2026-12-12T00:00:00Z",
        turnId: "missed",
        sourceSeqRanges: [],
        collapsed: [],
        item: { type: "user_message", text: "Request", messageId },
      },
      {
        provider: "codex",
        seqStart: 2,
        seqEnd: 2,
        timestamp: "2026-12-12T00:00:01Z",
        turnId: "missed",
        sourceSeqRanges: [],
        collapsed: [],
        item: { type: "assistant_message", text: "Evidence ready" },
      },
    ],
  });
}

test("restart reconstructs only dispatch-matched replies, audits and deduplicates missed turns", async () => {
  const f = await fixture();
  const task = await sentTask(f);
  await replyEvidence(f, task.agentId!, task.dispatch!.key);
  const restored = new CompanionService({ file: f.file, paseo: f.paseo });
  await restored.recover();
  await restored.recover();
  expect((await restored.snapshot()).tasks[0].state).toBe("review");
  await restored.onTurn(task.agentId!, "missed", { kind: "completed" }, task.dispatch!.key);
  const state = await restored.snapshot();
  expect(state.tasks[0].state).toBe("review");
  expect(
    state.recoveryAudit.filter(
      (item) => item.subjectId === task.id && item.action === "reconstructed",
    ),
  ).toHaveLength(1);
  expect(state.signals.filter((item) => item.taskId === task.id)).toHaveLength(1);
  expect(f.calls).toHaveLength(1);
});

test.each(["unrelated", "active", "queued", "stopped"])(
  "recovery does not infer completion from %s work",
  async (kind) => {
    const f = await fixture();
    const task = await sentTask(f);
    await replyEvidence(
      f,
      task.agentId!,
      kind === "unrelated" ? "old-message" : task.dispatch!.key,
    );
    if (kind === "active")
      vi.mocked(f.handle(task.agentId!).refresh).mockResolvedValue({
        ...(await f.handle(task.agentId!).refresh())!,
        agent: { ...(await f.handle(task.agentId!).refresh())!.agent, status: "running" },
      });
    if (kind === "queued")
      vi.mocked(f.handle(task.agentId!).queue.list).mockResolvedValue({
        held: false,
        items: [
          {
            id: task.dispatch!.key,
            seq: 1,
            text: "Queued",
            enqueuedAt: f.service.stamp(),
            sender: { kind: "user" },
            held: false,
            state: "queued",
          },
        ],
      });
    if (kind === "stopped") await f.service.pauseTask(task.id, "Stop");
    await f.service.recover();
    expect((await f.service.snapshot()).tasks[0].state).toBe(
      kind === "stopped" ? "needs_user" : "running",
    );
    expect(f.calls).toHaveLength(1);
  },
);

test("unrelated completed hook cannot finish a dispatched task", async () => {
  const f = await fixture();
  const task = await sentTask(f);
  await f.service.onTurn(task.agentId!, "old-turn", { kind: "completed" }, "other-message");
  expect((await f.service.snapshot()).tasks[0].state).toBe("running");
});

test("handoff keeps committed ownership on briefing failure and retries only delivery", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "Main" });
  await f.service.command({
    type: "task.plan",
    title: "Carry",
    notes: "",
    doneWhen: ["Evidence"],
    inheritCwd: false,
  });
  const proposal = await f.service.command({ type: "handoff.propose", reason: "Rotate" });
  const id = proposal.handoffs[0].id;
  f.create.mockImplementationOnce(async (input) => {
    const agent = f.handle(input.agentId);
    vi.mocked(agent.send).mockRejectedValueOnce(new Error("Briefing unavailable"));
    return agent;
  });
  await expect(
    f.service.command({ type: "handoff.confirm", handoffId: id, confirmed: true }),
  ).rejects.toThrow("Briefing unavailable");
  let state = await f.service.snapshot();
  expect(state.mainAgentId).not.toBe("main");
  expect(state.handoffs[0]).toMatchObject({
    state: "completed",
    briefing: { state: "failed", messageId: id },
    items: [{ kind: "task", id: state.tasks[0].id, state: "transferred" }],
  });
  const restored = new CompanionService({ file: f.file, paseo: f.paseo });
  await restored.recover();
  state = await restored.snapshot();
  expect(state.handoffs[0].briefing.state).toBe("enqueued");
  expect(state.companions).toHaveLength(2);
  expect(f.create).toHaveBeenCalledTimes(1);
  await restored.onTurn(
    state.mainAgentId!,
    "briefing-turn",
    { kind: "completed" },
    id,
    "Read package",
  );
  expect((await restored.snapshot()).handoffs[0].briefing).toMatchObject({
    state: "completed",
    summary: "Read package",
  });
  expect((await restored.snapshot()).companions[1].rounds).toBe(0);
});

test("plans, starts, checks evidence, reworks, accepts and reopens with a real persisted history", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  const planned = await f.service.command({
    type: "task.plan",
    title: "修复",
    notes: "",
    doneWhen: ["测试通过"],
    inheritCwd: false,
  });
  const id = planned.tasks[0].id;
  expect(planned.tasks[0].state).toBe("planned");
  const running = await f.service.command({ type: "task.start", taskId: id, consent: false });
  expect(running.tasks[0]).toMatchObject({ state: "running", round: 1 });
  expect(f.create).toHaveBeenCalledWith(
    expect.objectContaining({ parent: "main", background: false }),
  );
  f.advance(2000);
  await f.service.onTurn(running.tasks[0].agentId!, "one", { kind: "completed" });
  await expect(
    f.service.command({
      type: "task.review",
      taskId: id,
      verdict: "accepted",
      checks: [{ criterion: "测试通过", met: true }],
      note: "",
    }),
  ).rejects.toThrow("证据");
  await f.service.command({
    type: "task.review",
    taskId: id,
    verdict: "rework",
    checks: [],
    note: "修复边界",
  });
  await f.service.command({ type: "task.start", taskId: id, consent: false });
  await f.service.onTurn(running.tasks[0].agentId!, "two", { kind: "completed" });
  const accepted = await f.service.command({
    type: "task.review",
    taskId: id,
    verdict: "accepted",
    checks: [{ criterion: "测试通过", met: true, evidence: "vitest: 1 passed" }],
    note: "通过",
  });
  expect(accepted.tasks[0]).toMatchObject({ state: "accepted", activeMs: 2000, round: 2 });
  expect(accepted.reviews.map((review) => review.verdict)).toEqual(["planned", "accepted"]);
  await f.service.command({ type: "task.reopen", taskId: id, consent: false });
  expect(
    (await new CompanionService({ file: f.file, paseo: f.paseo }).snapshot()).tasks[0].state,
  ).toBe("planned");
});

test("user stop and text pause survive restart and agent tools cannot manufacture consent", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  const state = await f.service.command({
    type: "task.adopt",
    agentId: "side",
    title: "托管",
    notes: "",
    doneWhen: ["证据"],
    inheritCwd: false,
  });
  const id = state.tasks[0].id;
  await f.service.pauseTask(id, "用户说先停一下");
  const restored = new CompanionService({ file: f.file, paseo: f.paseo });
  await expect(
    restored.command({ type: "task.start", taskId: id, consent: false }),
  ).rejects.toThrow("同意");
  await expect(
    restored.command({ type: "task.start", taskId: id, consent: true }, "agent"),
  ).rejects.toThrow("同意");
  await restored.command({ type: "task.start", taskId: id, consent: true });
  expect((await restored.snapshot()).tasks[0]).toMatchObject({ state: "running", stopCount: 1 });
  await restored.command({ type: "task.release", taskId: id });
  expect(f.handle("side").archive).not.toHaveBeenCalled();
  expect((await restored.snapshot()).tasks[0]).toMatchObject({
    state: "cancelled",
    releasedAgentId: "side",
  });
});

test("side chat routing uses explicit profiles and directory precedence, preserves adopted sessions", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  await f.service.command({
    type: "routing.set",
    routing: {
      profiles: [
        {
          id: "review",
          name: "审查",
          provider: "codex/model",
          enabled: true,
          keywords: ["审查"],
          cwd: f.directory,
        },
      ],
      defaultSideCwd: f.directory,
    },
  });
  const chat = await f.service.command({
    type: "chat.open",
    title: "审查",
    text: "检查代码",
    inheritCwd: false,
  });
  expect(chat.sideChats[0]).toMatchObject({ profileId: "review", cwd: f.directory });
  await f.service.command({ type: "chat.send", chatId: chat.sideChats[0].id, text: "继续" });
  expect(f.calls.at(-1)?.text).toBe("继续");
  await expect(
    f.service.command({
      type: "chat.open",
      title: "审查",
      text: "检查",
      inheritCwd: false,
      cwd: "relative",
    }),
  ).rejects.toThrow("绝对路径");
});

test("condition watches run actual commands: 0 fires, 1 misses, cooldown and expiry persist", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  const watch = {
    name: "条件",
    command: "exit 1",
    cwd: f.directory,
    mode: "repeat" as const,
    intervalSeconds: 1,
    timeoutSeconds: 1,
    cooldownSeconds: 10,
    confirmed: true,
  };
  let state = await f.service.command({ ...watch, type: "watch.create" });
  const id = state.watches[0].id;
  state = await f.service.command({ type: "watch.run", watchId: id });
  expect(state.watches[0]).toMatchObject({ fireCount: 0, failCount: 0, lastExitCode: 1 });
  state = await f.service.command({
    ...watch,
    type: "watch.create",
    command: "printf ready",
    expiresAt: "2026-12-12T00:00:20Z",
  });
  const fireId = state.watches[1].id;
  await f.service.command({ type: "watch.run", watchId: fireId });
  await f.service.command({ type: "watch.run", watchId: fireId });
  expect((await f.service.snapshot()).watches[1]).toMatchObject({
    fireCount: 1,
    lastOutput: "ready",
  });
  f.advance(11000);
  await f.service.command({ type: "watch.run", watchId: fireId });
  f.advance(11000);
  await f.service.command({ type: "watch.run", watchId: fireId });
  expect(
    (await new CompanionService({ file: f.file, paseo: f.paseo }).snapshot()).watches[1],
  ).toMatchObject({ fireCount: 2, state: "expired" });
  await expect(
    f.service.command({ ...watch, type: "watch.create", confirmed: false }),
  ).rejects.toThrow("确认");
});

test("draft outbox requires user confirmation, uses native send and durable idempotency", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  const state = await f.service.command({
    type: "draft.create",
    channel: "agent_message",
    target: "main",
    body: "请审阅",
  });
  const id = state.drafts[0].id;
  await expect(
    f.service.command({ type: "draft.send", draftId: id, confirmed: false, retryUncertain: false }),
  ).rejects.toThrow("确认");
  await expect(
    f.service.command(
      { type: "draft.send", draftId: id, confirmed: true, retryUncertain: false },
      "agent",
    ),
  ).rejects.toThrow("用户");
  await f.service.command({
    type: "draft.send",
    draftId: id,
    confirmed: true,
    retryUncertain: false,
  });
  const restored = new CompanionService({ file: f.file, paseo: f.paseo });
  await restored.command({
    type: "draft.send",
    draftId: id,
    confirmed: true,
    retryUncertain: false,
  });
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0].options).toMatchObject({ messageId: state.drafts[0].idempotencyKey });
  expect((await restored.snapshot()).drafts[0]).toMatchObject({ state: "sent", attempts: 1 });
});

test("lifecycle computes monotonic age, rate limits maintenance, proposes but never automatically transfers", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  await f.service.command({
    type: "lifecycle.configure",
    config: {
      ...defaultLifecycleConfig,
      maxAutoRunsPerDay: 1,
      thresholds: { rounds: { tidy: 1, handoff: 2 } },
    },
  });
  await f.service.onTurn("main", "first", { kind: "completed" });
  await f.service.tick();
  expect((await f.service.snapshot()).maintenance).toHaveLength(1);
  await f.service.onTurn("main", "tidy", { kind: "completed" });
  await f.service.onTurn("main", "second", { kind: "completed" });
  await f.service.tick();
  await f.service.tick();
  const state = await f.service.snapshot();
  expect(state.metrics?.rounds).toBe(2);
  expect(state.companions[0]).toMatchObject({ lifeStage: "elder", peakAgeScore: 1 });
  expect(state.maintenance).toHaveLength(1);
  expect(state.handoffs).toHaveLength(1);
  expect(state.handoffs[0].state).toBe("proposed");
  expect(f.create).not.toHaveBeenCalled();
});

test("handoff transfers ownership, generations and durable briefing only after user confirmation", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "一代" });
  await f.service.command({
    type: "task.plan",
    title: "继续",
    notes: "",
    doneWhen: ["通过"],
    inheritCwd: false,
  });
  await f.service.command({
    type: "draft.create",
    channel: "agent_message",
    target: "main",
    body: "待确认",
  });
  const proposal = await f.service.command({
    type: "handoff.propose",
    reason: "整理上下文",
    name: "二代",
  });
  const id = proposal.handoffs[0].id;
  await expect(
    f.service.command({ type: "handoff.confirm", handoffId: id, confirmed: true }, "agent"),
  ).rejects.toThrow("用户");
  const state = await f.service.command({
    type: "handoff.confirm",
    handoffId: id,
    confirmed: true,
  });
  expect(state.handoffs[0].state).toBe("completed");
  expect(state.companions.map((item) => [item.generation, item.state])).toEqual([
    [1, "retired"],
    [2, "active"],
  ]);
  expect(state.tasks[0].ownerAgentId).toBe(state.mainAgentId);
  expect(state.drafts[0]).toMatchObject({ ownerAgentId: state.mainAgentId, state: "pending" });
  expect(f.calls.at(-1)?.text).toContain("待确认");
  const restored = new CompanionService({ file: f.file, paseo: f.paseo });
  await restored.recover();
  await restored.command({ type: "handoff.confirm", handoffId: id, confirmed: true });
  expect(f.create).toHaveBeenCalledTimes(1);
  expect(f.handle("main").archive).toHaveBeenCalledTimes(1);
  expect((await restored.snapshot()).handoffs[0].retirement).toBe("archived");
});

test("restart recovers prepared native dispatch but does not resume user-stopped work or ambiguous external sends", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  const state = await f.service.command({
    type: "task.plan",
    title: "恢复",
    notes: "",
    doneWhen: ["通过"],
    inheritCwd: false,
  });
  f.handle("recovery-agent");
  await f.service.mutate((draft) => {
    draft.tasks[0].state = "running";
    draft.tasks[0].agentId = "recovery-agent";
    draft.tasks[0].dispatch = {
      create: false,
      key: "durable-key",
      text: "恢复派发",
      state: "prepared",
    };
  });
  const restored = new CompanionService({ file: f.file, paseo: f.paseo });
  await restored.recover();
  expect(f.calls[0].options).toMatchObject({ messageId: "durable-key" });
  await restored.pauseTask(state.tasks[0].id, "停止");
  await restored.recover();
  expect(f.calls).toHaveLength(1);
});

test("native plugin hooks inject coordinator tools, reject side-agent self acceptance, track permission and clean up", async () => {
  const f = await fixture();
  const hooks = new Map<string, Function>();
  const handlers = new Map<string, Function>();
  const removed: string[] = [];
  const server = {
    addHook(name: string, handler: Function) {
      hooks.set(name, handler);
      return () => {
        removed.push(name);
      };
    },
    handle(contract: { name: string }, handler: Function) {
      handlers.set(contract.name, handler);
    },
  } as unknown as PluginServerContext;
  const cleanup = contributeCompanion(server, {
    service: f.service,
    directory: f.directory,
    intervalMs: 60000,
  });
  try {
    await handlers.get("companion.command")!(
      { type: "main.adopt", agentId: "main", name: "助手" },
      { paseo: f.paseo },
    );
    const request = {
      agentId: "main",
      purpose: "interactive",
      tools: [],
      appendSystemPrompt: [],
    } as unknown as PluginSessionOpenRequest;
    const patched = await hooks.get("agent.open.before")!({ request }, { paseo: f.paseo });
    expect(patched.appendSystemPrompt[0]).toContain("助手");
    const command = patched.tools.find(
      (tool: { name: string }) => tool.name === "companion_command",
    );
    await expect(
      command.execute({ type: "main.release", confirmed: true }, {
        agent: { id: "main" },
        paseo: f.paseo,
      } as unknown as AgentToolContext),
    ).rejects.toThrow("用户");
    await expect(
      command.execute(
        { type: "task.plan", title: "自验", notes: "", doneWhen: ["完成"], inheritCwd: false },
        { agent: { id: "side" }, paseo: f.paseo },
      ),
    ).rejects.toThrow("主 Agent");
    await hooks.get("agent.permission.before")!(
      { agent: { id: "main" }, request: { id: "perm", title: "运行命令" } },
      { paseo: f.paseo },
    );
    expect((await f.service.snapshot()).permissions[0]).toMatchObject({
      requestId: "perm",
      agentId: "main",
    });
    await handlers.get("companion.command")!(
      {
        type: "permission.respond",
        agentId: "main",
        requestId: "perm",
        decision: "allow",
        confirmed: true,
      },
      { paseo: f.paseo },
    );
    expect(f.handle("main").respondToPermission).toHaveBeenCalledWith({
      requestId: "perm",
      response: { behavior: "allow" },
    });
    await hooks.get("agent.permission.after")!(
      { agent: { id: "main" }, requestId: "perm" },
      { paseo: f.paseo },
    );
    expect((await f.service.snapshot()).permissions).toEqual([]);
  } finally {
    cleanup();
  }
  expect(removed).toContain("agent.open.before");
  expect(f.service.abort.signal.aborted).toBe(true);
});

test("confirmed failed handoff recovers exact native IDs and transfers paused tasks, watches, drafts and side chats", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  let state = await f.service.command({
    type: "task.adopt",
    agentId: "side",
    title: "暂停工作",
    doneWhen: ["通过"],
    notes: "",
    inheritCwd: false,
  });
  await f.service.pauseTask(state.tasks[0].id, "用户停止");
  await f.service.command({
    type: "watch.create",
    name: "条件",
    command: "exit 1",
    cwd: f.directory,
    mode: "repeat",
    intervalSeconds: 60,
    timeoutSeconds: 1,
    cooldownSeconds: 60,
    confirmed: true,
  });
  await f.service.command({
    type: "chat.open",
    title: "侧聊",
    text: "需要保留",
    inheritCwd: false,
  });
  await f.service.command({
    type: "draft.create",
    channel: "agent_message",
    target: "main",
    body: "不要自动发送",
  });
  state = await f.service.command({ type: "handoff.propose", reason: "继承" });
  const id = state.handoffs[0].id;
  f.create.mockImplementationOnce(async (input) => {
    const agent = f.handle(input.agentId);
    vi.mocked(agent.send).mockRejectedValueOnce(new Error("transport interrupted"));
    return agent;
  });
  await expect(
    f.service.command({ type: "handoff.confirm", handoffId: id, confirmed: true }),
  ).rejects.toThrow("transport interrupted");
  state = await f.service.snapshot();
  expect(state.mainAgentId).toBe(state.handoffs[0].toAgentId);
  expect(state.handoffs[0].state).toBe("completed");
  expect(state.handoffs[0].briefing.state).toBe("failed");
  const successorId = state.handoffs[0].toAgentId;
  const restored = new CompanionService({ file: f.file, paseo: f.paseo });
  await restored.recover();
  state = await restored.snapshot();
  expect(state.mainAgentId).toBe(successorId);
  expect(state.tasks[0]).toMatchObject({
    ownerAgentId: successorId,
    state: "needs_user",
    stopCount: 1,
  });
  expect(state.tasks[0].pausedAt).toBeTruthy();
  expect(state.watches[0].ownerAgentId).toBe(successorId);
  expect(state.drafts[0]).toMatchObject({
    ownerAgentId: successorId,
    state: "pending",
    attempts: 0,
  });
  expect(state.sideChats[0].ownerAgentId).toBe(successorId);
  expect(state.handoffs[0].steps.filter((step) => step.step === "package")).toHaveLength(1);
  expect(f.create.mock.calls.slice(-1).map(([input]) => input.agentId)).toEqual([successorId]);
  expect(state.handoffs[0].items).toHaveLength(4);
});

test("ambiguous external delivery is not replayed after restart and requires explicit uncertain retry", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  await f.service.command({
    type: "draft.create",
    channel: "github_comment",
    target: "github:org/repo#1",
    body: "正文",
  });
  await f.service.mutate((state) => {
    state.drafts[0].state = "sending";
    state.drafts[0].confirmedAt = f.service.stamp();
  });
  const delivery = vi.fn(async () => {});
  const restored = new CompanionService({ file: f.file, paseo: f.paseo, deliverDraft: delivery });
  await restored.recover();
  const draft = (await restored.snapshot()).drafts[0];
  expect(draft.state).toBe("uncertain");
  expect(delivery).not.toHaveBeenCalled();
  await expect(
    restored.command({
      type: "draft.send",
      draftId: draft.id,
      confirmed: true,
      retryUncertain: false,
    }),
  ).rejects.toThrow("不确定");
  await restored.command({
    type: "draft.send",
    draftId: draft.id,
    confirmed: true,
    retryUncertain: true,
  });
  expect(delivery).toHaveBeenCalledTimes(1);
});

test("real Paseo SDK forwards stable messageId, creation metadata and native interruption without an extra daemon", async () => {
  const f = await fixture();
  const daemon = new DaemonClient({ url: "ws://127.0.0.1:1", clientId: "companion-sdk-test" });
  const snapshot = (id: string) =>
    ({
      id,
      provider: "codex",
      cwd: f.directory,
      status: "idle",
      archivedAt: null,
      model: "test-model",
    }) as PaseoAgent;
  vi.spyOn(daemon, "fetchAgent").mockImplementation(async (agentId) => ({
    agent: snapshot(agentId),
    project: null,
  }));
  vi.spyOn(daemon, "setAgentMetadata").mockResolvedValue({});
  const create = vi
    .spyOn(daemon, "createAgent")
    .mockImplementation(async (input) => snapshot(input.agentId!));
  const send = vi.spyOn(daemon, "sendAgentMessage").mockResolvedValue({ deliveryStatus: "queued" });
  const reload = vi
    .spyOn(daemon, "refreshAgent")
    .mockResolvedValue({ status: "agent_refreshed", agentId: "side", requestId: "refresh" });
  vi.spyOn(daemon, "fetchAgentTimeline").mockResolvedValue({
    ...(await f.handle("main").timeline.refetch()),
    agent: snapshot("main"),
  });
  const archive = vi
    .spyOn(daemon, "archiveAgent")
    .mockResolvedValue({ archivedAt: f.service.stamp() });
  const paseo = createPaseoApi(daemon);
  try {
    const service = new CompanionService({ file: path.join(f.directory, "sdk.json"), paseo });
    await service.command({ type: "main.adopt", agentId: "main", name: "原生" });
    const state = await service.command({
      type: "task.plan",
      title: "原生派发",
      notes: "",
      doneWhen: ["通过"],
      inheritCwd: false,
    });
    await service.command({ type: "task.start", taskId: state.tasks[0].id, consent: false });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        callerAgentId: "main",
        background: false,
        config: expect.objectContaining({ provider: "codex", model: "test-model" }),
        metadata: { "agent-dock-workbench.task": state.tasks[0].id },
      }),
    );
    expect(send.mock.calls[0][2]).toMatchObject({
      messageId: expect.any(String),
      activeTurnBehavior: "queue",
    });
    await service.command({ type: "task.stop", taskId: state.tasks[0].id, reason: "停止" });
    expect(reload).toHaveBeenCalledTimes(1);
    const maintained = await service.command({ type: "maintenance.run" });
    expect(send.mock.calls.at(-1)?.[2]).toMatchObject({ messageId: maintained.maintenance[0].id });
    const proposed = await service.command({ type: "handoff.propose", reason: "原生交接" });
    const transferred = await service.command({
      type: "handoff.confirm",
      handoffId: proposed.handoffs[0].id,
      confirmed: true,
    });
    expect(create).toHaveBeenCalledTimes(2);
    expect(transferred.handoffs[0].state).toBe("completed");
    expect(archive).toHaveBeenCalledWith("main", { requireNoChildren: true });
    expect(transferred.tasks[0]).toMatchObject({
      ownerAgentId: transferred.mainAgentId,
      state: "needs_user",
    });
    expect(send.mock.calls.at(-1)?.[2]).toMatchObject({ messageId: proposed.handoffs[0].id });
  } finally {
    await paseo.dispose();
  }
});

test("archive batches restore and TTL does not immediately archive explicitly restored tasks again", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  const state = await f.service.command({
    type: "task.plan",
    title: "关闭",
    notes: "",
    doneWhen: ["通过"],
    inheritCwd: false,
  });
  const id = state.tasks[0].id;
  await f.service.command({
    type: "task.review",
    taskId: id,
    verdict: "cancelled",
    checks: [],
    note: "取消",
  });
  f.advance(13 * 3600000);
  await f.service.tick();
  const batch = (await f.service.snapshot()).archiveBatches[0];
  expect(batch.source).toBe("ttl");
  await f.service.command({ type: "archive.undo", batchId: batch.id });
  await f.service.tick();
  expect((await f.service.snapshot()).tasks[0].archivedAt).toBeUndefined();
});

test("switching main cannot orphan existing work; readoption updates provider and protection", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  await f.service.command({
    type: "task.plan",
    title: "工作",
    notes: "",
    doneWhen: ["完成"],
    inheritCwd: false,
  });
  await expect(
    f.service.command({ type: "main.adopt", agentId: "another", name: "另一个" }),
  ).rejects.toThrow("交接");
  await f.service.command({ type: "main.release", confirmed: true });
  await f.service.command({ type: "main.adopt", agentId: "main", name: "重新认领" });
  expect((await f.service.snapshot()).mainAgentId).toBe("main");
});

test("lifecycle counts paginated projected events and completed compactions rather than streaming seq IDs", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  const page = (seq: number, older: boolean) => ({
    epoch: "epoch",
    window: { minSeq: 1, maxSeq: 5000, nextSeq: 5001 },
    entries: [
      { seqStart: seq, seqEnd: seq + 10, item: { type: "compaction", status: "completed" } },
    ],
    startCursor: { epoch: "epoch", seq },
    endCursor: { epoch: "epoch", seq: seq + 10 },
    hasOlder: older,
    hasNewer: false,
  });
  vi.mocked(f.handle("main").timeline.refetch)
    .mockResolvedValueOnce(page(4000, true) as never)
    .mockResolvedValueOnce(page(10, false) as never)
    .mockResolvedValueOnce({ ...page(5000, false), entries: [] } as never);
  await f.service.tick();
  expect((await f.service.snapshot()).metrics).toMatchObject({ events: 2, compactions: 2 });
  await f.service.tick();
  expect((await f.service.snapshot()).metrics).toMatchObject({ events: 2, compactions: 2 });
});

test("maintenance completion matches its actual native message, not a user turn ahead in the queue", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  const state = await f.service.command({ type: "maintenance.run" });
  const id = state.maintenance[0].id;
  await f.service.onTurn("main", "user-turn", { kind: "completed" }, "user-message");
  expect((await f.service.snapshot()).maintenance[0].state).toBe("running");
  await f.service.onTurn("main", "maintenance-turn", { kind: "completed" }, id);
  expect((await f.service.snapshot()).maintenance[0].state).toBe("completed");
  expect((await f.service.snapshot()).companions[0].rounds).toBe(1);
});

test("condition and task signals reach the native coordinator with durable message IDs", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "助手" });
  await f.service.command({
    type: "watch.create",
    name: "就绪",
    command: "printf ready",
    cwd: f.directory,
    mode: "once",
    intervalSeconds: 1,
    timeoutSeconds: 1,
    cooldownSeconds: 0,
    confirmed: true,
  });
  await f.service.tick();
  const signal = (await f.service.snapshot()).signals[0];
  expect(signal.deliveredAt).toBeTruthy();
  expect(f.calls[0].text).toContain("ready");
  expect(f.calls[0].options).toMatchObject({ messageId: signal.id });
  await new CompanionService({ file: f.file, paseo: f.paseo }).tick();
  expect(f.calls).toHaveLength(1);
});

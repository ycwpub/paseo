import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkCommandRuntime, type LarkCommandRuntimeOptions } from "./lark-command-runtime.js";
import { commandArchiveProtected } from "./lark-command-retention.js";
import { MODEL_FAILOVER_CONTINUATION_PROMPT } from "../../model-scenarios/lark-routing.js";
import {
  LarkCommandRecoveredDelivery,
  commandRecoveredChain,
  commandRecoveredTurn,
} from "./lark-command-recovered-delivery.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function fixture(options: Partial<LarkCommandRuntimeOptions> = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-recovered-"));
  homes.push(home);
  const store = await LarkCommandStore.open(home);
  const config = await store.create(
    {
      identity: { type: "user", accountId: "personal" },
      name: "AI",
      command: "ai",
      description: "",
      prompt: "",
      enabled: true,
      target: { kind: "workspace", projectId: "project", cwd: home, workspaceId: null },
    },
    new Date().toISOString(),
  );
  const execution = (await store.admitExecution(
    {
      configId: config.id,
      messageId: "source",
      request: "1+1等于几",
      attachments: [],
      chatId: "private",
      chatName: null,
      rootId: null,
      threadId: null,
      senderOpenId: "self",
      senderName: "Self",
      identity: {
        read: config.identity!,
        reply: config.identity!,
        configUpdatedAt: "frozen",
        readAccountVersion: 1,
        replyAccountVersion: 1,
        readUserId: "self",
        replyUserId: "self",
        readRegion: "feishu",
        replyRegion: "feishu",
      },
    },
    new Date().toISOString(),
    config,
  ))!;
  await store.updateExecution(
    execution.id,
    { status: "running", agentId: "agent" },
    new Date().toISOString(),
  );
  const run = vi.fn<LarkCommandRuntimeOptions["run"]>();
  const reply = vi.fn<LarkCommandRuntimeOptions["reply"]>(async () => "sent");
  const verifyIdentity = vi.fn(async () => {});
  const runtime = new LarkCommandRuntime({
    store,
    run,
    reply,
    verifyIdentity,
    cancel: vi.fn(async () => {}),
    changed: () => {},
    validate: async () => {},
    ...options,
  });
  const answer = vi.fn(async () => ({ agentId: "agent", text: "1 + 1 = 2。" }));
  return { home, store, config, execution, runtime, run, reply, verifyIdentity, answer };
}
test("restart keeps an owned execution available for recovered answer delivery without rerunning", async () => {
  const h = await fixture();
  await h.runtime.initialize();
  expect(h.store.getExecution(h.execution.id)?.status).toBe("running");
  await h.runtime.recoverExecution(h.execution.id, h.answer);
  expect(h.run).not.toHaveBeenCalled();
  expect(h.reply).toHaveBeenCalledOnce();
  expect(h.reply.mock.calls[0]?.[1]).toMatchObject({
    chatId: "private",
    messageId: "source",
    openId: "self",
    chatType: "p2p",
  });
  expect(h.store.getExecution(h.execution.id)).toMatchObject({
    status: "completed",
    result: "1 + 1 = 2。",
    replyMessageId: "sent",
    error: null,
  });
});
test("previous restart cancellation can deliver a completed original answer", async () => {
  const h = await fixture();
  await h.store.updateExecution(
    h.execution.id,
    { status: "cancelled", error: "服务重启，执行已取消" },
    new Date().toISOString(),
  );
  await h.runtime.initialize();
  await h.runtime.recoverExecution(h.execution.id, h.answer);
  expect(h.reply).toHaveBeenCalledOnce();
  expect(h.run).not.toHaveBeenCalled();
});
test("waiting recovery remains pausable before a final answer exists", async () => {
  const h = await fixture();
  await h.store.updateExecution(
    h.execution.id,
    { status: "cancelled", error: "服务重启，执行已取消" },
    new Date().toISOString(),
  );
  expect(commandArchiveProtected(h.store.listExecutions(), "agent")).toBe(true);
  await h.runtime.initialize();
  await h.runtime.recoverExecution(h.execution.id, async () => null);
  await h.runtime.mutateExecutions("pause", { executionIds: [h.execution.id] });
  await h.runtime.recoverExecution(h.execution.id, h.answer);
  expect(h.store.getExecution(h.execution.id)?.status).toBe("paused");
  expect(h.reply).not.toHaveBeenCalled();
});
test("graceful shutdown retains recoverable ownership across an actual store reload", async () => {
  const h = await fixture();
  await h.runtime.initialize();
  await h.runtime.stop();
  const store = await LarkCommandStore.open(h.home);
  const runtime = new LarkCommandRuntime({
    store,
    run: h.run,
    reply: h.reply,
    verifyIdentity: h.verifyIdentity,
    cancel: async () => {},
    validate: async () => {},
    changed: () => {},
  });
  await runtime.initialize();
  await runtime.recoverExecution(h.execution.id, h.answer);
  expect(store.getExecution(h.execution.id)?.status).toBe("completed");
  expect(h.reply).toHaveBeenCalledOnce();
  expect(h.run).not.toHaveBeenCalled();
});
test("interrupted work without a captured identity cannot be recovered", async () => {
  const h = await fixture();
  const execution = (await h.store.admitExecution(
    {
      configId: h.config.id,
      messageId: "legacy",
      request: "old request",
      attachments: [],
      chatId: "private",
      chatName: null,
      rootId: null,
      threadId: null,
      senderOpenId: "self",
      senderName: "Self",
    },
    new Date().toISOString(),
    h.config,
  ))!;
  await h.store.updateExecution(
    execution.id,
    { status: "running", agentId: "legacy-agent" },
    new Date().toISOString(),
  );
  await h.runtime.initialize();
  await h.runtime.recoverExecution(execution.id, h.answer);
  expect(h.store.getExecution(execution.id)?.status).toBe("cancelled");
  expect(commandArchiveProtected(h.store.listExecutions(), "legacy-agent")).toBe(false);
  expect(h.answer).not.toHaveBeenCalled();
  expect(h.reply).not.toHaveBeenCalled();
});
test("completion and startup observers share one sending owner", async () => {
  const h = await fixture();
  await h.runtime.initialize();
  await Promise.all(
    Array.from({ length: 3 }, () => h.runtime.recoverExecution(h.execution.id, h.answer)),
  );
  await h.runtime.recoverExecution(h.execution.id, h.answer);
  expect(h.reply).toHaveBeenCalledOnce();
});
test.each(["paused", "cancelled", "failed", "completed"] as const)(
  "%s work is never automatically recovered",
  async (status) => {
    const h = await fixture();
    await h.store.updateExecution(
      h.execution.id,
      { status, error: "manual" },
      new Date().toISOString(),
    );
    await h.runtime.initialize();
    await h.runtime.recoverExecution(h.execution.id, h.answer);
    expect(h.reply).not.toHaveBeenCalled();
    expect(h.answer).not.toHaveBeenCalled();
  },
);
test.each(["sending", "unknown", "sent", "discarded"] as const)(
  "%s receipt prevents automatic resend",
  async (status) => {
    const h = await fixture();
    await h.store.updateExecution(
      h.execution.id,
      {
        identityDelivery: { status, requestId: "request", chatId: "private", body: "answer" },
      },
      new Date().toISOString(),
    );
    await h.runtime.initialize();
    await h.runtime.recoverExecution(h.execution.id, h.answer);
    expect(h.reply).not.toHaveBeenCalled();
    expect(h.answer).not.toHaveBeenCalled();
  },
);
test.each(["pause", "delete", "delete-config", "stop"])(
  "%s during answer lookup blocks late output",
  async (operation) => {
    const h = await fixture();
    await h.runtime.initialize();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    h.answer.mockImplementation(async () => {
      await gate;
      return { agentId: "agent", text: "late" };
    });
    const work = h.runtime.recoverExecution(h.execution.id, h.answer);
    await vi.waitFor(() => expect(h.answer).toHaveBeenCalledOnce());
    if (operation === "delete-config") await h.runtime.delete(h.config.id);
    else if (operation === "stop") {
      const stopped = h.runtime.stop();
      finish();
      await stopped;
    } else
      await h.runtime.mutateExecutions(operation as "pause" | "delete", {
        executionIds: [h.execution.id],
      });
    finish();
    await work;
    expect(h.reply).not.toHaveBeenCalled();
  },
);
test("changed account or invalid source blocks recovered output", async () => {
  const h = await fixture({
    verifyIdentity: async () => {
      throw new Error("个人账号身份已变更");
    },
  });
  await h.runtime.initialize();
  await h.runtime.recoverExecution(h.execution.id, h.answer);
  expect(h.reply).not.toHaveBeenCalled();
});
test("missing answer or a different Agent leaves the execution waiting", async () => {
  const h = await fixture();
  await h.runtime.initialize();
  await h.runtime.recoverExecution(h.execution.id, async () => null);
  await h.runtime.recoverExecution(h.execution.id, async () => ({
    agentId: "other",
    text: "other",
  }));
  expect(h.reply).not.toHaveBeenCalled();
  expect(h.store.getExecution(h.execution.id)?.status).toBe("running");
});
function prompts(executionId: string) {
  const original = {
    turnId: "original-turn",
    item: {
      type: "user_message" as const,
      text: "1+1等于几",
      clientMessageId: `lark-command-${executionId}`,
    },
  };
  const recovery = {
    turnId: "recovery-turn",
    item: {
      type: "user_message" as const,
      clientMessageId: "recovery-record",
      text: "[恢复记录 record]\n[Paseo 系统断点续跑指令]\n任务 original-turn 于 2026-12-14T08:02:39.897Z 中断。本次恢复 1/1，触发方式：自动。\n[原始请求]\n1+1等于几",
    },
  };
  return [original, recovery];
}
test("recovery selects only the exact command's linked final turn", () => {
  expect(commandRecoveredTurn("execution", prompts("execution"))).toBe("recovery-turn");
  expect(commandRecoveredTurn("other", prompts("execution"))).toBeNull();
  expect(commandRecoveredTurn("execution", prompts("execution").slice(0, 1))).toBe("original-turn");
  expect(commandRecoveredChain("execution", prompts("execution"))).toEqual({
    lastTurnId: "recovery-turn",
    originalText: "1+1等于几",
    recoveryCount: 1,
  });
});
test("model failover continuation rows remain part of the recovered chain", () => {
  const rows = prompts("execution");
  rows.splice(1, 0, {
    turnId: "failover-turn",
    item: { type: "user_message", text: MODEL_FAILOVER_CONTINUATION_PROMPT },
  });
  expect(commandRecoveredTurn("execution", rows)).toBe("recovery-turn");
  const failoverOnly = [
    rows[0]!,
    {
      turnId: "failover-turn",
      item: { type: "user_message" as const, text: MODEL_FAILOVER_CONTINUATION_PROMPT },
    },
  ];
  expect(commandRecoveredChain("execution", failoverOnly)).toEqual({
    lastTurnId: "failover-turn",
    originalText: "1+1等于几",
    recoveryCount: 0,
  });
});
test.each(["new-prompt", "wrong-parent", "wrong-marker", "wrong-original", "rejected"])(
  "%s cannot donate an answer to the original command",
  (kind) => {
    const rows = prompts("execution");
    if (kind === "new-prompt")
      rows.push({
        turnId: "new-turn",
        item: { type: "user_message", text: "other question", clientMessageId: "manual" },
      });
    if (kind === "wrong-parent")
      rows[1]!.item.text = rows[1]!.item.text.replace("任务 original-turn", "任务 unrelated-turn");
    if (kind === "wrong-marker") rows[1]!.item.clientMessageId = "recovery-another";
    if (kind === "wrong-original") rows[1]!.item.text += " unrelated";
    const input = rows.map((row, index) =>
      Object.assign(row, { rejected: kind === "rejected" && index === 1 }),
    );
    expect(commandRecoveredTurn("execution", input)).toBeNull();
  },
);
async function observerFixture() {
  const h = await fixture();
  await h.runtime.initialize();
  const agent = {
    id: "agent",
    cwd: h.home,
    labels: {
      channel: "lark",
      "lark.commandConfigId": h.config.id,
      "lark.commandIdentity": "user:personal",
      "lark.chatId": "private",
      "lark.commandRetention": JSON.stringify({ projectId: "project" }),
    },
    lastTurnOutcome: "completed",
    lifecycle: "idle",
  };
  const manager = {
    getAgent: vi.fn(() => agent),
    getTimelinePrompts: vi.fn(async () => ({ rows: prompts(h.execution.id) })),
    getLastAssistantMessage: vi.fn(async () => "1 + 1 = 2。"),
  };
  const resume = vi.fn(async () => {});
  const report = vi.fn();
  const observer = new LarkCommandRecoveredDelivery({
    runtime: h.runtime,
    manager: manager as never,
    getStoredAgent: async () => agent as never,
    resume,
    report,
  });
  return { ...h, observer, manager, agent, resume, report };
}
test("startup reconciles an offline completed answer and reads its exact turn", async () => {
  const h = await observerFixture();
  h.manager.getAgent.mockReturnValue(null as never);
  await h.observer.start();
  expect(h.reply).toHaveBeenCalledOnce();
  expect(h.manager.getLastAssistantMessage).toHaveBeenCalledWith("agent", "recovery-turn");
  expect(h.run).not.toHaveBeenCalled();
  expect(h.resume).not.toHaveBeenCalled();
});
test("startup sends a continuation prompt to the interrupted original Agent once", async () => {
  const h = await observerFixture();
  h.manager.getAgent.mockReturnValue(null as never);
  h.agent.lastTurnOutcome = "running";
  h.manager.getTimelinePrompts.mockResolvedValue({
    rows: prompts(h.execution.id).slice(0, 1),
  });
  await h.observer.start();
  expect(h.resume).toHaveBeenCalledOnce();
  const [execution, input] = h.resume.mock.calls[0] as unknown as [
    { id: string; agentId: string },
    { prompt: string; clientMessageId: string },
  ];
  expect(execution).toMatchObject({ id: h.execution.id, agentId: "agent" });
  expect(input.clientMessageId).toMatch(/^recovery-.+/u);
  const id = input.clientMessageId.slice("recovery-".length);
  expect(input.prompt.startsWith(`[恢复记录 ${id}]\n[Paseo 系统断点续跑指令]\n`)).toBe(true);
  expect(input.prompt).toContain("任务 original-turn 于 ");
  expect(input.prompt).toContain("中断。本次恢复 1，触发方式：自动。");
  expect(input.prompt).toContain("继续当前任务，不要从头重新开始");
  expect(input.prompt).toContain("严禁重复执行已完成的外部副作用");
  expect(input.prompt).toContain("[原始请求]\n1+1等于几");
  expect(h.reply).not.toHaveBeenCalled();
  expect(h.store.getExecution(h.execution.id)?.status).toBe("running");
  await h.observer.start();
  expect(h.resume).toHaveBeenCalledOnce();
});
test("startup continues from the latest recovery turn after another restart", async () => {
  const h = await observerFixture();
  h.manager.getAgent.mockReturnValue(null as never);
  h.agent.lastTurnOutcome = "running";
  await h.observer.start();
  expect(h.resume).toHaveBeenCalledOnce();
  const input = h.resume.mock.calls[0]?.[1] as { prompt: string };
  expect(input.prompt).toContain("任务 recovery-turn 于 ");
  expect(input.prompt).toContain("本次恢复 2，触发方式：自动。");
  expect(input.prompt).toContain("[原始请求]\n1+1等于几");
});
test("startup continues a model failover turn instead of replaying the request", async () => {
  const h = await observerFixture();
  h.manager.getAgent.mockReturnValue(null as never);
  h.agent.lastTurnOutcome = "running";
  h.manager.getTimelinePrompts.mockResolvedValue({
    rows: [
      prompts(h.execution.id)[0]!,
      {
        turnId: "failover-turn",
        item: { type: "user_message", text: MODEL_FAILOVER_CONTINUATION_PROMPT },
      },
    ],
  });
  await h.observer.start();
  expect(h.resume).toHaveBeenCalledOnce();
  const input = h.resume.mock.calls[0]?.[1] as { prompt: string };
  expect(input.prompt).toContain("任务 failover-turn 于 ");
  expect(input.prompt).toContain("本次恢复 1，触发方式：自动。");
});
test("startup does not send another continuation while the Agent is already running", async () => {
  const h = await observerFixture();
  h.agent.lastTurnOutcome = "running";
  h.agent.lifecycle = "running";
  h.manager.getTimelinePrompts.mockResolvedValue({
    rows: prompts(h.execution.id).slice(0, 1),
  });
  await h.observer.start();
  expect(h.resume).not.toHaveBeenCalled();
  expect(h.reply).not.toHaveBeenCalled();
});
test("failed continuation dispatch stays waiting and retries on the next start", async () => {
  const h = await observerFixture();
  h.manager.getAgent.mockReturnValue(null as never);
  h.agent.lastTurnOutcome = "running";
  h.manager.getTimelinePrompts.mockResolvedValue({
    rows: prompts(h.execution.id).slice(0, 1),
  });
  h.resume.mockRejectedValueOnce(new Error("provider unavailable"));
  await h.observer.start();
  expect(h.report).toHaveBeenCalledOnce();
  expect(h.store.getExecution(h.execution.id)?.status).toBe("running");
  await h.observer.start();
  expect(h.resume).toHaveBeenCalledTimes(2);
});
test("waiting recovery stays pending without a fixed execution timeout", async () => {
  const h = await observerFixture();
  h.manager.getAgent.mockReturnValue(null as never);
  h.manager.getTimelinePrompts.mockResolvedValue({ rows: [] });
  const startedAt = new Date(Date.now() - 31 * 60 * 1000).toISOString();
  await h.store.updateExecution(h.execution.id, { startedAt }, new Date().toISOString());
  await h.observer.start();
  expect(h.reply).not.toHaveBeenCalled();
  expect(h.store.getExecution(h.execution.id)).toMatchObject({
    status: "running",
    replyMessageId: null,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(h.reply).not.toHaveBeenCalled();
});
test("completion hook delivers a recovered final and repeated events do not resend", async () => {
  const h = await observerFixture();
  const event = { type: "agent_state" as const, agent: h.agent };
  await h.observer.handle(event as never);
  await h.observer.handle(event as never);
  expect(h.reply).toHaveBeenCalledOnce();
});
test.each([
  "running",
  "failed",
  "other-config",
  "other-identity",
  "other-chat",
  "other-project",
  "other-directory",
  "new-prompt",
  "wrong-completion",
])("observer refuses %s completion evidence", async (kind) => {
  const h = await observerFixture();
  if (kind === "running") h.agent.lifecycle = "running";
  if (kind === "failed") h.agent.lastTurnOutcome = "failed";
  if (kind === "other-config") h.agent.labels["lark.commandConfigId"] = "other";
  if (kind === "other-identity") h.agent.labels["lark.commandIdentity"] = "other";
  if (kind === "other-chat") h.agent.labels["lark.chatId"] = "other";
  if (kind === "other-project")
    h.agent.labels["lark.commandRetention"] = JSON.stringify({ projectId: "other" });
  if (kind === "other-directory") h.agent.cwd = "/other";
  if (kind === "new-prompt")
    h.manager.getTimelinePrompts.mockResolvedValue({
      rows: [
        ...prompts(h.execution.id),
        {
          turnId: "new-turn",
          item: { type: "user_message", clientMessageId: "manual", text: "new question" },
        },
      ],
    });
  if (kind === "wrong-completion")
    await h.observer.handle({
      type: "agent_stream",
      agentId: "agent",
      event: { type: "turn_completed", turnId: "other", provider: "codex" },
    });
  else await h.observer.start();
  expect(h.reply).not.toHaveBeenCalled();
});

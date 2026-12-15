import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ManagedAgent } from "../agent/agent-manager.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createAgentInvocationAccounting } from "./agent-invocation-accounting.js";
import { InvocationLedger } from "./invocation-ledger.js";
import {
  larkUsageAttribution,
  personalUsageTask,
} from "../channels/lark/lark-usage-attribution.js";
import { LarkInvocationContextSchema } from "../channels/lark/lark-invocation-context.js";

it("freezes attribution before async resolution, preserving task identities across retries and ordinary continuation", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-scope-attribution-"));
  const agent = {
    id: "agent",
    provider: "claude",
    config: { title: "初始任务" },
    workspaceId: "workspace",
  } as ManagedAgent;
  let release!: () => void;
  const usage = createAgentInvocationAccounting(home, createTestLogger(), async (owner) => {
    expect(owner.workspaceId).toBe("workspace");
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { projectId: "formal-project", projectName: "冻结项目" };
  });
  try {
    const context = {
      source: "lark",
      taskId: "business-one",
      taskType: "lark-command" as const,
      botId: "original",
    };
    const started = usage.accounting.beforeStart(agent, "one", { invocationAttribution: context });
    context.botId = "replacement";
    context.taskId = "business-two";
    release();
    await started;
    const plain = usage.accounting.beforeStart(agent, "plain");
    release();
    await plain;
    const retry = usage.accounting.beforeStart(agent, "retry", {
      invocationAttribution: { source: "lark", taskId: "business-one", taskType: "lark-command" },
    });
    release();
    await retry;
    const rows = (await new InvocationLedger(home).snapshot()).rows;
    expect(rows[0]).toMatchObject({
      botId: "original",
      taskId: "business-one",
      projectId: "formal-project",
    });
    expect(rows[1]).toMatchObject({ taskId: "agent", taskType: "agent", taskName: "初始任务" });
    expect(rows[2]).toMatchObject({ taskId: "business-one", taskType: "lark-command" });
  } finally {
    await usage.stop();
    await rm(home, { recursive: true, force: true });
  }
});

it("keeps durable business binding on permission replies and leaves personal identities without a robot", () => {
  const context = LarkInvocationContextSchema.parse({
    invocationId: "9b10e9aa-d72d-412c-a6e1-9fd0c74d6f43",
    agentId: "a",
    personalCommandExecutionId: "a5fa7cf1-7630-407c-a897-6c6d7a405b77",
    usageTask: { taskId: "business", taskType: "lark-command", taskName: "指令" },
    receivingBotId: "",
    receivingAppId: "",
    historyBotId: "",
    historyAppId: "",
    userId: "user",
    chatId: "chat",
    threadId: null,
    rootMessageId: null,
    historyScope: "chat",
    messageId: "message",
    quotedMessageId: null,
    beforeTime: null,
    expiresAt: Date.now() + 1000,
  });
  expect(larkUsageAttribution(JSON.parse(JSON.stringify(context)))).toMatchObject({
    taskId: "business",
    taskType: "lark-command",
    taskName: "指令",
  });
  expect(larkUsageAttribution(context).botId).toBeUndefined();
  expect(
    personalUsageTask("personal", { get: () => ({ configurationSnapshot: { name: "替身" } }) }),
  ).toEqual({ usageTask: { taskId: "personal", taskType: "personal-agent", taskName: "替身" } });
  expect(
    personalUsageTask(undefined, {
      get: () => {
        throw new Error("unknown task must not be guessed");
      },
    }),
  ).toEqual({});
});

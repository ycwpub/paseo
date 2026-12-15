import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { InvocationLedger, type InvocationLedgerSnapshot } from "./invocation-ledger.js";
import { analyzeUsageScopes } from "./usage-scopes.js";
import { UsageScopeReportSchema } from "@getpaseo/protocol/usage/usage-scope-messages";
import { UsageReportSchema, UsageQuerySchema } from "@getpaseo/protocol/usage/usage-messages";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
const state: InvocationLedgerSnapshot = {
  version: 1,
  limits: [],
  counters: [],
  retention: { evictedRows: 2 },
  rows: [
    {
      invocationId: "1",
      agentId: "a",
      provider: "claude",
      workspaceId: "w1",
      projectId: "p",
      projectName: "项目",
      botId: "b",
      botName: "机器人",
      taskId: "one",
      taskType: "lark-command",
      taskName: "任务一",
      startedAt: 1000,
      status: "completed",
      usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 8 },
    },
    {
      invocationId: "2",
      agentId: "a",
      provider: "claude",
      workspaceId: "w2",
      projectId: "p",
      botId: "b",
      taskId: "two",
      taskType: "lark-command",
      startedAt: 1001,
      status: "failed",
      usage: { inputTokens: 20 },
    },
    {
      invocationId: "3",
      agentId: "a",
      provider: "claude",
      workspaceId: "w1",
      projectId: "p",
      botId: "b",
      taskId: "one",
      taskType: "lark-command",
      startedAt: 1002,
      status: "canceled",
      usage: { inputTokens: 30, totalCostUsd: 0.1 },
    },
    {
      invocationId: "4",
      agentId: "a",
      provider: "codex",
      projectId: "other",
      botId: "b",
      taskId: "one",
      taskType: "personal-agent",
      startedAt: 1003,
      status: "completed",
      usage: { inputTokens: 40 },
    },
    {
      invocationId: "old",
      agentId: "old",
      provider: "claude",
      startedAt: 1004,
      status: "completed",
    },
    {
      invocationId: "end",
      agentId: "a",
      provider: "claude",
      projectId: "p",
      startedAt: 2000,
      status: "started",
    },
  ],
};
it("merges formal projects across workspaces and filters bot plus project without losing failed attempts", () => {
  const report = analyzeUsageScopes(state, {
    from: 1000,
    to: 2000,
    scope: "project",
    botId: "b",
    projectId: "p",
  });
  expect(report.totals).toMatchObject({
    calls: 3,
    inputTokens: 60,
    totalTokens: null,
    totalTokensRows: 0,
  });
  expect(report.groups).toHaveLength(1);
  expect(report.groups[0]).toMatchObject({ id: "p", name: "项目" });
  expect(report.retention).toMatchObject({
    evictedRows: 2,
    retainedRows: 6,
    historicalCoverageComplete: false,
  });
  expect(UsageScopeReportSchema.safeParse(report).success).toBe(true);
});
it("uses task type and record ID, merging retries but separating reused agents and ID namespaces", () => {
  const report = analyzeUsageScopes(state, {
    from: 1000,
    to: 2000,
    scope: "task",
    rankBy: "calls",
  });
  expect(report.groups).toHaveLength(4);
  expect(report.groups[0]).toMatchObject({
    id: "one",
    taskType: "lark-command",
    totals: { calls: 2, inputTokens: 40 },
  });
  expect(report.attribution).toEqual({
    projectUnknownRows: 1,
    botUnknownRows: 1,
    taskUnknownRows: 1,
  });
  expect(
    analyzeUsageScopes(state, {
      from: 1000,
      to: 2000,
      scope: "task",
      taskId: "one",
      taskType: "personal-agent",
    }).totals.inputTokens,
  ).toBe(40);
  expect(
    analyzeUsageScopes(state, { from: 1000, to: 2000, scope: "project", projectId: null }).totals
      .calls,
  ).toBe(1);
});
it("persists scope snapshots and retains strict legacy reports", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-scopes-"));
  homes.push(home);
  const ledger = new InvocationLedger(home, () => 1000);
  await ledger.begin({
    invocationId: "one",
    agentId: "a",
    provider: "p",
    projectId: "project",
    projectName: "已删除项目",
    taskId: "a",
    taskType: "agent",
    taskName: "已改名任务",
  });
  const restored = new InvocationLedger(home);
  expect((await restored.snapshot()).rows[0]).toMatchObject({
    projectId: "project",
    taskName: "已改名任务",
  });
  expect(UsageReportSchema.safeParse(await restored.report({ from: 0, to: 2000 })).success).toBe(
    true,
  );
  expect(UsageQuerySchema.safeParse({ from: 0, to: 2000, projectId: "project" }).success).toBe(
    false,
  );
});
it("reports only unique complete native invocation totals without adding caches or session totals", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-native-scopes-"));
  homes.push(home);
  const ledger = new InvocationLedger(home, () => 1000);
  for (const [id, basis, coverage] of [
    ["complete", "invocation-cumulative", "complete"],
    ["session", "session-cumulative", "complete"],
    ["partial", "invocation-cumulative", "main-loop"],
    ["delta", "delta", "complete"],
  ] as const) {
    await ledger.begin({ invocationId: id, agentId: "a", provider: "p" });
    await ledger.update(id, { turnId: id });
    const common = {
      source: "native",
      scopeId: id,
      generation: { id: "gen", ordinal: 0 },
      sequence: 1,
      basis,
      coverage,
    };
    await ledger.recordSample(id, {
      turnId: id,
      observations: [{ ...common, field: "cachedInputTokens", value: 80 }],
      auxiliaryObservations: [{ ...common, field: "totalTokens", value: 100 }],
    });
  }
  const snapshot = await new InvocationLedger(home).snapshot();
  const report = analyzeUsageScopes(snapshot, { from: 0, to: 2000, scope: "task" });
  expect(report.totals).toMatchObject({ calls: 4, totalTokens: 100, totalTokensRows: 1 });
  snapshot.rows[0]!.nativeAccounting!.unknownCoverage = true;
  expect(
    analyzeUsageScopes(snapshot, { from: 0, to: 2000, scope: "task" }).totals.totalTokens,
  ).toBeNull();
  snapshot.rows[0]!.nativeAccounting!.unknownCoverage = false;
  snapshot.rows[0]!.nativeAccounting!.auxiliaryObservations!.push({
    ...snapshot.rows[0]!.nativeAccounting!.auxiliaryObservations![0]!,
    source: "overlap",
  });
  expect(
    analyzeUsageScopes(snapshot, { from: 0, to: 2000, scope: "task" }).totals.totalTokens,
  ).toBeNull();
});

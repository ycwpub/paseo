import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { InvocationLedger } from "@getpaseo/server/extensions";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../../../dist/index.js", import.meta.url));
const from = Date.parse("2026-12-01T00:00:00.000Z");
const to = Date.parse("2026-12-03T00:00:00.000Z");
const reportArgs = [
  "report",
  "--from",
  new Date(from).toISOString(),
  "--to",
  String(to),
  "--group-by",
  "provider,model,botId,userId,workspaceId,agentId,sessionId",
  "--rank-by",
  "totalCostUsd",
  "--rank-limit",
  "2",
];
let home: string;
let envHome: string;
function run(args: string[], explicitHome = true) {
  return spawnSync(
    process.execPath,
    [cli, "tool", ...(explicitHome ? ["--home", home] : []), "usage", ...args],
    { encoding: "utf8", timeout: 20000, env: { ...process.env, PASEO_HOME: envHome } },
  );
}
function success(args: string[], explicitHome = true) {
  const result = run(args, explicitHome);
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout);
}
function disk() {
  const file = join(home, "usage", "invocations.json");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  return JSON.parse(readFileSync(file, "utf8"));
}
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "paseo-u3-cli-"));
  envHome = mkdtempSync(join(tmpdir(), "paseo-u3-cli-env-"));
  for (const [index, kind, pricingSource, cost] of [
    [0, "billed", "contract", 0.1],
    [1, "provider-estimate", "managed", 0.2],
    [2, "provider-estimate", "unknown", 0.7],
  ] as const) {
    const ledger = new InvocationLedger(home, () => from + index * 86400000);
    const id = `inv-${index}`;
    await ledger.begin({
      invocationId: id,
      provider: `provider-${index}`,
      model: `model-${index}`,
      agentId: `agent-${index}`,
      sessionId: `session-${index}`,
      botId: `bot-${index}`,
      userId: `user-${index}`,
      workspaceId: `workspace-${index}`,
    });
    await ledger.update(id, { turnId: id });
    await ledger.recordSample(id, {
      turnId: id,
      nativeSessionId: `session-${index}`,
      observations: [
        {
          source: "u3.test",
          field: "totalCostUsd",
          value: cost,
          sequence: 1,
          scopeId: `price-${index}`,
          generation: { id: "g", ordinal: 0 },
          basis: "delta",
          coverage: "complete",
          pricing: { kind, pricingSource, currency: "USD" },
        },
        {
          source: "u3.test",
          field: "inputTokens",
          value: index === 0 ? 10 : 20,
          sequence: 1,
          scopeId: `input-${index}`,
          generation: { id: "g", ordinal: 0 },
          basis: index === 2 ? "unknown" : "delta",
          coverage: index === 1 ? "main-loop" : "complete",
        },
      ],
    });
    await ledger.finish(id, "completed");
  }
  const missing = new InvocationLedger(home, () => from + 1);
  await missing.begin({ invocationId: "missing", provider: "missing", agentId: "missing" });
  await missing.finish("missing", "failed");
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(envHome, { recursive: true, force: true });
});
describe("usage analytics subprocess", () => {
  it("projects the exact ledger report with UTC right-open dates and bounded groups/rank", async () => {
    const report = success(reportArgs);
    const expected = await new InvocationLedger(home).report({
      from,
      to,
      groupBy: ["provider", "model", "botId", "userId", "workspaceId", "agentId", "sessionId"],
      rankBy: "totalCostUsd",
      rankLimit: 2,
    });
    expect(report).toEqual(expected);
    expect(report.totals).toMatchObject({
      calls: 3,
      totalCostUsd: 0.3,
      billedCostUsd: 0.1,
      providerEstimatedCostUsd: 0.2,
      inputTokens: 30,
      coverage: { missingUsageRows: 1, mainLoopRows: 1 },
    });
    expect(report.retention).toMatchObject({
      retainedRows: 4,
      retainedFrom: from,
      historicalCoverageComplete: false,
    });
    expect(report.days.map((day: { day: string }) => day.day)).toEqual([
      "2026-12-01",
      "2026-12-02",
    ]);
    expect(report.sessions).toHaveLength(2);
    expect(report.sessions[0].value).toBe("session-1");
    const unknown = success(["report", "--from", String(to), "--to", String(to + 1)]);
    expect(unknown.totals).toMatchObject({
      totalCostUsd: 0,
      unknownPricingCostUsd: 0.7,
      inputTokens: 0,
      coverage: { scopeUnknownRows: 1, unknownPricingRows: 1 },
    });
    expect(unknown.totals.coverage.provenance).not.toHaveLength(0);
  }, 30000);
  it.each(["provider", "model", "bot", "user", "workspace", "agent", "session"])(
    "applies the %s attribution filter to the same report",
    (flag) => {
      const report = success([...reportArgs, `--${flag}`, `${flag}-0`, "--json"]);
      expect(report.totals.calls).toBe(1);
      expect(report.totals.totalCostUsd).toBe(0.1);
    },
  );
  it("distinguishes a valid empty result", () => {
    const report = success([...reportArgs, "--agent", "absent"]);
    expect(report.totals.calls).toBe(0);
    expect(report.days).toEqual([]);
    expect(report.sessions).toEqual([]);
  });
  it("sets/gets/clears physically persisted budget and preserves alert history across processes", () => {
    const budget = success(["budget", "set", "--amount-usd", "1", "--thresholds", "30,10"]);
    expect(budget.config).toEqual({ amountUsd: 1, thresholds: [10, 30] });
    expect(disk().monthlyBudget).toEqual(budget.config);
    expect(success(["budget", "get"])).toEqual(budget);
    const alerts = success(["budget", "alerts"]);
    expect(alerts).toHaveLength(2);
    expect(alerts.map((entry: { threshold: number }) => entry.threshold)).toEqual([10, 30]);
    expect(alerts[0]).toMatchObject({
      id: expect.any(String),
      period: "2026-12",
      status: "pending",
    });
    expect(disk().budgetAlerts).toEqual(alerts);
    expect(success(["budget", "clear"]).config).toBeNull();
    expect(disk().monthlyBudget).toBeUndefined();
    expect(success(["budget", "get"]).actualCostUsd).toBe(0.3);
    expect(success(["budget", "alerts"])).toEqual(alerts);
    success(["budget", "set", "--amount-usd", "1", "--thresholds", "10,30"]);
    expect(success(["budget", "alerts"])).toEqual(alerts);
  }, 60000);
  it("uses PASEO_HOME while explicit --home takes precedence", () => {
    expect(success(["budget", "set", "--amount-usd", "2"], false).config.amountUsd).toBe(2);
    expect(success(["budget", "get"]).config).toBeNull();
    expect(success(["budget", "get"], false).config.amountUsd).toBe(2);
  }, 30000);
  it.each([
    ["report"],
    ["report", "--from", "bad", "--to", String(to)],
    ["report", "--from", "2026-12-01T00:00:00", "--to", String(to)],
    ["report", "--from", "2026-12-01T01:00:00+01:00", "--to", String(to)],
    ["report", "--from", String(to), "--to", String(from)],
    [...reportArgs, "--rank-limit", "101"],
    [...reportArgs, "--rank-limit", "1.5"],
    [...reportArgs, "--rank-by", "invalid"],
    [...reportArgs, "--group-by", "provider,provider"],
    [...reportArgs, "--group-by", "invalid"],
    [...reportArgs, "--bot", ""],
    [...reportArgs, "--unknown"],
    ["budget", "set"],
    ["budget", "set", "--amount-usd", "0"],
    ["budget", "set", "--amount-usd", "Infinity"],
    ["budget", "set", "--amount-usd", "-1"],
    ["budget", "set", "--amount-usd", "1", "--thresholds", "10,10"],
    ["budget", "set", "--amount-usd", "1", "--thresholds", "10,0"],
    ["budget", "set", "--amount-usd", "1", "--thresholds", "10,"],
    [
      "budget",
      "set",
      "--amount-usd",
      "1",
      "--thresholds",
      Array.from({ length: 17 }, (_, i) => i + 1).join(","),
    ],
  ])("rejects invalid arguments as nonzero JSON stderr: %j", (...args) => {
    const result = run(args);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toEqual({ error: expect.any(String) });
  });
});

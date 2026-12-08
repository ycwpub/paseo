import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { InvocationLedger } from "./invocation-ledger.js";
import { UsageSession } from "./usage-session.js";
import type { UsageOutboundMessage } from "@getpaseo/protocol/usage/usage-messages";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});
async function home() {
  const path = await mkdtemp(join(tmpdir(), "paseo-u2b-persistence-"));
  homes.push(path);
  return path;
}
async function view(ledger: InvocationLedger) {
  const messages: UsageOutboundMessage[] = [];
  const session = new UsageSession(ledger, (message) => messages.push(message));
  try {
    await session.dispatch({ type: "usage.budget.get.request", requestId: "get" });
    const result = messages[0];
    if (result?.type !== "usage.budget.get.response") throw new Error("Missing budget result");
    return result.payload.budget;
  } finally {
    session.stop();
  }
}

it("uses one transactional budget across two independent OS processes without stale totals or claims", async () => {
  const path = await home();
  const ledger = new InvocationLedger(path, () => 1000);
  await ledger.setBudget({ amountUsd: 1, thresholds: [10] });
  const ledgerUrl = new URL("./invocation-ledger.ts", import.meta.url).href;
  const sessionUrl = new URL("./usage-session.ts", import.meta.url).href;
  const child = `
    const { InvocationLedger } = await import(${JSON.stringify(ledgerUrl)});
    const { UsageSession } = await import(${JSON.stringify(sessionUrl)});
    const ledger = new InvocationLedger(process.argv[1], () => 1000);
    const id = process.argv[2];
    await ledger.begin({ invocationId: id, agentId: id, provider: "p" });
    await ledger.finish(id, "completed", { totalCostUsd: Number(process.argv[3]) });
    const alerts = await ledger.getBudgetAlerts();
    const service = new UsageSession(ledger, m => console.log(JSON.stringify(m)));
    await service.dispatch({ type: "usage.alerts.claim.request", requestId: id, alertId: alerts[0].id });
    service.stop();
  `;
  const run = promisify(execFile);
  const results = await Promise.all([
    run(process.execPath, [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      child,
      path,
      "a",
      "0.1",
    ]),
    run(process.execPath, [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      child,
      path,
      "b",
      "0.2",
    ]),
  ]);
  const claims = results.map(({ stdout }) => JSON.parse(stdout).payload.alert);
  expect(claims.filter(Boolean)).toHaveLength(1);
  expect((await view(ledger)).actualCostUsd).toBe(0.3);
  expect((await view(new InvocationLedger(path, () => 1000))).actualCostUsd).toBe(0.3);
  expect((await ledger.getBudgetAlerts())[0]?.status).toBe("unknown");
}, 15_000);

it("keeps exact accrued budget after public admission retires all priced audit rows", async () => {
  const path = await home();
  const ledger = new InvocationLedger(path, () => 1000);
  for (const [id, cost] of [
    ["a", 0.1],
    ["b", 0.2],
  ] as const) {
    await ledger.begin({ invocationId: id, agentId: "a", provider: "p" });
    await ledger.finish(id, "completed", { totalCostUsd: cost });
  }
  await ledger.setLimit({ scope: "agent", subject: "a", maxCalls: 0, windowMs: 1000 });
  for (let i = 0; i < 5000; i++)
    await ledger
      .begin({ invocationId: `rejected-${i}`, agentId: "a", provider: "p" })
      .catch(() => {});
  const restarted = new InvocationLedger(path, () => 1000);
  const report = await restarted.report({ from: 1000, to: 1001 });
  expect(report.retention).toMatchObject({
    retainedRows: 5000,
    evictedRows: 2,
    historicalCoverageComplete: false,
  });
  expect(report.totals).toMatchObject({ totalCostUsd: 0, calls: 5000, acceptedCalls: 0 });
  expect((await view(restarted)).actualCostUsd).toBe(0.3);
}, 120_000);

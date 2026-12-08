import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { AgentManagerEvent, ManagedAgent } from "../agent/agent-manager.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createAgentInvocationAccounting } from "./agent-invocation-accounting.js";
import { InvocationLedger } from "./invocation-ledger.js";

it("persists true context-only exclusion through public accounting without counting context tokens", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-context-report-"));
  const usage = createAgentInvocationAccounting(home, createTestLogger());
  const agent = { id: "a", provider: "codex", persistence: null } as ManagedAgent;
  let onEvent: (event: AgentManagerEvent) => void = () => {};
  usage.attach({
    getAgent: () => agent,
    subscribe(callback) {
      onEvent = callback;
      return () => {};
    },
  });
  try {
    await usage.accounting.beforeStart(agent, "one");
    await usage.accounting.afterStart(agent, "one", "turn");
    onEvent({
      type: "agent_stream",
      agentId: "a",
      event: {
        type: "usage_updated",
        provider: "codex",
        turnId: "turn",
        accountingUsageKind: "context-only",
        usage: { inputTokens: 999 },
      },
    });
    await usage.stop();
    const report = await new InvocationLedger(home).report({ from: 0, to: Date.now() + 1 });
    expect(report.totals.inputTokens).toBe(0);
    expect(report.totals.coverage).toMatchObject({
      contextWindowTokensIncluded: false,
      contextExcludedRows: 1,
      contextExclusionEvidence: "recorded",
    });
  } finally {
    await usage.stop();
    await rm(home, { recursive: true, force: true });
  }
});

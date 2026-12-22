import { describe, expect, it } from "vitest";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { AgentWaitTracker, enrichAgentWaitPayload } from "./wait-state.js";

function waitingAgent() {
  return {
    lifecycle: "idle",
    activeTurnId: null,
    pendingForegroundTurn: {
      token: "run-token",
      start: { status: "pending" as const },
      settled: false,
    },
    pendingPermissions: new Map<string, AgentPermissionRequest>(),
    waitState: null as ReturnType<AgentWaitTracker["sync"]>,
    modelLockWait: { key: "ledger-model", limit: 1, since: 5_000 } as {
      key: string;
      limit: number;
      since: number;
    } | null,
    pendingPrompt: { text: "原始输入", since: new Date(4_000).toISOString() },
  };
}

describe("model concurrency lock wait state", () => {
  it("reports the lock wait with its own start time and clears it when the lock is granted", () => {
    const tracker = new AgentWaitTracker();
    const agent = waitingAgent();
    expect(tracker.sync(agent, 6_000)).toEqual({
      reason: "provider",
      since: new Date(6_000).toISOString(),
      lockWait: {
        key: "ledger-model",
        limit: 1,
        since: new Date(5_000).toISOString(),
      },
    });
    agent.modelLockWait = null;
    expect(tracker.sync(agent, 8_000)).toEqual({
      reason: "provider",
      since: new Date(8_000).toISOString(),
    });
  });

  it("omits the lock wait when another wait reason is more specific", () => {
    const tracker = new AgentWaitTracker();
    const agent = waitingAgent();
    agent.pendingPermissions.set("perm-1", {
      id: "perm-1",
      provider: "codex",
      kind: "tool",
      name: "Run command",
    });
    const wait = tracker.sync(agent, 6_000);
    expect(wait).toMatchObject({ reason: "permission" });
    expect(wait?.lockWait).toBeUndefined();
  });
});

describe("pending prompt enrichment", () => {
  it("carries the original prompt until the turn starts", () => {
    const pendingPrompt = { text: "原始输入", since: new Date(4_000).toISOString() };
    expect(
      enrichAgentWaitPayload({ id: "a" }, { waitState: null, pendingPrompt }).pendingPrompt,
    ).toEqual(pendingPrompt);
    expect(
      enrichAgentWaitPayload({ id: "a" }, { waitState: null, pendingPrompt: undefined }),
    ).not.toHaveProperty("pendingPrompt");
  });
});

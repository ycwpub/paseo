import { describe, expect, it } from "vitest";
import type { AgentStreamEvent, AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { AgentWaitTracker } from "./wait-state.js";

const permission = (id: string, kind: AgentPermissionRequest["kind"] = "tool") =>
  ({ id, kind, provider: "codex", name: "shell" }) as AgentPermissionRequest;
const tool = (callId: string, status: "running" | "completed"): AgentStreamEvent => ({
  type: "timeline",
  provider: "codex",
  turnId: "turn",
  item: {
    type: "tool_call",
    callId,
    name: "shell",
    status,
    error: null,
    detail: { type: "unknown", input: {}, output: {} },
  },
});

describe("current agent wait lifecycle", () => {
  it("keeps acknowledged cancellation latched through duplicate starts until turn identity changes", () => {
    const tracker = new AgentWaitTracker();
    const agent = {
      lifecycle: "running",
      activeTurnId: "turn",
      pendingPermissions: new Map<string, AgentPermissionRequest>(),
    };
    expect(tracker.sync(agent, 1000)?.reason).toBe("provider");
    tracker.cancel(agent);
    expect(tracker.sync(agent, 2000)).toBeNull();
    tracker.event(agent, { type: "turn_started", turnId: "turn" }, 3000);
    expect(tracker.sync(agent, 3000)).toBeNull();
    tracker.event(agent, tool("late-tool", "running"), 4000);
    expect(tracker.sync(agent, 4000)).toBeNull();
    agent.activeTurnId = "next";
    expect(tracker.sync(agent, 5000)).toEqual({
      reason: "provider",
      since: new Date(5000).toISOString(),
    });
    tracker.event(agent, { type: "turn_started", turnId: "next" }, 6000);
    expect(tracker.sync(agent, 6000)?.since).toBe(new Date(5000).toISOString());
  });

  it("resets only on reason identity transitions and resumes the actual pending tool", () => {
    const tracker = new AgentWaitTracker();
    const agent = {
      lifecycle: "running",
      activeTurnId: "turn",
      pendingPermissions: new Map<string, AgentPermissionRequest>(),
    };
    expect(tracker.sync(agent, 1000)?.reason).toBe("provider");
    tracker.event(agent, tool("a", "running"), 2000);
    expect(tracker.sync(agent, 3000)).toMatchObject({
      reason: "tool",
      detail: "shell",
      since: new Date(2000).toISOString(),
    });
    tracker.event(agent, tool("a", "running"), 4000);
    expect(tracker.sync(agent, 4000)?.since).toBe(new Date(2000).toISOString());
    agent.pendingPermissions.set("p", permission("p"));
    expect(tracker.sync(agent, 5000)?.reason).toBe("permission");
    agent.pendingPermissions.clear();
    expect(tracker.sync(agent, 6000)).toMatchObject({
      reason: "tool",
      since: new Date(6000).toISOString(),
    });
    tracker.event(agent, tool("a", "completed"), 7000);
    expect(tracker.sync(agent, 7000)).toMatchObject({
      reason: "provider",
      since: new Date(7000).toISOString(),
    });
  });

  it("distinguishes questions, changes request identity, and ignores late tools from old turns", () => {
    const tracker = new AgentWaitTracker();
    const agent = {
      lifecycle: "running",
      activeTurnId: "turn",
      pendingPermissions: new Map([["q", permission("q", "question")]]),
    };
    expect(tracker.sync(agent, 1000)?.reason).toBe("question");
    agent.pendingPermissions = new Map([["q2", permission("q2", "question")]]);
    expect(tracker.sync(agent, 2000)?.since).toBe(new Date(2000).toISOString());
    agent.pendingPermissions.clear();
    tracker.event(
      agent,
      { ...tool("old", "running"), turnId: "old-turn" } as AgentStreamEvent,
      3000,
    );
    expect(tracker.sync(agent, 3000)?.reason).toBe("provider");
  });

  it("reports admission queue, clears idle and acknowledged cancel, and starts a new turn cleanly", () => {
    const tracker = new AgentWaitTracker();
    const agent = {
      lifecycle: "running",
      activeTurnId: null as string | null,
      pendingPermissions: new Map<string, AgentPermissionRequest>(),
    };
    expect(tracker.sync(agent, 1000)?.reason).toBe("queue");
    agent.activeTurnId = "turn";
    expect(tracker.sync(agent, 2000)?.reason).toBe("provider");
    tracker.cancel(agent);
    expect(tracker.sync(agent, 3000)).toBeNull();
    agent.lifecycle = "idle";
    expect(tracker.sync(agent, 4000)).toBeNull();
    agent.lifecycle = "running";
    agent.activeTurnId = "next";
    expect(tracker.sync(agent, 5000)).toMatchObject({
      reason: "provider",
      since: new Date(5000).toISOString(),
    });
  });
});

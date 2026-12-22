import { expect, it, vi } from "vitest";
import { LarkChannelService } from "./lark-channel-service.js";

interface IdentityServiceHarness {
  handleIdentitySubstituteAgentEvent(agent: unknown): Promise<boolean>;
}

it("finishes an identity substitute task from a terminal agent event even if running was missed", async () => {
  const task = { id: "task", agentId: "agent", status: "running" };
  const deliver = vi.fn(async () => {});
  const service: IdentityServiceHarness = Object.assign(
    Object.create(LarkChannelService.prototype),
    {
      substituteTaskStore: { get: () => task, markCompleted: vi.fn() },
      identitySubstituteRelays: new Map([
        ["agent", { taskId: "task", hasSeenRunning: false, lastAssistantMessage: null }],
      ]),
      agentManager: {
        hasInFlightRun: vi.fn(() => false),
        getPendingPermissions: vi.fn(() => []),
        getLastAssistantMessage: vi.fn(async () => "final answer"),
      },
      deliverIdentityTask: deliver,
      autoArchiveSubstituteAgent: vi.fn(),
    },
  );
  expect(await service.handleIdentitySubstituteAgentEvent({ id: "agent", lifecycle: "idle" })).toBe(
    true,
  );
  expect(deliver).toHaveBeenCalledWith(
    "substitute",
    "task",
    "final answer",
    false,
    expect.objectContaining({ id: "task" }),
  );
});

it("finishes a group task from a terminal agent event without an in-flight run", async () => {
  const relay = {
    taskId: "task",
    sourceMessageId: "message",
    lastAssistantMessage: null,
    hasSeenRunning: false,
  };
  const complete = vi.fn(async () => {});
  const relays = new Map([["agent", relay]]);
  const service = Object.assign(Object.create(LarkChannelService.prototype), {
    pendingGroupMessageProcessorRelays: relays,
    agentManager: {
      hasInFlightRun: vi.fn(() => false),
      getPendingPermissions: vi.fn(() => []),
    },
    completeGroupMessageProcessorRelay: complete,
  }) as unknown as {
    handleGroupMessageProcessorAgentEvent(agent: unknown, relay: unknown): Promise<void>;
  };
  await service.handleGroupMessageProcessorAgentEvent({ id: "agent", lifecycle: "idle" }, relay);
  expect(complete).toHaveBeenCalledWith(
    expect.objectContaining({ id: "agent" }),
    expect.objectContaining({ taskId: "task" }),
  );
  expect(relays.size).toBe(0);
});

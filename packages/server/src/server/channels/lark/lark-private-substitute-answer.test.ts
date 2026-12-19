import { describe, expect, test, vi } from "vitest";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentPermissionRequest } from "../../agent/agent-sdk-types.js";
import {
  LARK_SUBSTITUTE_SKIP_ANSWER,
  LarkPrivateSubstituteAnswerWaiter,
} from "./lark-private-substitute-answer.js";

function agentState(id: string, lifecycle: "idle" | "running" | "error", lastError?: string) {
  return {
    type: "agent_state" as const,
    agent: {
      id,
      lifecycle,
      lastError,
    },
  } as Parameters<LarkPrivateSubstituteAnswerWaiter["handle"]>[0];
}

describe("LarkPrivateSubstituteAnswerWaiter", () => {
  test("resolves the generated answer only after the agent run completes", async () => {
    const waiter = new LarkPrivateSubstituteAnswerWaiter();
    const agentManager = {
      getLastAssistantMessage: vi.fn(async () => "最终答案"),
      getPendingPermissions: vi.fn(() => []),
    } as unknown as Pick<AgentManager, "getLastAssistantMessage" | "getPendingPermissions">;
    const answer = waiter.wait("agent-1", null);

    expect(await waiter.handle(agentState("agent-1", "running"), agentManager)).toBe(true);
    expect(await waiter.handle(agentState("agent-1", "idle"), agentManager)).toBe(true);

    await expect(answer).resolves.toEqual({ kind: "answer", text: "最终答案" });
  });

  test("turns the exact question-policy sentinel into a skipped decision", async () => {
    const waiter = new LarkPrivateSubstituteAnswerWaiter();
    const agentManager = {
      getLastAssistantMessage: vi.fn(async () => LARK_SUBSTITUTE_SKIP_ANSWER),
      getPendingPermissions: vi.fn(() => []),
    } as unknown as Pick<AgentManager, "getLastAssistantMessage" | "getPendingPermissions">;
    const answer = waiter.wait("agent-1", null);

    await waiter.handle(agentState("agent-1", "running"), agentManager);
    await waiter.handle(agentState("agent-1", "idle"), agentManager);

    await expect(answer).resolves.toEqual({ kind: "skip", reason: null });
  });

  test("keeps the specific rule reason attached to a skipped decision", async () => {
    const waiter = new LarkPrivateSubstituteAnswerWaiter();
    const agentManager = {
      getLastAssistantMessage: vi.fn(
        async () =>
          "<paseo-no-substitute-answer>命中的是允许规则未匹配：该请求要求执行写操作。</paseo-no-substitute-answer>",
      ),
      getPendingPermissions: vi.fn(() => []),
    } as unknown as Pick<AgentManager, "getLastAssistantMessage" | "getPendingPermissions">;
    const answer = waiter.wait("agent-1", null);

    await waiter.handle(agentState("agent-1", "running"), agentManager);
    await waiter.handle(agentState("agent-1", "idle"), agentManager);

    await expect(answer).resolves.toEqual({
      kind: "skip",
      reason: "命中的是允许规则未匹配：该请求要求执行写操作。",
    });
  });

  test.each(["plan", "question", "tool"] as const)(
    "retains a private answer through idle while a %s interaction is pending",
    async (kind) => {
      const waiter = new LarkPrivateSubstituteAnswerWaiter();
      const agentManager = {
        getLastAssistantMessage: vi.fn(async () => "The plan is ready"),
        getPendingPermissions: vi.fn((): AgentPermissionRequest[] => [
          { id: "checkpoint", provider: "codex", kind, name: "Approve" },
        ]),
      };
      const answer = waiter.wait("agent-1", null);
      const settled = vi.fn();
      void answer.then(settled);
      await waiter.handle(agentState("agent-1", "running"), agentManager);
      await waiter.handle(agentState("agent-1", "idle"), agentManager);
      expect(waiter.hasPending("agent-1")).toBe(true);
      expect(agentManager.getLastAssistantMessage).not.toHaveBeenCalled();
      expect(settled).not.toHaveBeenCalled();
      agentManager.getPendingPermissions.mockReturnValue([]);
      await waiter.handle(agentState("agent-1", "idle"), agentManager);
      expect(waiter.hasPending("agent-1")).toBe(true);
      await waiter.handle(agentState("agent-1", "running"), agentManager);
      agentManager.getLastAssistantMessage.mockResolvedValue("Implemented answer");
      await waiter.handle(agentState("agent-1", "idle"), agentManager);
      await expect(answer).resolves.toEqual({ kind: "answer", text: "Implemented answer" });
    },
  );

  test("retains an approval that becomes pending during final message lookup", async () => {
    const waiter = new LarkPrivateSubstituteAnswerWaiter();
    let finishLookup!: (text: string) => void;
    const agentManager = {
      getLastAssistantMessage: vi.fn(
        () =>
          new Promise<string>((resolve) => {
            finishLookup = resolve;
          }),
      ),
      getPendingPermissions: vi.fn((): AgentPermissionRequest[] => []),
    };
    const answer = waiter.wait("agent-1", null);
    const settled = vi.fn();
    void answer.then(settled);
    await waiter.handle(agentState("agent-1", "running"), agentManager);
    const finishing = waiter.handle(agentState("agent-1", "idle"), agentManager);
    agentManager.getPendingPermissions.mockReturnValue([
      { id: "checkpoint", provider: "codex", kind: "plan", name: "Approve" },
    ]);
    finishLookup("The plan is ready");
    await finishing;
    expect(waiter.hasPending("agent-1")).toBe(true);
    expect(settled).not.toHaveBeenCalled();
    agentManager.getPendingPermissions.mockReturnValue([]);
    await waiter.handle(agentState("agent-1", "running"), agentManager);
    agentManager.getLastAssistantMessage.mockResolvedValue("Actual answer");
    await waiter.handle(agentState("agent-1", "idle"), agentManager);
    await expect(answer).resolves.toEqual({ kind: "answer", text: "Actual answer" });
  });

  test("cancels a private waiter while final message lookup is still pending", async () => {
    const waiter = new LarkPrivateSubstituteAnswerWaiter();
    let finishLookup!: (text: string) => void;
    const agentManager = {
      getLastAssistantMessage: vi.fn(
        () =>
          new Promise<string>((resolve) => {
            finishLookup = resolve;
          }),
      ),
      getPendingPermissions: vi.fn(() => []),
    };
    const answer = waiter.wait("agent-1", null);
    const outcome = answer.then(
      (result) => result,
      (error: Error) => error.message,
    );
    await waiter.handle(agentState("agent-1", "running"), agentManager);
    const finishing = waiter.handle(agentState("agent-1", "idle"), agentManager);
    waiter.cancel("agent-1", new Error("Source recalled"));
    finishLookup("Late answer");
    await finishing;
    expect(await outcome).toBe("Source recalled");
    expect(waiter.hasPending("agent-1")).toBe(false);
  });
});

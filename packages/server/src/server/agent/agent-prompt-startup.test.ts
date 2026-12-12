import { expect, test, vi } from "vitest";
import { startAgentRun } from "./agent-prompt.js";
import type { AgentRunController } from "./agent-prompt.js";
import { AgentRunState, type ForegroundPromptStart } from "./agent-run-state.js";
import type { AgentStreamEvent } from "./agent-sdk-types.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

function controller(iterator: AsyncGenerator<AgentStreamEvent>, replacement = false) {
  const runs = new AgentRunState();
  const owned = (start?: ForegroundPromptStart) => {
    const run = runs.createPendingRun("agent");
    start?.bind(run);
    return (async function* () {
      try {
        for await (const event of iterator) {
          if (event.type === "turn_started")
            runs.settleForegroundStart(run, { status: "started", turnId: event.turnId! });
          yield event;
        }
      } catch (error) {
        runs.settleForegroundStart(run, {
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      } finally {
        runs.settleForegroundRun("agent", run.token);
      }
    })();
  };
  return {
    getAgent: () => ({
      provider: "claude",
      activeForegroundTurnId: replacement ? "old-turn" : null,
    }),
    tryRunOutOfBand: async () => false,
    reloadStalePluginSession: async () => {},
    hasInFlightRun: () => replacement,
    streamAgent: (_id, _prompt, _options, start) => owned(start),
    replaceAgentRun: async (_id, _prompt, _options, start) => owned(start),
    steerOrReplaceActiveTurn: async (_id, _prompt, _options, start) => ({
      status: "replaced",
      iterator: owned(start),
    }),
  } as AgentRunController;
}

test.each([false, true])(
  "opt-in startup rejects asynchronous iterator failure (replacement: %s)",
  async (replacement) => {
    let reject!: (error: Error) => void;
    const gate = new Promise<void>((_resolve, fail) => {
      reject = fail;
    });
    const iterator = (async function* () {
      await gate;
      yield { type: "turn_started", provider: "claude", turnId: "new-turn" } as const;
    })();
    const options = { awaitStartup: true, replaceRunning: true };
    const dispatch = startAgentRun(
      controller(iterator, replacement),
      "agent",
      "prompt",
      createTestLogger(),
      options,
    );
    const rejected = expect(dispatch).rejects.toThrow("provider startup failed");
    reject(new Error("provider startup failed"));
    await rejected;
  },
);

test("opt-in startup waits for the iterator's accepted event, not preceding turn liveness", async () => {
  let accept!: () => void;
  const gate = new Promise<void>((resolve) => {
    accept = resolve;
  });
  const iterator = (async function* () {
    yield {
      type: "timeline",
      provider: "claude",
      item: { type: "assistant_message", text: "not acceptance" },
    } as const;
    await gate;
    yield { type: "turn_started", provider: "claude", turnId: "new-turn" } as const;
  })();
  const options = { awaitStartup: true, replaceRunning: true };
  const dispatch = startAgentRun(
    controller(iterator, true),
    "agent",
    "prompt",
    createTestLogger(),
    options,
  );
  let settled = false;
  void dispatch.then(() => {
    settled = true;
    return undefined;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(settled).toBe(false);
  accept();
  await expect(dispatch).resolves.toEqual({
    disposition: "turn_started",
    started: expect.any(Promise),
  });
});

test("ordinary prompt dispatch still returns before asynchronous startup failure", async () => {
  let reject!: (error: Error) => void;
  const gate = new Promise<void>((_resolve, fail) => {
    reject = fail;
  });
  const iterator = (async function* () {
    await gate;
    yield { type: "turn_started", provider: "claude", turnId: "new-turn" } as const;
  })();
  const result = await startAgentRun(controller(iterator), "agent", "prompt", createTestLogger());
  expect(result).toEqual({ disposition: "turn_started", started: expect.any(Promise) });
  if (result.disposition !== "turn_started") throw new Error("Expected a foreground run");
  const failed = expect(result.started).rejects.toThrow("late provider failure");
  reject(new Error("late provider failure"));
  await failed;
});

test("accepted same-turn steer stays immediate with startup waiting enabled", async () => {
  const manager = controller((async function* () {})(), true);
  manager.steerOrReplaceActiveTurn = vi.fn(async () => ({ status: "steered" }));
  const options = { awaitStartup: true, activeTurnBehavior: "steer" as const };
  await expect(
    startAgentRun(manager, "agent", "prompt", createTestLogger(), options),
  ).resolves.toEqual({ disposition: "steered" });
});

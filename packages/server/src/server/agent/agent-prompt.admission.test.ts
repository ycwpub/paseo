import { expect, test, vi } from "vitest";
import { startAgentRun, type AgentRunController } from "./agent-prompt.js";
import { PromptAdmission } from "./prompt-admission.js";
import { AgentRunState, type ForegroundPromptStart } from "./agent-run-state.js";
import type { AgentStreamEvent } from "./agent-sdk-types.js";
import { createStub } from "../test-utils/class-mocks.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function controller(): AgentRunController {
  return createStub<AgentRunController>({
    getAgent: () => null,
    tryRunOutOfBand: vi.fn(async () => false),
    hasInFlightRun: vi.fn(() => false),
    reloadStalePluginSession: vi.fn(async () => false),
    reloadAgentSession: vi.fn(async () => undefined),
    streamAgent: vi.fn(async function* () {}),
    replaceAgentRun: vi.fn(async () => (async function* () {})()),
    steerOrReplaceActiveTurn: vi.fn(async () => ({ status: "steered" as const })),
  });
}

test.each(["admission", "caller"] as const)(
  "already canceled %s prevents even attempting out-of-band dispatch",
  async (cancellation) => {
    const manager = controller();
    const admission = new PromptAdmission(60_000);
    const caller = new AbortController();
    const reason = new Error("already canceled");
    if (cancellation === "admission") admission.abort(reason);
    else caller.abort(reason);
    try {
      await expect(
        startAgentRun(manager, "agent", "/goal pause", createTestLogger(), {
          admission,
          runOptions: { startupSignal: caller.signal },
        }),
      ).rejects.toBe(reason);
      expect(manager.tryRunOutOfBand).not.toHaveBeenCalled();
    } finally {
      admission.dispose();
    }
  },
);

test.each(["admission", "caller"] as const)(
  "%s cancellation rejects late out-of-band acceptance without canceling shared lookup",
  async (cancellation) => {
    const manager = controller();
    const admission = new PromptAdmission(60_000);
    const caller = new AbortController();
    const lookup = gate();
    let accepted = false;
    let lookupFinished = false;
    manager.tryRunOutOfBand = vi.fn(async (_id, _prompt, _options, onAccepted) => {
      await lookup.promise;
      lookupFinished = true;
      onAccepted?.();
      accepted = true;
      return true;
    });
    const onDispatch = vi.fn();
    let settled = false;
    const outcome = startAgentRun(manager, "agent", "/goal pause", createTestLogger(), {
      admission,
      runOptions: { startupSignal: caller.signal },
      onDispatch,
    }).then(
      (result) => {
        settled = true;
        return { result, error: undefined };
      },
      (error: unknown) => {
        settled = true;
        return { result: undefined, error };
      },
    );
    const reason = new Error("sender canceled");
    if (cancellation === "admission") admission.abort(reason);
    else caller.abort(reason);
    try {
      await vi.waitFor(() => expect(settled).toBe(true));
      expect(lookupFinished).toBe(false);
      expect((await outcome).error).toBe(reason);
      lookup.release();
      await vi.waitFor(() => expect(lookupFinished).toBe(true));
      expect(accepted).toBe(false);
      expect(onDispatch).not.toHaveBeenCalled();
      expect(manager.streamAgent).not.toHaveBeenCalled();
      expect(manager.replaceAgentRun).not.toHaveBeenCalled();
    } finally {
      lookup.release();
      admission.dispose();
    }
  },
);

test("withdrawal still fences late out-of-band acceptance", async () => {
  const manager = controller();
  const lookup = gate();
  let active = true;
  const onDispatch = vi.fn();
  manager.tryRunOutOfBand = vi.fn(async (_id, _prompt, _options, onAccepted) => {
    await lookup.promise;
    onAccepted?.();
    return true;
  });
  const dispatch = startAgentRun(manager, "agent", "/goal pause", createTestLogger(), {
    admit: () => active,
    onDispatch,
  });
  const rejected = expect(dispatch).rejects.toThrow("Queued agent message was withdrawn");
  active = false;
  lookup.release();
  await rejected;
  expect(onDispatch).not.toHaveBeenCalled();
});

test("accepted out-of-band commands leave the active foreground turn alone", async () => {
  const manager = controller();
  manager.hasInFlightRun = vi.fn(() => true);
  manager.tryRunOutOfBand = vi.fn(async (_id, _prompt, _options, onAccepted) => {
    onAccepted?.();
    return true;
  });
  const onDispatch = vi.fn();
  await expect(
    startAgentRun(manager, "agent", "/goal pause", createTestLogger(), {
      awaitStartup: true,
      replaceRunning: true,
      onDispatch,
    }),
  ).resolves.toEqual({ disposition: "out_of_band" });
  expect(onDispatch).toHaveBeenCalledExactlyOnceWith("out_of_band");
  expect(manager.replaceAgentRun).not.toHaveBeenCalled();
  expect(manager.streamAgent).not.toHaveBeenCalled();
});

test("caller startupSignal stays effective while admission waits for ForegroundPromptStart", async () => {
  const manager = controller();
  const admission = new PromptAdmission(60_000);
  const caller = new AbortController();
  const runState = new AgentRunState();
  const run = runState.createPendingRun("agent");
  const finish = gate();
  manager.streamAgent = vi.fn((_id, _prompt, options, start) => {
    expect(options?.startupSignal).toBeDefined();
    start!.bind(run);
    return (async function* (): AsyncGenerator<AgentStreamEvent> {
      await finish.promise;
      yield* [];
    })();
  });
  const outcome = startAgentRun(manager, "agent", "prompt", createTestLogger(), {
    admission,
    runOptions: { startupSignal: caller.signal },
  }).then(
    (result) => ({ result, error: undefined }),
    (error: unknown) => ({ result: undefined, error }),
  );
  try {
    await vi.waitFor(() => expect(manager.streamAgent).toHaveBeenCalledOnce());
    const reason = new Error("caller canceled startup");
    caller.abort(reason);
    runState.settleForegroundStart(run, { status: "started", turnId: "late-turn" });
    expect((await outcome).error).toBe(reason);
  } finally {
    admission.dispose();
    finish.release();
  }
});

test("canceled shared reload cannot dispatch a late foreground run", async () => {
  const manager = controller();
  const reload = gate();
  const admission = new PromptAdmission(60_000);
  manager.reloadStalePluginSession = vi.fn(async () => {
    await reload.promise;
    return false;
  });
  const onDispatch = vi.fn();
  const outcome = startAgentRun(manager, "agent", "prompt", createTestLogger(), {
    admission,
    onDispatch,
  }).catch((error: unknown) => error);
  await vi.waitFor(() => expect(manager.reloadStalePluginSession).toHaveBeenCalledOnce());
  const reason = new Error("canceled during reload");
  admission.abort(reason);
  expect(await outcome).toBe(reason);
  reload.release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(manager.streamAgent).not.toHaveBeenCalled();
  expect(onDispatch).not.toHaveBeenCalled();
});

test("ordinary dispatch preserves the sender's started promise and allowReplace false", async () => {
  const manager = controller();
  const runState = new AgentRunState();
  const run = runState.createPendingRun("agent");
  const finish = gate();
  let promptStart: ForegroundPromptStart | undefined;
  manager.steerOrReplaceActiveTurn = vi.fn(async (_id, _prompt, options, start) => {
    expect(options?.allowReplace).toBe(false);
    promptStart = start;
    start!.bind(run);
    return {
      status: "replaced",
      iterator: (async function* () {
        await finish.promise;
        yield* [];
      })(),
    };
  });
  try {
    const dispatch = await startAgentRun(manager, "agent", "prompt", createTestLogger(), {
      replaceRunning: false,
      activeTurnBehavior: "steer",
    });
    expect(dispatch.disposition).toBe("turn_started");
    if (dispatch.disposition !== "turn_started") throw new Error("Missing started result");
    expect(dispatch.started).toBe(promptStart!.started);
    runState.settleForegroundStart(run, { status: "started", turnId: "turn" });
    await expect(dispatch.started).resolves.toBeUndefined();
  } finally {
    finish.release();
  }
});

import { describe, expect, test, vi } from "vitest";
import { AgentStreamEventPayloadSchema } from "@getpaseo/protocol/messages";
import type { AgentSession, AgentStreamEvent } from "../agent-sdk-types.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { asInternals as castInternals, createStub } from "../../test-utils/class-mocks.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import { CodexAppServerClient } from "./codex/app-server-transport.js";
import type {
  CodexCommandLedger,
  CodexCommandTurnCompletions,
} from "./codex/command-terminal-state.js";
import { createFakeCodexAppServer } from "./codex/test-utils/fake-app-server.js";
import {
  asInternals,
  createConfig,
  createSession,
  deferred,
  startPublicSteeringSession,
  type CodexSessionTestAccess,
} from "./codex/test-utils/session-fixtures.js";

describe("Codex command terminal reconciliation", () => {
  function testInternals<T>(session: AgentSession): CodexSessionTestAccess & T {
    return asInternals(session as Parameters<typeof asInternals>[0]) as CodexSessionTestAccess & T;
  }

  function captureCommandEvents() {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    return { session, events };
  }

  function commandRows(events: AgentStreamEvent[]) {
    return events.flatMap((event) =>
      event.type === "timeline" && event.item.type === "tool_call" ? [event.item] : [],
    );
  }

  function completedCommand(overrides: Record<string, unknown> = {}) {
    return {
      id: "command-terminal",
      type: "commandExecution",
      command: "printf result",
      cwd: "/workspace/project",
      status: "completed",
      aggregatedOutput: "result",
      exitCode: 0,
      ...overrides,
    };
  }

  test.each(
    ["canonical", "legacy"].flatMap((source) =>
      ["identified", "awaiting-native-id"].map((identification) => ({ source, identification })),
    ),
  )(
    "SPEC completes a command-free plan with $source missing-ID terminal after plan-only history while B is $identification",
    ({ source, identification }) => {
      const session = createSession({ featureValues: { plan_mode: true } });
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      asInternals(session).handleNotification("turn/started", {
        threadId: "test-thread",
        turn: { id: "native-plan-A" },
      });
      asInternals(session).handleNotification("turn/plan/updated", {
        plan: [{ step: "Original plan", status: "pending" }],
      });
      asInternals(session).handleNotification("turn/completed", {
        threadId: "test-thread",
        turn: { id: "native-plan-A", status: "completed" },
      });
      expect(session.getPendingPermissions()).toEqual([
        expect.objectContaining({ input: { plan: "- Original plan" } }),
      ]);

      session.activeForegroundTurnId = "foreground-B";
      if (identification === "identified") {
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-plan-B" },
        });
      }
      asInternals(session).handleNotification("turn/plan/updated", {
        plan: [{ step: "Revised plan", status: "pending" }],
      });
      asInternals(session).handleNotification("thread/tokenUsage/updated", {
        threadId: "test-thread",
        tokenUsage: { last: { inputTokens: 777, outputTokens: 33 } },
      });
      if (source === "canonical") {
        asInternals(session).handleNotification("turn/completed", {
          threadId: "test-thread",
          turn: { status: "completed" },
        });
      } else {
        asInternals(session).handleNotification("codex/event/task_complete", {
          threadId: "test-thread",
          msg: { type: "task_complete" },
        });
      }

      expect(session.getPendingPermissions()).toEqual([
        expect.objectContaining({ input: { plan: "- Revised plan" } }),
      ]);
      expect(events.filter((event) => event.type === "turn_completed")).toEqual([
        expect.objectContaining({ turnId: "test-turn" }),
        expect.objectContaining({
          turnId: "foreground-B",
          usage: { inputTokens: 777, outputTokens: 33 },
        }),
      ]);
      expect(session.activeForegroundTurnId).toBeNull();
    },
  );

  describe("turn-less command attribution", registerTurnlessCommandAttributionTests);

  function registerTurnlessCommandAttributionTests() {
    const formats = ["legacy", "canonical"] as const;
    const formatPairs = formats.flatMap((delta) =>
      formats.map((terminalFormat) => ({ delta, terminal: terminalFormat })),
    );

    function notify(session: AgentSession, method: string, params: unknown) {
      asInternals(session as Parameters<typeof asInternals>[0]).handleNotification(method, params);
    }

    function outputDelta(
      session: AgentSession,
      source: string,
      output: string,
      threadId = "test-thread",
      turnId?: string,
    ) {
      if (source === "legacy") {
        notify(session, "codex/event/exec_command_output_delta", {
          threadId,
          turnId,
          msg: {
            type: "exec_command_output_delta",
            call_id: "command-terminal",
            chunk: Buffer.from(output).toString("base64"),
          },
        });
      } else {
        notify(session, "item/commandExecution/outputDelta", {
          threadId,
          turnId,
          itemId: "command-terminal",
          delta: output,
        });
      }
    }

    function started(
      session: AgentSession,
      source: string,
      threadId = "test-thread",
      turnId?: string,
    ) {
      if (source === "legacy") {
        notify(session, "codex/event/exec_command_begin", {
          threadId,
          turnId,
          msg: {
            type: "exec_command_begin",
            call_id: "command-terminal",
            command: "printf result",
            cwd: "/workspace/project",
          },
        });
      } else {
        notify(session, "item/started", {
          threadId,
          turnId,
          item: completedCommand({
            status: "inProgress",
            exitCode: null,
            aggregatedOutput: null,
          }),
        });
      }
    }

    function terminal(
      session: AgentSession,
      source: string,
      threadId = "test-thread",
      turnId?: string,
    ) {
      if (source === "legacy") {
        notify(session, "codex/event/exec_command_end", {
          threadId,
          turnId,
          msg: {
            type: "exec_command_end",
            call_id: "command-terminal",
            command: "printf result",
            cwd: "/workspace/project",
            exit_code: 7,
          },
        });
      } else {
        notify(session, "item/completed", {
          threadId,
          turnId,
          item: completedCommand({ aggregatedOutput: null, exitCode: 7 }),
        });
      }
    }

    function states(session: AgentSession) {
      return [
        ...castInternals<{
          commandStates: CodexCommandLedger;
        }>(session).commandStates.values(),
      ];
    }

    test.each(
      formatPairs.flatMap(({ delta, terminal: terminalFormat }) =>
        ["command", "timer"].map((release) => ({ delta, terminal: terminalFormat, release })),
      ),
    )(
      "SPEC binds pre-identification $delta activity to A before $release release and $terminal B reuse",
      async ({ delta, terminal: terminalSource, release }) => {
        vi.useFakeTimers();
        try {
          const { session, events } = captureCommandEvents();
          outputDelta(session, delta, "A output");
          started(session, delta);
          expect(states(session)).toEqual([
            expect.objectContaining({ turnId: null, started: true, completed: false }),
          ]);
          notify(session, "turn/started", {
            threadId: "test-thread",
            turn: { id: "native-A" },
          });
          expect
            .soft(states(session))
            .toEqual([
              expect.objectContaining({ turnId: "native-A", started: true, completed: false }),
            ]);
          notify(session, "turn/completed", {
            threadId: "test-thread",
            turn: { id: "native-A", status: "completed", items: [] },
          });
          expect.soft(events.filter((event) => event.type === "turn_completed")).toEqual([]);
          await vi.advanceTimersByTimeAsync(99);
          expect.soft(session.activeForegroundTurnId).toBe("test-turn");
          if (release === "command") terminal(session, terminalSource, "test-thread", "native-A");
          else await vi.advanceTimersByTimeAsync(1);
          expect(session.activeForegroundTurnId).toBeNull();
          expect(events.map((event) => event.type)).toEqual([
            "timeline",
            "turn_started",
            ...(release === "command" ? ["timeline"] : []),
            "turn_completed",
          ]);
          if (release === "command") {
            expect(events.at(-2)).toMatchObject({
              turnId: "test-turn",
              item: { status: "failed", detail: { output: "A output", exitCode: 7 } },
            });
          } else {
            expect(commandRows(events)).toEqual([
              expect.objectContaining({ status: "running", error: null }),
            ]);
          }
          expect(events.at(-1)).toMatchObject({ type: "turn_completed", turnId: "test-turn" });

          session.activeForegroundTurnId = "foreground-B";
          notify(session, "turn/started", {
            threadId: "test-thread",
            turn: { id: "native-B" },
          });
          started(session, terminalSource, "test-thread", "native-B");
          expect.soft(events.at(-1)).toMatchObject({
            turnId: "foreground-B",
            item: { status: "running" },
          });
          outputDelta(session, delta, "B output", "test-thread", "native-B");
          terminal(session, terminalSource, "test-thread", "native-B");
          expect.soft(events.at(-1)).toMatchObject({
            turnId: "foreground-B",
            item: { status: "failed", detail: { output: "B output", exitCode: 7 } },
          });
          if (release === "timer") {
            terminal(session, terminalSource, "test-thread", "native-A");
            expect(events.at(-1)).toMatchObject({
              turnId: "test-turn",
              item: { status: "failed", detail: { output: "A output", exitCode: 7 } },
            });
          }
          expect(states(session)).toEqual([
            expect.objectContaining({ turnId: "native-A", completed: true }),
            expect.objectContaining({ turnId: "native-B", completed: true }),
          ]);
          expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
          expect(session.activeForegroundTurnId).toBe("foreground-B");
          expect(vi.getTimerCount()).toBe(0);
        } finally {
          vi.useRealTimers();
        }
      },
    );

    test.each(formats)(
      "SPEC does not bind child activity or completed unscoped %s commands at root identification",
      (source) => {
        const { session, events } = captureCommandEvents();
        notify(session, "item/completed", {
          threadId: "test-thread",
          item: {
            type: "subAgentActivity",
            id: "spawn-command-child",
            kind: "started",
            agentThreadId: "command-child",
            agentPath: "/root/command-child",
          },
        });
        outputDelta(session, source, "child output", "command-child");
        started(session, source, "command-child");
        terminal(session, source);
        const rootTerminal = commandRows(events).find((item) => item.callId === "command-terminal");
        notify(session, "turn/started", {
          threadId: "test-thread",
          turn: { id: "native-A" },
        });
        expect(states(session)).toEqual([
          expect.objectContaining({
            threadId: "command-child",
            turnId: null,
            completed: false,
            outputDeltas: ["child output"],
          }),
          expect.objectContaining({ threadId: "test-thread", turnId: null, completed: true }),
        ]);
        notify(session, "turn/started", {
          threadId: "command-child",
          turn: { id: "child-turn" },
        });
        expect(states(session).every((state) => state.turnId === null)).toBe(true);
        started(session, source, "test-thread", "native-A");
        outputDelta(session, source, "A output", "test-thread", "native-A");
        terminal(session, source, "test-thread", "native-A");
        expect(commandRows(events).filter((item) => item.callId === "command-terminal")).toEqual([
          rootTerminal,
          expect.objectContaining({ status: "running" }),
          expect.objectContaining({
            status: "failed",
            detail: expect.objectContaining({ output: "A output", exitCode: 7 }),
          }),
        ]);
        expect(states(session).at(-1)).toMatchObject({ turnId: "native-A", completed: true });
        expect(session.activeForegroundTurnId).toBe("test-turn");
      },
    );

    test.each(
      formatPairs.flatMap((pair) =>
        ["during-grace", "after-grace"].map((arrival) => ({
          delta: pair.delta,
          terminal: pair.terminal,
          arrival,
        })),
      ),
    )(
      "keeps unique $delta output and $terminal terminal on A $arrival after idle interrupt",
      async ({ delta, terminal: terminalSource, arrival }) => {
        const appServer = createFakeCodexAppServer({
          "turn/interrupt": () => ({
            __jsonRpcError: { code: -32600, message: "no active turn to interrupt" },
          }),
        });
        const { session, paseoTurnId } = await startPublicSteeringSession(appServer);
        const internals = castInternals<{
          currentTurnId: string | null;
          activeForegroundTurnId: string | null;
          commandTurnCompletions: CodexCommandTurnCompletions<unknown>;
        }>(session);
        const events: AgentStreamEvent[] = [];
        session.subscribe((event) => events.push(event));
        vi.useFakeTimers();
        try {
          started(session, "canonical", "thread-1", "native-A");
          notify(session, "turn/completed", {
            threadId: "thread-1",
            turn: { id: "native-A", status: "completed", items: [] },
          });
          await session.interrupt();
          expect(internals.activeForegroundTurnId).toBeNull();
          expect(appServer.requests()).toContainEqual(
            expect.objectContaining({
              method: "turn/interrupt",
              params: { threadId: "thread-1", turnId: "native-A" },
            }),
          );
          const startedB = await session.startTurn("second");
          notify(session, "turn/started", {
            threadId: "thread-1",
            turn: { id: "native-B" },
          });
          notify(session, "item/started", {
            threadId: "thread-1",
            turnId: "native-B",
            item: { id: "B-compaction", type: "contextCompaction" },
          });
          notify(session, "thread/tokenUsage/updated", {
            threadId: "thread-1",
            turnId: "native-B",
            tokenUsage: { last: { inputTokens: 777, outputTokens: 33 } },
          });
          await vi.advanceTimersByTimeAsync(arrival === "during-grace" ? 99 : 100);
          outputDelta(session, delta, "dGVzdA==", "thread-1");
          outputDelta(session, delta, "\nA late", "thread-1");
          terminal(session, terminalSource, "thread-1");

          expect.soft(states(session)).toEqual([
            expect.objectContaining({
              turnId: "native-A",
              completed: true,
              outputDeltas: [],
            }),
          ]);
          expect.soft(events.filter((event) => event.type === "timeline")).toEqual([
            expect.objectContaining({
              turnId: paseoTurnId,
              item: expect.objectContaining({ callId: "command-terminal", status: "running" }),
            }),
            expect.objectContaining({
              turnId: startedB.turnId,
              item: { type: "compaction", status: "loading" },
            }),
            expect.objectContaining({
              turnId: paseoTurnId,
              item: expect.objectContaining({
                callId: "command-terminal",
                status: "failed",
                detail: expect.objectContaining({ output: "dGVzdA==\nA late", exitCode: 7 }),
              }),
            }),
          ]);
          const afterTerminal = [...events];
          outputDelta(session, delta, "duplicate late output", "thread-1");
          terminal(session, terminalSource, "thread-1");
          expect.soft(events).toEqual(afterTerminal);
          expect(internals.currentTurnId).toBe("native-B");
          expect(internals.activeForegroundTurnId).toBe(startedB.turnId);
          expect(events.filter((event) => event.type === "turn_completed")).toEqual([
            expect.objectContaining({ turnId: paseoTurnId, usage: undefined }),
          ]);
          notify(session, "turn/completed", {
            threadId: "thread-1",
            turn: { id: "native-B", status: "completed", items: [] },
          });
          expect(events.filter((event) => event.type === "turn_completed")).toEqual([
            expect.objectContaining({ turnId: paseoTurnId, usage: undefined }),
            expect.objectContaining({
              turnId: startedB.turnId,
              usage: { inputTokens: 777, outputTokens: 33 },
            }),
          ]);
          expect(
            events.filter((event) => event.type === "timeline" && event.item.type === "compaction"),
          ).toEqual([
            expect.objectContaining({
              turnId: startedB.turnId,
              item: { type: "compaction", status: "loading" },
            }),
            expect.objectContaining({
              turnId: startedB.turnId,
              item: { type: "compaction", status: "completed" },
            }),
          ]);
          expect(
            appServer.requests().filter((request) => request.method === "thread/compact/start"),
          ).toEqual([]);
          expect([...internals.commandTurnCompletions.pendingNotifications()]).toEqual([]);
          appServer.assertNoErrors();
        } finally {
          await session.close();
          vi.useRealTimers();
        }
      },
    );

    test.each(formatPairs)(
      "rejects ambiguous $delta output and $terminal terminal without polluting reused B",
      ({ delta, terminal: terminalSource }) => {
        const { session, events } = captureCommandEvents();
        session.activeForegroundTurnId = "foreground-A";
        notify(session, "turn/started", {
          threadId: "test-thread",
          turn: { id: "native-A" },
        });
        outputDelta(session, delta, "A scoped", "test-thread", "native-A");
        session.activeForegroundTurnId = "foreground-B";
        notify(session, "turn/started", {
          threadId: "test-thread",
          turn: { id: "native-B" },
        });
        started(session, "canonical", "test-thread", "native-B");
        outputDelta(session, delta, "B scoped", "test-thread", "native-B");
        const beforeAmbiguous = [...events];
        outputDelta(session, delta, "A ambiguous late");
        terminal(session, terminalSource);
        expect(events).toEqual(beforeAmbiguous);
        expect
          .soft(states(session).map((state) => state.outputDeltas))
          .toEqual([["A scoped"], ["B scoped"]]);
        terminal(session, terminalSource, "test-thread", "native-A");
        terminal(session, terminalSource, "test-thread", "native-B");
        expect(events.filter((event) => event.type === "timeline")).toEqual([
          expect.objectContaining({
            turnId: "foreground-B",
            item: expect.objectContaining({ status: "running" }),
          }),
          expect.objectContaining({
            turnId: "foreground-A",
            item: expect.objectContaining({
              status: "failed",
              detail: expect.objectContaining({ output: "A scoped", exitCode: 7 }),
            }),
          }),
          expect.objectContaining({
            turnId: "foreground-B",
            item: expect.objectContaining({
              status: "failed",
              detail: expect.objectContaining({ output: "B scoped", exitCode: 7 }),
            }),
          }),
        ]);
        expect(session.activeForegroundTurnId).toBe("foreground-B");
      },
    );

    test.each(
      formats.flatMap((source) =>
        ["buffered-only", "running", "completed"].map((retained) => ({ source, retained })),
      ),
    )(
      "rejects ambiguous $source started with $retained A and unstarted B",
      ({ source, retained }) => {
        const { session, events } = captureCommandEvents();
        outputDelta(session, "canonical", "A scoped", "test-thread", "native-A");
        if (retained === "running") started(session, "canonical", "test-thread", "native-A");
        if (retained === "completed") terminal(session, "canonical", "test-thread", "native-A");
        session.activeForegroundTurnId = "foreground-B";
        notify(session, "turn/started", {
          threadId: "test-thread",
          turn: { id: "native-B" },
        });
        outputDelta(session, "canonical", "B scoped", "test-thread", "native-B");
        const beforeAmbiguous = [...events];
        started(session, source);
        expect.soft(events).toEqual(beforeAmbiguous);
        expect(states(session).at(-1)).toMatchObject({
          turnId: "native-B",
          started: false,
          completed: false,
          outputDeltas: ["B scoped"],
        });
        started(session, source, "test-thread", "native-B");
        terminal(session, "canonical", "test-thread", "native-B");
        expect(commandRows(events).at(-1)).toMatchObject({
          status: "failed",
          detail: { output: "B scoped", exitCode: 7 },
        });
        expect(session.activeForegroundTurnId).toBe("foreground-B");
      },
    );

    test.each(
      formats.flatMap((source) =>
        ["running", "completed"].map((retained) => ({ source, retained })),
      ),
    )(
      "ignores unique late $source started for $retained A before B reuses the call",
      ({ source, retained }) => {
        const { session, events } = captureCommandEvents();
        started(session, "canonical", "test-thread", "native-A");
        if (retained === "completed") terminal(session, "canonical", "test-thread", "native-A");
        session.activeForegroundTurnId = "foreground-B";
        notify(session, "turn/started", {
          threadId: "test-thread",
          turn: { id: "native-B" },
        });
        const beforeLate = [...events];
        started(session, source);
        expect.soft(events).toEqual(beforeLate);
        expect.soft(states(session)).toHaveLength(1);
        started(session, source, "test-thread", "native-B");
        expect(events.at(-1)).toMatchObject({
          turnId: "foreground-B",
          item: { callId: "command-terminal", status: "running" },
        });
        terminal(session, "canonical");
        expect(commandRows(events).at(-1)?.status).toBe("running");
        terminal(session, "canonical", "test-thread", "native-B");
        expect(commandRows(events).at(-1)?.status).toBe("failed");
        expect(session.activeForegroundTurnId).toBe("foreground-B");
      },
    );

    test.each(formats)(
      "tags a unique buffered A's late %s started with A rather than B",
      (source) => {
        const { session, events } = captureCommandEvents();
        session.activeForegroundTurnId = "foreground-A";
        notify(session, "turn/started", {
          threadId: "test-thread",
          turn: { id: "native-A" },
        });
        outputDelta(session, "canonical", "A scoped", "test-thread", "native-A");
        notify(session, "turn/completed", {
          threadId: "test-thread",
          turn: { id: "native-A", status: "completed", items: [] },
        });
        session.activeForegroundTurnId = "foreground-B";
        notify(session, "turn/started", {
          threadId: "test-thread",
          turn: { id: "native-B" },
        });
        started(session, source);
        expect.soft(events.at(-1)).toMatchObject({
          turnId: "foreground-A",
          item: { callId: "command-terminal", status: "running" },
        });
        expect.soft(states(session)).toHaveLength(1);
        terminal(session, "canonical");
        expect(events.at(-1)).toMatchObject({
          turnId: "foreground-A",
          item: { status: "failed", detail: { output: "A scoped", exitCode: 7 } },
        });
        notify(session, "turn/completed", {
          threadId: "test-thread",
          turn: { id: "native-B", status: "completed", items: [] },
        });
        expect(session.activeForegroundTurnId).toBeNull();
        expect(events.at(-1)).toMatchObject({ type: "turn_completed", turnId: "foreground-B" });
      },
    );

    test.each(
      formats.flatMap((source) => ["output", "started"].map((binder) => ({ source, binder }))),
    )(
      "binds unique unfinished unscoped activity through turn-less $source $binder",
      ({ source, binder }) => {
        vi.useFakeTimers();
        try {
          const { session, events } = captureCommandEvents();
          outputDelta(session, source, "before identification");
          notify(session, "turn/started", {
            threadId: "test-thread",
            turn: { id: "native-unique" },
          });
          if (binder === "output") outputDelta(session, source, "\nafter identification");
          else started(session, source);
          expect
            .soft(states(session))
            .toEqual([expect.objectContaining({ turnId: "native-unique", completed: false })]);
          if (binder === "output") started(session, source);
          notify(session, "turn/completed", {
            threadId: "test-thread",
            turn: { id: "native-unique", status: "completed", items: [] },
          });
          expect.soft(events.filter((event) => event.type === "turn_completed")).toEqual([]);
          terminal(session, source);
          expect(commandRows(events).at(-1)).toMatchObject({
            status: "failed",
            detail: {
              output:
                binder === "output"
                  ? "before identification\nafter identification"
                  : "before identification",
              exitCode: 7,
            },
          });
          expect(events.at(-1)).toMatchObject({ type: "turn_completed", turnId: "test-turn" });
          expect(vi.getTimerCount()).toBe(0);
        } finally {
          vi.useRealTimers();
        }
      },
    );

    test.each(["already-identified", "later-identified"])(
      "keeps unique legacy call output compatible with a %s turn",
      (identification) => {
        const { session, events } = captureCommandEvents();
        const startTurn = () =>
          notify(session, "turn/started", {
            threadId: "test-thread",
            turn: { id: "native-unique" },
          });
        if (identification === "already-identified") startTurn();
        outputDelta(session, "legacy", "unique legacy output");
        if (identification === "later-identified") startTurn();
        started(session, "legacy", "test-thread", "native-unique");
        terminal(session, "canonical", "test-thread", "native-unique");
        expect(states(session)).toEqual([
          expect.objectContaining({ turnId: "native-unique", completed: true }),
        ]);
        expect(events.filter((event) => event.type === "timeline")).toEqual([
          expect.objectContaining({
            turnId: "test-turn",
            item: expect.objectContaining({ status: "running" }),
          }),
          expect.objectContaining({
            turnId: "test-turn",
            item: expect.objectContaining({
              status: "failed",
              detail: expect.objectContaining({ output: "unique legacy output", exitCode: 7 }),
            }),
          }),
        ]);
      },
    );
  }

  test.each(
    [
      { order: "canonical-first", release: "command" },
      { order: "canonical-first", release: "timer" },
      { order: "legacy-first", release: "command" },
      { order: "legacy-first", release: "timer" },
    ].flatMap(({ order, release }) =>
      [
        { status: "completed", terminalType: "turn_completed" },
        { status: "failed", terminalType: "turn_failed" },
        { status: "interrupted", terminalType: "turn_canceled" },
      ].map(({ status, terminalType }) => ({ status, terminalType, order, release })),
    ),
  )(
    "SPEC missing-ID canonical $status shares grace and dedup in $order order until $release",
    async ({ status, terminalType, order, release }) => {
      vi.useFakeTimers();
      try {
        const { session, events } = captureCommandEvents();
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-A" },
        });
        asInternals(session).handleNotification("item/started", {
          threadId: "test-thread",
          turnId: "native-A",
          item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
        });
        const canonicalCompletion = () =>
          asInternals(session).handleNotification("turn/completed", {
            threadId: "test-thread",
            turn: { status, error: { message: "authoritative failure" }, items: [] },
          });
        const legacyCompletion = () =>
          asInternals(session).handleNotification("codex/event/task_complete", {
            threadId: "test-thread",
            msg: { type: "task_complete" },
          });
        if (order === "canonical-first") {
          canonicalCompletion();
          legacyCompletion();
        } else {
          legacyCompletion();
          canonicalCompletion();
        }
        canonicalCompletion();
        expect.soft(events.filter((event) => event.type === terminalType)).toEqual([]);
        expect.soft(vi.getTimerCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(99);
        expect.soft(session.activeForegroundTurnId).toBe("test-turn");
        expect.soft(events.filter((event) => event.type === terminalType)).toEqual([]);
        if (release === "command") {
          asInternals(session).handleNotification("item/completed", {
            threadId: "test-thread",
            turnId: "native-A",
            item: completedCommand(),
          });
        } else {
          await vi.advanceTimersByTimeAsync(1);
        }
        canonicalCompletion();
        legacyCompletion();
        expect(events.map((event) => event.type)).toEqual([
          "turn_started",
          "timeline",
          ...(release === "command" ? ["timeline"] : []),
          terminalType,
        ]);
        expect(events.at(-1)).toMatchObject({
          type: terminalType,
          turnId: "test-turn",
          ...(status === "failed" ? { error: "authoritative failure" } : {}),
        });
        if (release === "timer") expect(commandRows(events).at(-1)?.status).toBe("running");
        expect(session.activeForegroundTurnId).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test.each(["during-grace", "after-grace"])(
    "SPEC rejects a missing-ID canonical duplicate after idle interrupt with B %s",
    async (arrival) => {
      const appServer = createFakeCodexAppServer({
        "turn/interrupt": () => ({
          __jsonRpcError: { code: -32600, message: "no active turn to interrupt" },
        }),
      });
      const { session, paseoTurnId } = await startPublicSteeringSession(appServer);
      const internals = testInternals<{
        currentTurnId: string | null;
        activeForegroundTurnId: string | null;
        handleNotification(method: string, params: unknown): void;
        commandTurnCompletions: CodexCommandTurnCompletions<unknown>;
      }>(session);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      vi.useFakeTimers();
      try {
        internals.handleNotification("item/started", {
          threadId: "thread-1",
          turnId: "native-A",
          item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
        });
        internals.handleNotification("turn/completed", {
          threadId: "thread-1",
          turn: { id: "native-A", status: "completed", items: [] },
        });
        await session.interrupt();
        expect(internals.activeForegroundTurnId).toBeNull();
        const startedB = await session.startTurn("second");
        internals.handleNotification("turn/started", {
          threadId: "thread-1",
          turn: { id: "native-B" },
        });
        internals.handleNotification("item/started", {
          threadId: "thread-1",
          turnId: "native-B",
          item: { id: "B-compaction", type: "contextCompaction" },
        });
        internals.handleNotification("thread/tokenUsage/updated", {
          threadId: "thread-1",
          turnId: "native-B",
          tokenUsage: { last: { inputTokens: 777, outputTokens: 33 } },
        });
        await vi.advanceTimersByTimeAsync(arrival === "during-grace" ? 99 : 100);
        const beforeDuplicate = [...events];
        const duplicate = () =>
          internals.handleNotification("turn/completed", {
            threadId: "thread-1",
            turn: { status: "completed", items: [] },
          });
        duplicate();
        duplicate();
        expect.soft(events).toEqual(beforeDuplicate);
        expect.soft(internals.currentTurnId).toBe("native-B");
        expect.soft(internals.activeForegroundTurnId).toBe(startedB.turnId);
        if (arrival === "during-grace") await vi.advanceTimersByTimeAsync(1);
        internals.handleNotification("item/completed", {
          threadId: "thread-1",
          turnId: "native-A",
          item: completedCommand(),
        });
        internals.handleNotification("turn/completed", {
          threadId: "thread-1",
          turn: { id: "native-B", status: "completed", items: [] },
        });
        expect(events.filter((event) => event.type === "turn_completed")).toEqual([
          expect.objectContaining({ turnId: paseoTurnId, usage: undefined }),
          expect.objectContaining({
            turnId: startedB.turnId,
            usage: { inputTokens: 777, outputTokens: 33 },
          }),
        ]);
        expect(
          events.filter((event) => event.type === "timeline" && event.item.type === "compaction"),
        ).toEqual([
          expect.objectContaining({
            turnId: startedB.turnId,
            item: expect.objectContaining({ status: "loading" }),
          }),
          expect.objectContaining({
            turnId: startedB.turnId,
            item: expect.objectContaining({ status: "completed" }),
          }),
        ]);
        expect([...internals.commandTurnCompletions.pendingNotifications()]).toEqual([]);
      } finally {
        vi.useRealTimers();
        await session.close();
        appServer.assertNoErrors();
      }
    },
  );

  test.each(["legacy", "canonical"])(
    "ignores an ambiguous turn-less %s command terminal after a call ID is reused",
    (source) => {
      const { session, events } = captureCommandEvents();
      session.activeForegroundTurnId = "foreground-A";
      asInternals(session).handleNotification("turn/started", {
        threadId: "test-thread",
        turn: { id: "native-A" },
      });
      asInternals(session).handleNotification("item/completed", {
        threadId: "test-thread",
        turnId: "native-A",
        item: completedCommand({ aggregatedOutput: "A output" }),
      });
      asInternals(session).handleNotification("turn/completed", {
        threadId: "test-thread",
        turn: { id: "native-A", status: "completed", items: [] },
      });
      session.activeForegroundTurnId = "foreground-B";
      asInternals(session).handleNotification("turn/started", {
        threadId: "test-thread",
        turn: { id: "native-B" },
      });
      asInternals(session).handleNotification("item/started", {
        threadId: "test-thread",
        turnId: "native-B",
        item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
      });
      if (source === "legacy") {
        asInternals(session).handleNotification("codex/event/exec_command_end", {
          threadId: "test-thread",
          msg: {
            type: "exec_command_end",
            call_id: "command-terminal",
            command: "printf result",
            exit_code: 0,
            aggregated_output: "A output",
          },
        });
      } else {
        asInternals(session).handleNotification("item/completed", {
          threadId: "test-thread",
          item: completedCommand({ aggregatedOutput: "A output" }),
        });
      }
      asInternals(session).handleNotification("item/completed", {
        threadId: "test-thread",
        turnId: "native-B",
        item: completedCommand({ aggregatedOutput: "B output", exitCode: 7 }),
      });

      expect(commandRows(events).map((item) => [item.status, item.detail])).toEqual([
        ["completed", expect.objectContaining({ output: "A output", exitCode: 0 })],
        ["running", expect.objectContaining({ command: "printf result" })],
        ["failed", expect.objectContaining({ output: "B output", exitCode: 7 })],
      ]);
      expect(session.activeForegroundTurnId).toBe("foreground-B");
    },
  );

  test("accepts a turn-less legacy command terminal with only one matching scope", () => {
    const { session, events } = captureCommandEvents();
    asInternals(session).handleNotification("turn/started", {
      threadId: "test-thread",
      turn: { id: "native-unique" },
    });
    asInternals(session).handleNotification("item/started", {
      threadId: "test-thread",
      turnId: "native-unique",
      item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
    });
    const legacyCompletion = () =>
      asInternals(session).handleNotification("codex/event/exec_command_end", {
        threadId: "test-thread",
        msg: {
          type: "exec_command_end",
          call_id: "command-terminal",
          command: "printf result",
          exit_code: 0,
          aggregated_output: "unique output",
        },
      });
    legacyCompletion();
    legacyCompletion();

    expect(commandRows(events).map((item) => item.status)).toEqual(["running", "completed"]);
    expect(commandRows(events).at(-1)?.detail).toMatchObject({
      output: "unique output",
      exitCode: 0,
    });
  });

  test.each(["canonical-first", "legacy-first"])(
    "shares grace and deduplication with turn-less task_complete in %s order",
    async (order) => {
      vi.useFakeTimers();
      try {
        const { session, events } = captureCommandEvents();
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-A" },
        });
        asInternals(session).handleNotification("item/started", {
          threadId: "test-thread",
          turnId: "native-A",
          item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
        });
        const canonicalCompletion = () =>
          asInternals(session).handleNotification("turn/completed", {
            threadId: "test-thread",
            turn: { id: "native-A", status: "completed", items: [] },
          });
        const legacyCompletion = () =>
          asInternals(session).handleNotification("codex/event/task_complete", {
            msg: { type: "task_complete", thread_id: "test-thread" },
          });
        if (order === "canonical-first") {
          canonicalCompletion();
          legacyCompletion();
        } else {
          legacyCompletion();
          canonicalCompletion();
        }
        legacyCompletion();
        legacyCompletion();
        expect.soft(events.filter((event) => event.type === "turn_completed")).toEqual([]);
        expect.soft(vi.getTimerCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(99);
        expect.soft(events.filter((event) => event.type === "turn_completed")).toEqual([]);
        asInternals(session).handleNotification("item/completed", {
          threadId: "test-thread",
          turnId: "native-A",
          item: completedCommand(),
        });
        canonicalCompletion();
        legacyCompletion();
        legacyCompletion();
        await vi.advanceTimersByTimeAsync(1);

        expect(events.map((event) => event.type)).toEqual([
          "turn_started",
          "timeline",
          "timeline",
          "turn_completed",
        ]);
        expect(events.at(-1)).toMatchObject({ turnId: "test-turn" });
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test.each(["canonical-first", "legacy-first"])(
    "uses the command's native turn before turn/started in %s order",
    (order) => {
      vi.useFakeTimers();
      try {
        const { session, events } = captureCommandEvents();
        asInternals(session).handleNotification("item/started", {
          threadId: "test-thread",
          turnId: "native-before-start",
          item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
        });
        const canonicalCompletion = () =>
          asInternals(session).handleNotification("turn/completed", {
            threadId: "test-thread",
            turn: { id: "native-before-start", status: "completed", items: [] },
          });
        const legacyCompletion = () =>
          asInternals(session).handleNotification("codex/event/task_complete", {
            threadId: "test-thread",
            msg: { type: "task_complete" },
          });
        if (order === "canonical-first") {
          canonicalCompletion();
          legacyCompletion();
        } else {
          legacyCompletion();
          canonicalCompletion();
        }
        legacyCompletion();
        expect.soft(events.filter((event) => event.type === "turn_completed")).toEqual([]);
        asInternals(session).handleNotification("item/completed", {
          threadId: "test-thread",
          turnId: "native-before-start",
          item: completedCommand(),
        });

        expect(events.map((event) => event.type)).toEqual([
          "timeline",
          "timeline",
          "turn_completed",
        ]);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test.each(["during-grace", "after-grace"])(
    "ignores ambiguous turn-less task_complete with a new turn %s",
    async (arrival) => {
      vi.useFakeTimers();
      try {
        const { session, events } = captureCommandEvents();
        session.activeForegroundTurnId = "foreground-A";
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-A" },
        });
        asInternals(session).handleNotification("item/started", {
          threadId: "test-thread",
          turnId: "native-A",
          item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
        });
        asInternals(session).handleNotification("turn/completed", {
          threadId: "test-thread",
          turn: { id: "native-A", status: "completed", items: [] },
        });
        if (arrival === "after-grace") await vi.advanceTimersByTimeAsync(100);
        session.activeForegroundTurnId = "foreground-B";
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-B" },
        });
        asInternals(session).handleNotification("item/started", {
          threadId: "test-thread",
          turnId: "native-B",
          item: { id: "B-compaction", type: "contextCompaction" },
        });
        asInternals(session).handleNotification("thread/tokenUsage/updated", {
          threadId: "test-thread",
          turnId: "native-B",
          tokenUsage: { last: { inputTokens: 777, outputTokens: 33 } },
        });
        const eventsBeforeLegacy = [...events];
        asInternals(session).handleNotification("codex/event/task_complete", {
          threadId: "test-thread",
          msg: { type: "task_complete" },
        });
        asInternals(session).handleNotification("codex/event/task_complete", {
          threadId: "test-thread",
          msg: { type: "task_complete" },
        });
        expect.soft(events).toEqual(eventsBeforeLegacy);
        expect.soft(session.activeForegroundTurnId).toBe("foreground-B");
        if (arrival === "during-grace") {
          asInternals(session).handleNotification("item/completed", {
            threadId: "test-thread",
            turnId: "native-A",
            item: completedCommand(),
          });
        }
        asInternals(session).handleNotification("turn/completed", {
          threadId: "test-thread",
          turn: { id: "native-B", status: "completed", items: [] },
        });

        expect(events.filter((event) => event.type === "turn_completed")).toEqual([
          expect.objectContaining({ turnId: "foreground-A", usage: undefined }),
          expect.objectContaining({
            turnId: "foreground-B",
            usage: { inputTokens: 777, outputTokens: 33 },
          }),
        ]);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test.each(["canonical", "legacy"])(
    "releases %s command grace at exactly 100ms without inventing a terminal",
    async (source) => {
      vi.useFakeTimers();
      try {
        const { session, events } = captureCommandEvents();
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-boundary" },
        });
        asInternals(session).handleNotification("item/started", {
          threadId: "test-thread",
          turnId: "native-boundary",
          item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
        });
        if (source === "canonical") {
          asInternals(session).handleNotification("turn/completed", {
            threadId: "test-thread",
            turn: { id: "native-boundary", status: "completed", items: [] },
          });
        } else {
          asInternals(session).handleNotification("codex/event/task_complete", {
            threadId: "test-thread",
            msg: { type: "task_complete" },
          });
        }
        await vi.advanceTimersByTimeAsync(99);
        expect.soft(events.filter((event) => event.type === "turn_completed")).toEqual([]);
        expect.soft(session.activeForegroundTurnId).toBe("test-turn");
        await vi.advanceTimersByTimeAsync(1);

        expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
        expect(session.activeForegroundTurnId).toBeNull();
        expect(commandRows(events)).toHaveLength(1);
        expect(commandRows(events)[0]).toMatchObject({ status: "running", error: null });
        expect(commandRows(events)[0].detail).not.toHaveProperty("exitCode");
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test.each([
    { status: "completed", terminalType: "turn_completed" },
    { status: "failed", terminalType: "turn_failed" },
    { status: "interrupted", terminalType: "turn_canceled" },
  ])(
    "emits every command in a repeated $status turn batch before the turn terminal",
    async ({ status, terminalType }) => {
      vi.useFakeTimers();
      try {
        const { session, events } = captureCommandEvents();
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-batch" },
        });
        asInternals(session).handleNotification("item/started", {
          threadId: "test-thread",
          turnId: "native-batch",
          item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
        });
        asInternals(session).handleNotification("turn/completed", {
          threadId: "test-thread",
          turn: { id: "native-batch", status, error: { message: "batch failure" }, items: [] },
        });
        await vi.advanceTimersByTimeAsync(99);
        expect(events.filter((event) => event.type === terminalType)).toEqual([]);
        const batch = {
          threadId: "test-thread",
          turn: {
            id: "native-batch",
            status,
            error: { message: "batch failure" },
            items: [
              completedCommand(),
              completedCommand({ id: "no-start-Y", aggregatedOutput: "Y failed", exitCode: 7 }),
            ],
          },
        };
        asInternals(session).handleNotification("turn/completed", batch);
        asInternals(session).handleNotification("turn/completed", batch);

        expect(events.map((event) => event.type)).toEqual([
          "turn_started",
          "timeline",
          "timeline",
          "timeline",
          terminalType,
        ]);
        expect(commandRows(events).map((item) => [item.callId, item.status])).toEqual([
          ["command-terminal", "running"],
          ["command-terminal", "completed"],
          ["no-start-Y", "failed"],
        ]);
        expect(commandRows(events).at(-1)?.detail).toMatchObject({
          output: "Y failed",
          exitCode: 7,
        });
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test.each([
    { status: "failed", terminalType: "turn_failed", arrival: "command" },
    { status: "interrupted", terminalType: "turn_canceled", arrival: "command" },
    { status: "failed", terminalType: "turn_failed", arrival: "timer" },
    { status: "interrupted", terminalType: "turn_canceled", arrival: "timer" },
  ])(
    "preserves canonical $status after legacy-first grace released by $arrival",
    async ({ status, terminalType, arrival }) => {
      vi.useFakeTimers();
      try {
        const { session, events } = captureCommandEvents();
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-authoritative" },
        });
        asInternals(session).handleNotification("item/started", {
          threadId: "test-thread",
          turnId: "native-authoritative",
          item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
        });
        asInternals(session).handleNotification("codex/event/task_complete", {
          threadId: "test-thread",
          msg: { type: "task_complete" },
        });
        asInternals(session).handleNotification("turn/completed", {
          threadId: "test-thread",
          turn: {
            id: "native-authoritative",
            status,
            error: { message: "authoritative failure" },
            items: arrival === "command" ? [completedCommand()] : [],
          },
        });
        if (arrival === "timer") await vi.advanceTimersByTimeAsync(100);

        expect(
          events.filter((event) =>
            ["turn_completed", "turn_failed", "turn_canceled"].includes(event.type),
          ),
        ).toEqual([
          expect.objectContaining({
            type: terminalType,
            turnId: "test-turn",
            ...(status === "failed" ? { error: "authoritative failure" } : {}),
          }),
        ]);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test.each(["idle", "next-turn-before-command"])(
    "deduplicates a turn-less legacy terminal arriving during %s without sealing a reused call",
    (arrival) => {
      const { session, events } = captureCommandEvents();
      session.activeForegroundTurnId = "foreground-A";
      asInternals(session).handleNotification("turn/started", {
        threadId: "test-thread",
        turn: { id: "native-A" },
      });
      asInternals(session).handleNotification("item/completed", {
        threadId: "test-thread",
        turnId: "native-A",
        item: completedCommand(),
      });
      asInternals(session).handleNotification("turn/completed", {
        threadId: "test-thread",
        turn: { id: "native-A", status: "completed", items: [] },
      });
      const startB = () => {
        session.activeForegroundTurnId = "foreground-B";
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-B" },
        });
      };
      if (arrival === "next-turn-before-command") startB();
      const legacyCompletion = () =>
        asInternals(session).handleNotification("codex/event/exec_command_end", {
          threadId: "test-thread",
          msg: {
            type: "exec_command_end",
            call_id: "command-terminal",
            command: "printf result",
            exit_code: 0,
            aggregated_output: "result",
          },
        });
      legacyCompletion();
      legacyCompletion();
      expect.soft(commandRows(events)).toHaveLength(1);
      if (arrival === "idle") startB();
      asInternals(session).handleNotification("item/started", {
        threadId: "test-thread",
        turnId: "native-B",
        item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
      });
      asInternals(session).handleNotification("item/completed", {
        threadId: "test-thread",
        turnId: "native-B",
        item: completedCommand({ aggregatedOutput: "B output" }),
      });

      expect(commandRows(events).map((item) => [item.status, item.detail])).toEqual([
        ["completed", expect.objectContaining({ output: "result", exitCode: 0 })],
        ["running", expect.objectContaining({ command: "printf result" })],
        ["completed", expect.objectContaining({ output: "B output", exitCode: 0 })],
      ]);
      expect(session.activeForegroundTurnId).toBe("foreground-B");
    },
  );

  test("does not bind an unscoped terminal to a newly identified command turn", () => {
    const { session, events } = captureCommandEvents();
    session.activeForegroundTurnId = null;
    asInternals(session).handleNotification("codex/event/exec_command_end", {
      threadId: "test-thread",
      msg: {
        type: "exec_command_end",
        call_id: "command-terminal",
        command: "printf result",
        exit_code: 0,
      },
    });
    session.activeForegroundTurnId = "foreground-B";
    asInternals(session).handleNotification("turn/started", {
      threadId: "test-thread",
      turn: { id: "native-B" },
    });
    asInternals(session).handleNotification("item/started", {
      threadId: "test-thread",
      turnId: "native-B",
      item: completedCommand({ status: "inProgress", exitCode: null }),
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      turnId: "native-B",
      item: completedCommand(),
    });

    expect(commandRows(events).map((item) => item.status)).toEqual([
      "completed",
      "running",
      "completed",
    ]);
  });

  test.each(["legacy", "canonical"])(
    "keeps a unique turn-less %s command terminal on A after an already-idle interrupt starts B",
    async (source) => {
      const appServer = createFakeCodexAppServer({
        "turn/interrupt": () => ({
          __jsonRpcError: { code: -32600, message: "no active turn to interrupt" },
        }),
      });
      const { session, paseoTurnId } = await startPublicSteeringSession(appServer);
      const internals = testInternals<{
        handleNotification(method: string, params: unknown): void;
        currentThreadId: string | null;
        currentTurnId: string | null;
        activeForegroundTurnId: string | null;
        commandTurnCompletions: CodexCommandTurnCompletions<unknown>;
      }>(session);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      vi.useFakeTimers();
      try {
        internals.handleNotification("item/started", {
          threadId: "thread-1",
          turnId: "native-A",
          item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
        });
        internals.handleNotification("turn/completed", {
          threadId: "thread-1",
          turn: { id: "native-A", status: "completed", items: [] },
        });
        expect(events.filter((event) => event.type === "turn_completed")).toEqual([]);
        await session.interrupt();
        expect(internals.activeForegroundTurnId).toBeNull();
        expect(appServer.requests()).toContainEqual(
          expect.objectContaining({
            method: "turn/interrupt",
            params: { threadId: "thread-1", turnId: "native-A" },
          }),
        );
        const startedB = await session.startTurn("second");
        expect(startedB.turnId).not.toBe(paseoTurnId);
        internals.handleNotification("turn/started", {
          threadId: "thread-1",
          turn: { id: "native-B" },
        });
        internals.handleNotification("item/started", {
          threadId: "thread-1",
          turnId: "native-B",
          item: { id: "B-compaction", type: "contextCompaction" },
        });
        internals.handleNotification("thread/tokenUsage/updated", {
          threadId: "thread-1",
          turnId: "native-B",
          tokenUsage: { last: { inputTokens: 777, outputTokens: 33 } },
        });
        const completeACommand = () => {
          if (source === "legacy") {
            internals.handleNotification("codex/event/exec_command_end", {
              threadId: "thread-1",
              msg: {
                type: "exec_command_end",
                call_id: "command-terminal",
                command: "printf result",
                exit_code: 0,
                aggregated_output: "A late",
              },
            });
          } else {
            internals.handleNotification("item/completed", {
              threadId: "thread-1",
              item: completedCommand({ aggregatedOutput: "A late" }),
            });
          }
        };
        completeACommand();
        const afterCompletion = [...events];
        completeACommand();
        expect(events).toEqual(afterCompletion);
        const timelineEvents = events
          .filter((event) => event.type === "timeline")
          .map((event) => AgentStreamEventPayloadSchema.parse(event));
        expect.soft(timelineEvents).toEqual([
          expect.objectContaining({
            turnId: paseoTurnId,
            item: expect.objectContaining({ callId: "command-terminal", status: "running" }),
          }),
          expect.objectContaining({
            turnId: startedB.turnId,
            item: { type: "compaction", status: "loading" },
          }),
          expect.objectContaining({
            turnId: paseoTurnId,
            item: expect.objectContaining({
              callId: "command-terminal",
              status: "completed",
              detail: expect.objectContaining({ output: "A late", exitCode: 0 }),
            }),
          }),
        ]);
        expect(internals.currentThreadId).toBe("thread-1");
        expect(internals.currentTurnId).toBe("native-B");
        expect(internals.activeForegroundTurnId).toBe(startedB.turnId);
        expect(
          appServer.requests().filter((request) => request.method === "thread/compact/start"),
        ).toEqual([]);
        expect(events.filter((event) => event.type === "turn_completed")).toEqual([
          expect.objectContaining({ turnId: paseoTurnId, usage: undefined }),
        ]);
        expect(events.at(-1)).toMatchObject({ type: "turn_completed", turnId: paseoTurnId });
        internals.handleNotification("turn/completed", {
          threadId: "thread-1",
          turn: { id: "native-B", status: "completed", items: [] },
        });
        expect(
          events.filter((event) => event.type === "timeline" && event.item.type === "compaction"),
        ).toEqual([
          expect.objectContaining({
            turnId: startedB.turnId,
            item: { type: "compaction", status: "loading" },
          }),
          expect.objectContaining({
            turnId: startedB.turnId,
            item: { type: "compaction", status: "completed" },
          }),
        ]);
        expect(
          events
            .filter((event) => event.type === "turn_completed")
            .map((event) => AgentStreamEventPayloadSchema.parse(event)),
        ).toEqual([
          expect.objectContaining({ turnId: paseoTurnId, usage: undefined }),
          expect.objectContaining({
            turnId: startedB.turnId,
            usage: { inputTokens: 777, outputTokens: 33 },
          }),
        ]);
        expect([...internals.commandTurnCompletions.pendingNotifications()]).toEqual([]);
        appServer.assertNoErrors();
      } finally {
        await session.close();
        vi.useRealTimers();
      }
    },
  );

  test.each([
    { arrival: "command", status: "completed" },
    { arrival: "timer", status: "completed" },
    { arrival: "command", status: "failed" },
    { arrival: "timer", status: "failed" },
  ])(
    "isolates a $status old turn released by $arrival after an already-idle interrupt",
    async ({ arrival, status }) => {
      const appServer = createFakeCodexAppServer({
        "turn/interrupt": () => ({
          __jsonRpcError: { code: -32600, message: "no active turn to interrupt" },
        }),
      });
      const { session, paseoTurnId } = await startPublicSteeringSession(appServer);
      const internals = testInternals<{
        handleNotification(method: string, params: unknown): void;
        currentTurnId: string | null;
        activeForegroundTurnId: string | null;
      }>(session);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      vi.useFakeTimers();
      try {
        internals.handleNotification("item/started", {
          threadId: "thread-1",
          turnId: "native-A",
          item: completedCommand({ status: "inProgress", exitCode: null }),
        });
        internals.handleNotification("turn/completed", {
          threadId: "thread-1",
          turn: {
            id: "native-A",
            status,
            items: [],
            error: status === "failed" ? { message: "max_output_tokens" } : null,
          },
        });
        await session.interrupt();
        expect(internals.activeForegroundTurnId).toBeNull();
        expect(appServer.requests()).toContainEqual(
          expect.objectContaining({
            method: "turn/interrupt",
            params: { threadId: "thread-1", turnId: "native-A" },
          }),
        );
        const startedB = await session.startTurn("second");
        internals.handleNotification("turn/started", {
          threadId: "thread-1",
          turn: { id: "native-B" },
        });
        internals.handleNotification("item/started", {
          threadId: "thread-1",
          turnId: "native-B",
          item: { id: "B-compaction", type: "contextCompaction" },
        });
        internals.handleNotification("thread/tokenUsage/updated", {
          threadId: "thread-1",
          turnId: "native-B",
          tokenUsage: { last: { inputTokens: 777, outputTokens: 33 } },
        });
        if (arrival === "command") {
          internals.handleNotification("item/completed", {
            threadId: "thread-1",
            turnId: "native-A",
            item: completedCommand(),
          });
        } else {
          await vi.advanceTimersByTimeAsync(101);
        }

        expect.soft(internals.currentTurnId).toBe("native-B");
        expect.soft(internals.activeForegroundTurnId).toBe(startedB.turnId);
        expect
          .soft(appServer.requests().filter((r) => r.method === "thread/compact/start"))
          .toEqual([]);
        expect
          .soft(events.filter((e) => e.type === "timeline" && e.item.type === "compaction"))
          .toEqual([
            expect.objectContaining({
              turnId: startedB.turnId,
              item: { type: "compaction", status: "loading" },
            }),
          ]);
        expect
          .soft(events.filter((e) => e.type === "turn_completed" || e.type === "turn_failed"))
          .toEqual([
            expect.objectContaining({
              type: status === "failed" ? "turn_failed" : "turn_completed",
              turnId: paseoTurnId,
              ...(status === "completed" ? { usage: undefined } : { error: "max_output_tokens" }),
            }),
          ]);
        internals.handleNotification("turn/completed", {
          threadId: "thread-1",
          turn: { id: "native-B", status: "completed", items: [] },
        });

        expect(events.filter((e) => e.type === "timeline" && e.item.type === "compaction")).toEqual(
          [
            expect.objectContaining({
              turnId: startedB.turnId,
              item: { type: "compaction", status: "loading" },
            }),
            expect.objectContaining({
              turnId: startedB.turnId,
              item: { type: "compaction", status: "completed" },
            }),
          ],
        );
        expect(events.at(-1)).toMatchObject({
          type: "turn_completed",
          turnId: startedB.turnId,
          usage: { inputTokens: 777, outputTokens: 33 },
        });
        appServer.assertNoErrors();
      } finally {
        await session.close();
        vi.useRealTimers();
      }
    },
  );

  test.each(
    ["canonical", "legacy"].flatMap((source) =>
      [
        "before-compaction",
        "during-compaction",
        "before-identification",
        "during-continuation",
        "after-continuation",
      ].map((arrival) => ({ source, arrival })),
    ),
  )(
    "SPEC retains a command-free recovering native turn for $source missing-ID duplicates $arrival",
    async ({ source, arrival }) => {
      vi.useFakeTimers();
      const session = createSession({ featureValues: { plan_mode: true } });
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      const continuation = deferred<Record<string, unknown>>();
      let turnStarts = 0;
      let compactionStarts = 0;
      session.activeForegroundTurnId = null;
      session.client = createStub<CodexAppServerClient>({
        request: async (method) => {
          if (method === "thread/loaded/list") return { data: ["test-thread"] };
          if (method === "thread/compact/start") {
            compactionStarts += 1;
            return {};
          }
          if (method === "turn/start") {
            turnStarts += 1;
            return turnStarts === 2 ? continuation.promise : {};
          }
          throw new Error(`Unexpected request: ${method}`);
        },
        dispose: async () => {},
      });
      const internals = castInternals<{
        currentTurnId: string | null;
        maxOutputTokensRecoveryInProgress: boolean;
        commandStates: CodexCommandLedger;
        commandTurnCompletions: CodexCommandTurnCompletions<unknown>;
      }>(session);
      const missingIdCompletion = () => {
        if (source === "canonical") {
          asInternals(session).handleNotification("turn/completed", {
            threadId: "test-thread",
            turn: { status: "completed", items: [] },
          });
        } else {
          asInternals(session).handleNotification("codex/event/task_complete", {
            threadId: "test-thread",
            msg: { type: "task_complete" },
          });
        }
      };
      const expectDuplicateIgnored = () => {
        const before = [...events];
        const currentTurnId = internals.currentTurnId;
        const foregroundTurnId = session.activeForegroundTurnId;
        const recovering = internals.maxOutputTokensRecoveryInProgress;
        missingIdCompletion();
        missingIdCompletion();
        expect(events).toEqual(before);
        expect(internals.currentTurnId).toBe(currentTurnId);
        expect(session.activeForegroundTurnId).toBe(foregroundTurnId);
        expect(internals.maxOutputTokensRecoveryInProgress).toBe(recovering);
      };
      try {
        const started = await session.startTurn("Continue after max output");
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-recovery-A" },
        });
        asInternals(session).handleNotification("turn/completed", {
          threadId: "test-thread",
          turn: {
            id: "native-recovery-A",
            status: "failed",
            error: { message: "max_output_tokens" },
          },
        });
        expect([...internals.commandStates.values()]).toHaveLength(0);
        expect(
          internals.commandTurnCompletions.wasCompleted(
            JSON.stringify(["test-thread", "native-recovery-A"]),
          ),
        ).toBe(true);
        expect(internals.currentTurnId).toBeNull();
        expect(internals.maxOutputTokensRecoveryInProgress).toBe(true);
        if (arrival === "before-compaction") expectDuplicateIgnored();
        asInternals(session).handleNotification("item/started", {
          threadId: "test-thread",
          item: { id: "recovery-compaction", type: "contextCompaction" },
        });
        if (arrival === "during-compaction") expectDuplicateIgnored();
        asInternals(session).handleNotification("item/completed", {
          threadId: "test-thread",
          item: { id: "recovery-compaction", type: "contextCompaction" },
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(turnStarts).toBe(2);
        continuation.resolve({});
        await vi.advanceTimersByTimeAsync(0);
        expect(internals.maxOutputTokensRecoveryInProgress).toBe(false);
        if (arrival === "before-identification") expectDuplicateIgnored();
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-recovery-B" },
        });
        asInternals(session).handleNotification("item/agentMessage/delta", {
          threadId: "test-thread",
          turnId: "native-recovery-B",
          itemId: "B-message",
          delta: "Continuation output",
        });
        expect(events.at(-1)).toMatchObject({
          turnId: started.turnId,
          item: { type: "assistant_message", text: "Continuation output" },
        });
        asInternals(session).handleNotification("thread/tokenUsage/updated", {
          threadId: "test-thread",
          turnId: "native-recovery-B",
          tokenUsage: { last: { inputTokens: 777, outputTokens: 33 } },
        });
        asInternals(session).handleNotification("item/started", {
          threadId: "test-thread",
          turnId: "native-recovery-B",
          item: { id: "B-compaction", type: "contextCompaction" },
        });
        if (arrival === "during-continuation") expectDuplicateIgnored();
        asInternals(session).handleNotification("turn/completed", {
          threadId: "test-thread",
          turn: { id: "native-recovery-B", status: "completed", items: [] },
        });
        if (arrival === "after-continuation") expectDuplicateIgnored();
        expect(compactionStarts).toBe(1);
        expect(
          events.filter((event) => event.type === "turn_completed" || event.type === "turn_failed"),
        ).toEqual([
          expect.objectContaining({
            type: "turn_completed",
            turnId: started.turnId,
            usage: { inputTokens: 777, outputTokens: 33 },
          }),
        ]);
        expect(
          events
            .filter((event) => event.type === "timeline" && event.item.type === "compaction")
            .map((event) => AgentStreamEventPayloadSchema.parse(event)),
        ).toMatchObject([
          { turnId: started.turnId, item: { status: "loading" } },
          { turnId: started.turnId, item: { status: "completed" } },
          { turnId: started.turnId, item: { status: "loading" } },
          { turnId: started.turnId, item: { status: "completed" } },
        ]);

        const next = await session.startTurn("Make the next plan");
        asInternals(session).handleNotification("turn/plan/updated", {
          plan: [{ step: "Next plan", status: "pending" }],
        });
        missingIdCompletion();
        expect(session.getPendingPermissions()).toEqual([
          expect.objectContaining({ input: { plan: "- Next plan" } }),
        ]);
        expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(2);
        expect(events.findLast((event) => event.type === "turn_completed")).toMatchObject({
          turnId: next.turnId,
        });
        expect(session.activeForegroundTurnId).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        continuation.resolve({});
        await vi.advanceTimersByTimeAsync(0);
        await session.close();
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );

  test.each(["while-continuation", "after-continuation"])(
    "deduplicates the recovered native terminal repeated %s",
    async (arrival) => {
      let turnStarts = 0;
      const appServer = createFakeCodexAppServer({
        "thread/compact/start": () => ({}),
        "turn/start": () => {
          turnStarts += 1;
          return {};
        },
      });
      const { session, paseoTurnId } = await startPublicSteeringSession(appServer);
      const internals = testInternals<{
        handleNotification(method: string, params: unknown): void;
        currentTurnId: string | null;
        maxOutputTokensRecoveryInProgress: boolean;
      }>(session);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      try {
        const failure = {
          threadId: "thread-1",
          turn: { id: "native-A", status: "failed", error: { message: "max_output_tokens" } },
        };
        internals.handleNotification("turn/completed", failure);
        internals.handleNotification("turn/completed", failure);
        internals.handleNotification("item/started", {
          threadId: "thread-1",
          item: { id: "recovery-compaction", type: "contextCompaction" },
        });
        internals.handleNotification("item/completed", {
          threadId: "thread-1",
          item: { id: "recovery-compaction", type: "contextCompaction" },
        });
        await vi.waitFor(() => {
          expect(turnStarts).toBe(2);
          expect(internals.maxOutputTokensRecoveryInProgress).toBe(false);
        });
        internals.handleNotification("turn/started", {
          threadId: "thread-1",
          turn: { id: "native-B" },
        });
        if (arrival === "while-continuation") {
          internals.handleNotification("turn/completed", failure);
          expect.soft(internals.currentTurnId).toBe("native-B");
          expect
            .soft(appServer.requests().filter((r) => r.method === "thread/compact/start"))
            .toHaveLength(1);
        }
        internals.handleNotification("turn/completed", {
          threadId: "thread-1",
          turn: { id: "native-B", status: "completed", items: [] },
        });
        internals.handleNotification("turn/completed", failure);

        expect(
          events.filter((e) => e.type === "turn_completed" || e.type === "turn_failed"),
        ).toEqual([expect.objectContaining({ type: "turn_completed", turnId: paseoTurnId })]);
        appServer.assertNoErrors();
      } finally {
        await session.close();
      }
    },
  );

  test.each(["canonical-first", "legacy-first"])(
    "ignores turn-less duplicates before the next native turn is identified in %s order",
    async (order) => {
      const appServer = createFakeCodexAppServer();
      const { session } = await startPublicSteeringSession(appServer);
      const internals = testInternals<{
        handleNotification(method: string, params: unknown): void;
        currentTurnId: string | null;
        activeForegroundTurnId: string | null;
      }>(session);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      try {
        internals.handleNotification("item/started", {
          threadId: "thread-1",
          turnId: "native-A",
          item: completedCommand({ status: "inProgress", exitCode: null }),
        });
        const legacyCompletion = () =>
          internals.handleNotification("codex/event/task_complete", {
            threadId: "thread-1",
            msg: { type: "task_complete" },
          });
        const canonicalCompletion = () =>
          internals.handleNotification("turn/completed", {
            threadId: "thread-1",
            turn: { id: "native-A", status: "completed", items: [] },
          });
        if (order === "legacy-first") legacyCompletion();
        canonicalCompletion();
        if (order === "canonical-first") legacyCompletion();
        internals.handleNotification("item/completed", {
          threadId: "thread-1",
          turnId: "native-A",
          item: completedCommand(),
        });
        const startedB = await session.startTurn("second");
        const eventsBeforeDuplicates = [...events];
        legacyCompletion();
        legacyCompletion();
        internals.handleNotification("codex/event/exec_command_end", {
          threadId: "thread-1",
          msg: {
            type: "exec_command_end",
            call_id: "command-terminal",
            command: "printf result",
            exit_code: 0,
          },
        });

        expect(events).toEqual(eventsBeforeDuplicates);
        expect(internals.currentTurnId).toBeNull();
        expect(internals.activeForegroundTurnId).toBe(startedB.turnId);
        appServer.assertNoErrors();
      } finally {
        await session.close();
      }
    },
  );

  test.each([
    { order: "canonical-first", arrival: "before-identification" },
    { order: "legacy-first", arrival: "before-identification" },
    { order: "canonical-first", arrival: "after-identification" },
    { order: "legacy-first", arrival: "after-identification" },
  ])(
    "ignores turn-less duplicates $arrival of a continuation in $order order",
    async ({ order, arrival }) => {
      let turnStarts = 0;
      const appServer = createFakeCodexAppServer({
        "thread/compact/start": () => ({}),
        "turn/start": () => {
          turnStarts += 1;
          return {};
        },
      });
      const { session, paseoTurnId } = await startPublicSteeringSession(appServer);
      const internals = testInternals<{
        handleNotification(method: string, params: unknown): void;
        currentTurnId: string | null;
        activeForegroundTurnId: string | null;
        maxOutputTokensRecoveryInProgress: boolean;
      }>(session);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      try {
        internals.handleNotification("item/started", {
          threadId: "thread-1",
          turnId: "native-A",
          item: completedCommand({ status: "inProgress", exitCode: null }),
        });
        const legacyCompletion = () =>
          internals.handleNotification("codex/event/task_complete", {
            threadId: "thread-1",
            msg: { type: "task_complete" },
          });
        if (order === "legacy-first") legacyCompletion();
        internals.handleNotification("turn/completed", {
          threadId: "thread-1",
          turn: { id: "native-A", status: "failed", error: { message: "max_output_tokens" } },
        });
        if (order === "canonical-first") legacyCompletion();
        internals.handleNotification("item/completed", {
          threadId: "thread-1",
          turnId: "native-A",
          item: completedCommand(),
        });
        legacyCompletion();
        legacyCompletion();
        expect(internals.maxOutputTokensRecoveryInProgress).toBe(true);
        internals.handleNotification("item/started", {
          threadId: "thread-1",
          item: { id: "recovery-compaction", type: "contextCompaction" },
        });
        internals.handleNotification("item/completed", {
          threadId: "thread-1",
          item: { id: "recovery-compaction", type: "contextCompaction" },
        });
        await vi.waitFor(() => {
          expect(turnStarts).toBe(2);
          expect(internals.maxOutputTokensRecoveryInProgress).toBe(false);
        });
        if (arrival === "after-identification") {
          internals.handleNotification("turn/started", {
            threadId: "thread-1",
            turn: { id: "native-B" },
          });
          internals.handleNotification("item/started", {
            threadId: "thread-1",
            turnId: "native-B",
            item: { id: "B-compaction", type: "contextCompaction" },
          });
        }
        const eventsBeforeDuplicates = [...events];
        legacyCompletion();
        legacyCompletion();
        internals.handleNotification("codex/event/exec_command_end", {
          threadId: "thread-1",
          msg: {
            type: "exec_command_end",
            call_id: "command-terminal",
            command: "printf result",
            exit_code: 0,
          },
        });
        expect(events).toEqual(eventsBeforeDuplicates);
        expect(internals.currentTurnId).toBe(
          arrival === "after-identification" ? "native-B" : null,
        );
        expect(internals.activeForegroundTurnId).toBe(paseoTurnId);
        expect(
          appServer.requests().filter((r) => r.method === "thread/compact/start"),
        ).toHaveLength(1);
        if (arrival === "before-identification") {
          internals.handleNotification("turn/started", {
            threadId: "thread-1",
            turn: { id: "native-B" },
          });
        }
        internals.handleNotification("thread/tokenUsage/updated", {
          threadId: "thread-1",
          turnId: "native-B",
          tokenUsage: { last: { inputTokens: 777, outputTokens: 33 } },
        });
        internals.handleNotification("turn/completed", {
          threadId: "thread-1",
          turn: { id: "native-B", status: "completed", items: [] },
        });
        legacyCompletion();
        expect(
          events.filter((e) => e.type === "turn_completed" || e.type === "turn_failed"),
        ).toEqual([
          expect.objectContaining({
            type: "turn_completed",
            turnId: paseoTurnId,
            usage: { inputTokens: 777, outputTokens: 33 },
          }),
        ]);
        appServer.assertNoErrors();
      } finally {
        await session.close();
      }
    },
  );

  test("settles a command from complete turn items before the turn terminal", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    const command = {
      id: "turn-items-command",
      type: "commandExecution",
      command: "printf result",
      cwd: "/workspace/project",
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    };

    asInternals(session).handleNotification("item/started", {
      threadId: "test-thread",
      item: command,
    });
    asInternals(session).handleNotification("item/commandExecution/outputDelta", {
      threadId: "test-thread",
      itemId: command.id,
      delta: "result",
    });
    asInternals(session).handleNotification("turn/completed", {
      threadId: "test-thread",
      turn: {
        id: "native-turn",
        status: "completed",
        itemsView: "full",
        items: [{ ...command, status: "completed", exitCode: 0 }],
      },
    });

    expect(events.map((event) => event.type)).toEqual(["timeline", "timeline", "turn_completed"]);
    expect(events[1]).toMatchObject({
      item: {
        type: "tool_call",
        callId: command.id,
        status: "completed",
        error: null,
        detail: {
          type: "shell",
          command: "printf result",
          cwd: "/workspace/project",
          output: "result",
          exitCode: 0,
        },
      },
    });
  });

  test.each(["item-first", "legacy-first"])(
    "deduplicates authoritative command completions in %s order",
    (order) => {
      const { session, events } = captureCommandEvents();
      const command = completedCommand();
      const itemCompletion = () =>
        asInternals(session).handleNotification("item/completed", {
          threadId: "test-thread",
          item: command,
        });
      const legacyCompletion = () =>
        asInternals(session).handleNotification("codex/event/exec_command_end", {
          threadId: "test-thread",
          msg: {
            type: "exec_command_end",
            call_id: command.id,
            command: command.command,
            cwd: command.cwd,
            aggregated_output: "result",
            exit_code: 0,
          },
        });

      if (order === "item-first") {
        itemCompletion();
        legacyCompletion();
      } else {
        legacyCompletion();
        itemCompletion();
      }
      itemCompletion();
      legacyCompletion();
      asInternals(session).handleNotification("turn/completed", {
        threadId: "test-thread",
        turn: { status: "completed", items: [command] },
      });

      expect(commandRows(events)).toHaveLength(1);
      expect(commandRows(events)[0]).toMatchObject({
        status: "completed",
        detail: { exitCode: 0, output: "result" },
      });
    },
  );

  test("preserves a nonzero command exit when the turn itself succeeds", () => {
    const { session, events } = captureCommandEvents();
    asInternals(session).handleNotification("turn/completed", {
      threadId: "test-thread",
      turn: {
        status: "completed",
        items: [completedCommand({ exitCode: 7, aggregatedOutput: "failed check" })],
      },
    });

    expect(commandRows(events)[0]).toMatchObject({
      status: "failed",
      error: { message: "Command failed" },
      detail: { exitCode: 7, output: "failed check" },
    });
    expect(events.at(-1)?.type).toBe("turn_completed");
  });

  test.each([
    { status: "failed", terminalType: "turn_failed" },
    { status: "interrupted", terminalType: "turn_canceled" },
  ])("preserves explicit command terminals before a $status turn", ({ status, terminalType }) => {
    const { session, events } = captureCommandEvents();
    asInternals(session).handleNotification("turn/completed", {
      threadId: "test-thread",
      turn: {
        status,
        error: { message: "provider error" },
        items: [
          completedCommand({
            status: status === "failed" ? "failed" : "canceled",
            exitCode: null,
            error: status === "failed" ? { message: "specific command error" } : null,
          }),
        ],
      },
    });

    expect(commandRows(events)[0]).toMatchObject({
      status: status === "failed" ? "failed" : "canceled",
      error: status === "failed" ? { message: "specific command error" } : null,
    });
    expect(events.at(-1)?.type).toBe(terminalType);
  });

  test("keeps raw canonical output deltas that happen to look like base64", () => {
    const { session, events } = captureCommandEvents();
    asInternals(session).handleNotification("item/commandExecution/outputDelta", {
      threadId: "test-thread",
      itemId: "command-terminal",
      delta: "dGVzdA==",
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: completedCommand({ aggregatedOutput: null }),
    });

    expect(commandRows(events)[0]).toMatchObject({ detail: { output: "dGVzdA==" } });
  });

  test.each(["completed", "failed", "interrupted"])(
    "does not invent an exit for a running command after a %s turn",
    (status) => {
      const { session, events } = captureCommandEvents();
      const command = completedCommand({
        status: "inProgress",
        exitCode: null,
        aggregatedOutput: "Process running with session id 4242",
      });
      asInternals(session).handleNotification("item/started", {
        threadId: "test-thread",
        item: command,
      });
      asInternals(session).handleNotification("turn/completed", {
        threadId: "test-thread",
        turn: { status, items: [command] },
      });

      expect(commandRows(events)).toHaveLength(1);
      expect(commandRows(events)[0].status).toBe("running");
    },
  );

  test("retains command output for an authoritative completion after the next turn starts", () => {
    const { session, events } = captureCommandEvents();
    const command = completedCommand({
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    });
    session.activeForegroundTurnId = "foreground-A";
    asInternals(session).handleNotification("turn/started", {
      threadId: "test-thread",
      turn: { id: "native-A" },
    });
    asInternals(session).handleNotification("item/started", {
      threadId: "test-thread",
      turnId: "native-A",
      item: command,
    });
    asInternals(session).handleNotification("item/commandExecution/outputDelta", {
      threadId: "test-thread",
      turnId: "native-A",
      itemId: command.id,
      delta: "retained output",
    });
    asInternals(session).handleNotification("turn/completed", {
      threadId: "test-thread",
      turn: { id: "native-A", status: "completed", items: [], itemsView: "notLoaded" },
    });
    session.activeForegroundTurnId = "foreground-B";
    asInternals(session).handleNotification("turn/started", {
      threadId: "test-thread",
      turn: { id: "native-B" },
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      turnId: "native-A",
      item: completedCommand({ aggregatedOutput: null }),
    });

    expect(events.findLast((event) => event.type === "timeline")).toMatchObject({
      type: "timeline",
      turnId: "foreground-A",
      item: { status: "completed", detail: { exitCode: 0, output: "retained output" } },
    });
    expect(session.activeForegroundTurnId).toBe("foreground-B");
  });

  test.each(["item-first", "legacy-first"])(
    "does not replay a %s command terminal after the next turn starts",
    (order) => {
      const { session, events } = captureCommandEvents();
      session.activeForegroundTurnId = "foreground-A";
      asInternals(session).handleNotification("turn/started", {
        threadId: "test-thread",
        turn: { id: "native-A" },
      });
      const itemCompletion = () =>
        asInternals(session).handleNotification("item/completed", {
          threadId: "test-thread",
          turnId: "native-A",
          item: completedCommand(),
        });
      const legacyCompletion = () =>
        asInternals(session).handleNotification("codex/event/exec_command_end", {
          threadId: "test-thread",
          turnId: "native-A",
          msg: {
            type: "exec_command_end",
            call_id: "command-terminal",
            command: "printf result",
            exit_code: 0,
            aggregated_output: "result",
          },
        });
      if (order === "item-first") itemCompletion();
      else legacyCompletion();
      asInternals(session).handleNotification("turn/completed", {
        threadId: "test-thread",
        turn: { id: "native-A", status: "completed", items: [] },
      });
      session.activeForegroundTurnId = "foreground-B";
      asInternals(session).handleNotification("turn/started", {
        threadId: "test-thread",
        turn: { id: "native-B" },
      });
      if (order === "item-first") legacyCompletion();
      else itemCompletion();

      expect(commandRows(events)).toHaveLength(1);
      expect(session.activeForegroundTurnId).toBe("foreground-B");
    },
  );

  test("routes a child command terminal from turn items without settling the root turn", () => {
    const { session, events } = captureCommandEvents();
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "spawn-command-child",
        kind: "started",
        agentThreadId: "command-child",
        agentPath: "/root/command-child",
      },
    });
    asInternals(session).handleNotification("item/started", {
      threadId: "command-child",
      item: completedCommand({ status: "inProgress", exitCode: null, aggregatedOutput: null }),
    });
    asInternals(session).handleNotification("item/commandExecution/outputDelta", {
      threadId: "command-child",
      itemId: "command-terminal",
      delta: "child output",
    });
    asInternals(session).handleNotification("turn/completed", {
      threadId: "command-child",
      turn: {
        status: "completed",
        items: [completedCommand({ aggregatedOutput: null })],
      },
    });

    const childTools = events.flatMap((event) =>
      event.type === "provider_subagent" &&
      event.event.type === "timeline" &&
      event.event.item.type === "tool_call"
        ? [event.event.item]
        : [],
    );
    expect(childTools).toHaveLength(2);
    expect(childTools.at(-1)).toMatchObject({
      status: "completed",
      detail: { output: "child output", exitCode: 0 },
    });
    expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(0);
    expect(session.activeForegroundTurnId).toBe("test-turn");
  });

  test.each([
    {
      status: "completed",
      terminalType: "turn_completed",
      commandStatus: "completed",
      exitCode: 0,
    },
    { status: "failed", terminalType: "turn_failed", commandStatus: "failed", exitCode: 7 },
    {
      status: "interrupted",
      terminalType: "turn_canceled",
      commandStatus: "canceled",
      exitCode: null,
    },
  ])(
    "waits for a late authoritative command terminal before a $status turn becomes idle",
    ({ status, terminalType, commandStatus, exitCode }) => {
      const { session, events } = captureCommandEvents();
      asInternals(session).handleNotification("turn/started", {
        threadId: "test-thread",
        turn: { id: "native-late" },
      });
      asInternals(session).handleNotification("item/started", {
        threadId: "test-thread",
        turnId: "native-late",
        item: completedCommand({ status: "inProgress", aggregatedOutput: null, exitCode: null }),
      });
      asInternals(session).handleNotification("turn/completed", {
        threadId: "test-thread",
        turn: { id: "native-late", status, items: [], itemsView: "notLoaded" },
      });

      expect(events.filter((event) => event.type === terminalType)).toHaveLength(0);
      expect(session.activeForegroundTurnId).toBe("test-turn");

      asInternals(session).handleNotification("item/completed", {
        threadId: "test-thread",
        turnId: "native-late",
        item: completedCommand({
          status: commandStatus,
          exitCode,
          error: status === "failed" ? { message: "specific failure" } : null,
        }),
      });

      expect(events.map((event) => event.type)).toEqual([
        "turn_started",
        "timeline",
        "timeline",
        terminalType,
      ]);
      expect(commandRows(events).at(-1)?.status).toBe(commandStatus);
      expect(commandRows(events).at(-1)?.detail).toEqual({
        type: "shell",
        command: "printf result",
        cwd: "/workspace/project",
        output: "result",
        ...(exitCode === null ? {} : { exitCode }),
      });
      expect(events.at(-1)).toMatchObject({ turnId: "test-turn" });
      expect(session.activeForegroundTurnId).toBeNull();
    },
  );

  test("bounds the late-terminal wait without inventing a successful command exit", async () => {
    vi.useFakeTimers();
    try {
      const { session, events } = captureCommandEvents();
      asInternals(session).handleNotification("turn/started", {
        threadId: "test-thread",
        turn: { id: "native-missing" },
      });
      asInternals(session).handleNotification("item/started", {
        threadId: "test-thread",
        turnId: "native-missing",
        item: completedCommand({ status: "inProgress", aggregatedOutput: null, exitCode: null }),
      });
      asInternals(session).handleNotification("turn/completed", {
        threadId: "test-thread",
        turn: { id: "native-missing", status: "completed", items: [], itemsView: "notLoaded" },
      });

      expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
      expect(commandRows(events)).toHaveLength(1);
      expect(commandRows(events)[0]).toMatchObject({ status: "running", error: null });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a background yield releases the turn wait without inventing a process exit", () => {
    const { session, events } = captureCommandEvents();
    asInternals(session).handleNotification("turn/started", {
      threadId: "test-thread",
      turn: { id: "native-yield" },
    });
    asInternals(session).handleNotification("item/started", {
      threadId: "test-thread",
      turnId: "native-yield",
      item: completedCommand({ status: "inProgress", aggregatedOutput: null, exitCode: null }),
    });
    asInternals(session).handleNotification("turn/completed", {
      threadId: "test-thread",
      turn: { id: "native-yield", status: "completed", items: [] },
    });

    expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(0);
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      turnId: "native-yield",
      item: completedCommand({
        status: "inProgress",
        aggregatedOutput: "Process running with session id 4242",
        exitCode: null,
      }),
    });

    expect(events.at(-1)?.type).toBe("turn_completed");
    expect(commandRows(events).at(-1)?.status).toBe("running");
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      turnId: "native-yield",
      item: completedCommand({ aggregatedOutput: "background finished" }),
    });
    expect(commandRows(events).at(-1)).toMatchObject({
      status: "completed",
      detail: { exitCode: 0, output: "background finished" },
    });
    expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
  });

  test("does not emit two turn terminals when a repeated turn carries the late command result", () => {
    const { session, events } = captureCommandEvents();
    asInternals(session).handleNotification("turn/started", {
      threadId: "test-thread",
      turn: { id: "native-repeated-terminal" },
    });
    asInternals(session).handleNotification("item/started", {
      threadId: "test-thread",
      turnId: "native-repeated-terminal",
      item: completedCommand({ status: "inProgress", aggregatedOutput: null, exitCode: null }),
    });
    asInternals(session).handleNotification("turn/completed", {
      threadId: "test-thread",
      turn: { id: "native-repeated-terminal", status: "completed", items: [] },
    });
    asInternals(session).handleNotification("turn/completed", {
      threadId: "test-thread",
      turn: {
        id: "native-repeated-terminal",
        status: "completed",
        items: [completedCommand()],
      },
    });

    expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
    expect(commandRows(events)).toHaveLength(2);
    expect(commandRows(events).at(-1)?.status).toBe("completed");
  });

  test.each(["resolved", "rejected"])(
    "SPEC fake client disposal clears command grace before a %s disposal and replacement",
    async (outcome) => {
      vi.useFakeTimers();
      try {
        const { session, events } = captureCommandEvents();
        const disposal = deferred<string>();
        const dispose = vi.fn(async () => {
          if ((await disposal.promise) === "rejected") {
            throw new Error("fake disposal failed");
          }
        });
        session.client = createStub<CodexAppServerClient>({ dispose });
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-dispose-A" },
        });
        asInternals(session).handleNotification("item/started", {
          threadId: "test-thread",
          turnId: "native-dispose-A",
          item: completedCommand({ status: "inProgress", aggregatedOutput: null, exitCode: null }),
        });
        asInternals(session).handleNotification("turn/completed", {
          threadId: "test-thread",
          turn: { id: "native-dispose-A", status: "completed", items: [] },
        });
        expect(vi.getTimerCount()).toBe(1);
        const beforeDisposal = [...events];
        const disposing = castInternals<{ disposeClient(): Promise<void> }>(
          session,
        ).disposeClient();
        expect.soft(vi.getTimerCount()).toBe(0);
        expect(session.client).toBeNull();
        expect(session.connectionState).toBe("disconnected");
        expect(dispose).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1_000);
        expect.soft(events).toEqual(beforeDisposal);
        disposal.resolve(outcome);
        if (outcome === "rejected") {
          await expect(disposing).rejects.toThrow("fake disposal failed");
        } else {
          await disposing;
        }

        session.client = createStub<CodexAppServerClient>({ dispose: async () => {} });
        session.connectionState = "connected";
        session.activeForegroundTurnId = "foreground-B";
        asInternals(session).handleNotification("turn/started", {
          threadId: "test-thread",
          turn: { id: "native-dispose-B" },
        });
        asInternals(session).handleNotification("item/started", {
          threadId: "test-thread",
          turnId: "native-dispose-B",
          item: completedCommand({ status: "inProgress", aggregatedOutput: null, exitCode: null }),
        });
        asInternals(session).handleNotification("turn/completed", {
          threadId: "test-thread",
          turn: { id: "native-dispose-B", status: "completed", items: [] },
        });
        expect(vi.getTimerCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(100);
        expect(events.filter((event) => event.type === "turn_completed")).toEqual([
          expect.objectContaining({ turnId: "foreground-B" }),
        ]);
        expect(commandRows(events).at(-1)?.status).toBe("running");
        expect(vi.getTimerCount()).toBe(0);
        await session.close();
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );

  test("SPEC initial fake resume failure clears command grace at client disposal", async () => {
    vi.useFakeTimers();
    const appServer = createFakeCodexAppServer({
      "thread/loaded/list": () => ({ data: [] }),
      "thread/resume": () => {
        for (const notification of [
          {
            method: "turn/started",
            params: { threadId: "test-thread", turn: { id: "native-connect-A" } },
          },
          {
            method: "item/started",
            params: {
              threadId: "test-thread",
              turnId: "native-connect-A",
              item: completedCommand({
                status: "inProgress",
                aggregatedOutput: null,
                exitCode: null,
              }),
            },
          },
          {
            method: "turn/completed",
            params: {
              threadId: "test-thread",
              turn: { id: "native-connect-A", status: "completed", items: [] },
            },
          },
        ]) {
          appServer.child.stdout.write(`${JSON.stringify(notification)}\n`);
        }
        return { __jsonRpcError: { code: -32000, message: "fake resume failed" } };
      },
    });
    const dispose = vi.spyOn(CodexAppServerClient.prototype, "dispose").mockResolvedValue();
    const session = new CodexAppServerAgentSession(
      createConfig(),
      null,
      createTestLogger(),
      async () => appServer.child,
    );
    castInternals<{ currentThreadId: string | null }>(session).currentThreadId = "test-thread";
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await expect(session.connect()).rejects.toThrow("fake resume failed");
      expect(appServer.requests().map((request) => request.method)).toEqual([
        "initialize",
        "initialized",
        "model/list",
        "config/read",
        "collaborationMode/list",
        "skills/list",
        "thread/loaded/list",
        "thread/resume",
        "thread/backgroundTerminals/list",
        "thread/backgroundTerminals/list",
      ]);
      expect(commandRows(events)).toEqual([
        expect.objectContaining({ callId: "command-terminal", status: "running" }),
      ]);
      expect(dispose).toHaveBeenCalledTimes(1);
      expect.soft(vi.getTimerCount()).toBe(0);
      const afterDisposal = [...events];
      await vi.advanceTimersByTimeAsync(1_000);
      expect(events).toEqual(afterDisposal);
      expect(events.filter((event) => event.type === "turn_completed")).toEqual([]);
      appServer.assertNoErrors();
    } finally {
      await session.close();
      dispose.mockRestore();
      appServer.child.stdout.end();
      appServer.child.stderr.end();
      appServer.child.stdin.end();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("close clears a pending command-terminal wait", async () => {
    vi.useFakeTimers();
    try {
      const { session, events } = captureCommandEvents();
      asInternals(session).handleNotification("turn/started", {
        threadId: "test-thread",
        turn: { id: "native-close" },
      });
      asInternals(session).handleNotification("item/started", {
        threadId: "test-thread",
        turnId: "native-close",
        item: completedCommand({ status: "inProgress", aggregatedOutput: null, exitCode: null }),
      });
      asInternals(session).handleNotification("turn/completed", {
        threadId: "test-thread",
        turn: { id: "native-close", status: "completed", items: [] },
      });
      expect(vi.getTimerCount()).toBe(1);
      await session.close();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("unexpected termination clears command grace timers without later emitting success", async () => {
    vi.useFakeTimers();
    try {
      const { session, events } = captureCommandEvents();
      asInternals(session).handleNotification("turn/started", {
        threadId: "test-thread",
        turn: { id: "native-disconnect" },
      });
      asInternals(session).handleNotification("item/started", {
        threadId: "test-thread",
        turnId: "native-disconnect",
        item: completedCommand({ status: "inProgress", aggregatedOutput: null, exitCode: null }),
      });
      asInternals(session).handleNotification("turn/completed", {
        threadId: "test-thread",
        turn: { id: "native-disconnect", status: "completed", items: [] },
      });
      castInternals<{ handleUnexpectedTermination(error: Error): void }>(
        session,
      ).handleUnexpectedTermination(new Error("transport closed"));

      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(0);
      expect(events.filter((event) => event.type === "turn_failed")).toEqual([
        expect.objectContaining({ error: "transport closed", turnId: "test-turn" }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

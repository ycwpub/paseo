import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "../agent/agent-manager.js";
import type {
  AgentLaunchContext,
  AgentPersistenceHandle,
  AgentSessionConfig,
} from "../agent/agent-sdk-types.js";
import {
  CodexAppServerAgentClient,
  CodexAppServerAgentSession,
} from "../agent/providers/codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  type FakeCodexAppServer,
} from "../agent/providers/codex/test-utils/fake-app-server.js";
import { createAgentInvocationAccounting } from "./agent-invocation-accounting.js";

const isTurnStart = (request: Record<string, unknown>) => request.method === "turn/start";

function installFixtureAccounting(session: CodexAppServerAgentSession): void {
  const subscribe = session.subscribe.bind(session);
  let sequence = 0;
  vi.spyOn(session, "subscribe").mockImplementation((callback) =>
    subscribe((event) => {
      if (event.type !== "usage_updated" || !event.turnId) {
        callback(event);
        return;
      }
      const turnId = event.turnId;
      const ordinal = ++sequence;
      // This fixture's tokenUsage.last is explicitly a per-turn cumulative snapshot.
      callback({
        ...event,
        accountingUsageKind: undefined,
        accountingSample: {
          turnId,
          observations: [
            ...(event.usage.inputTokens === undefined
              ? []
              : [{ field: "inputTokens" as const, value: event.usage.inputTokens }]),
            ...(event.usage.outputTokens === undefined
              ? []
              : [{ field: "outputTokens" as const, value: event.usage.outputTokens }]),
          ].map(({ field, value }) => ({
            field,
            value,
            source: "fixture.tokenUsage.last",
            sequence: ordinal,
            basis: "invocation-cumulative",
            scopeId: turnId,
            generation: { id: "fixture", ordinal: 1 },
            coverage: "complete",
          })),
        },
      });
    }),
  );
}

function expectProviderSettlement(
  appServer: FakeCodexAppServer,
  terminalEvents: readonly string[],
  closeCalls: number,
  cleanup: string,
) {
  if (cleanup === "already-completed") {
    expect(appServer.requests().filter((request) => request.method === "turn/interrupt")).toEqual(
      [],
    );
  } else {
    expect(appServer.requests()).toContainEqual(
      expect.objectContaining({
        method: "turn/interrupt",
        params: { threadId: "thread-1", turnId: "native-first" },
      }),
    );
  }
  const reloaded = cleanup === "missing-terminal" || cleanup === "rejected-interrupt";
  const terminal = cleanup === "already-completed" ? "turn_completed" : "turn_canceled";
  expect(terminalEvents).toEqual(reloaded ? [] : [terminal]);
  expect(closeCalls).toBe(reloaded ? 1 : 0);
  return reloaded;
}

describe("post-start invocation accounting failure", () => {
  it.each([
    "terminal",
    "delayed-terminal",
    "missing-terminal",
    "rejected-interrupt",
    "stream-error",
    "cleanup-update-error",
    "already-completed",
  ])("settles the production Codex turn and permits an accounted retry: %s", async (cleanup) => {
    const directory = mkdtempSync(join(tmpdir(), "paseo-post-start-accounting-"));
    const logger = createTestLogger();
    const usage = createAgentInvocationAccounting(directory, logger);
    const appServer = createFakeCodexAppServer({
      "turn/interrupt": () => {
        if (cleanup === "rejected-interrupt") {
          return { __jsonRpcError: { code: -32600, message: "interrupt failed" } };
        }
        if (
          cleanup === "terminal" ||
          cleanup === "stream-error" ||
          cleanup === "cleanup-update-error"
        ) {
          appServer.completeTurn({ status: "interrupted" });
        }
        return {};
      },
    });
    const replacementAppServer = createFakeCodexAppServer();
    const appServers = [appServer, replacementAppServer];
    let session!: CodexAppServerAgentSession;
    class Client extends CodexAppServerAgentClient {
      override async createSession(config: AgentSessionConfig, context?: AgentLaunchContext) {
        const server = appServers.shift();
        if (!server) throw new Error("No fake Codex app-server available");
        session = new CodexAppServerAgentSession(
          config,
          null,
          logger,
          async () => server.child,
          {},
          false,
          false,
          false,
          context?.agentId,
        );
        await session.connect();
        installFixtureAccounting(session);
        return session;
      }
      override async resumeSession(
        _handle: AgentPersistenceHandle,
        config: AgentSessionConfig,
        context?: AgentLaunchContext,
      ) {
        return this.createSession(config, context);
      }
    }
    const manager = new AgentManager({
      clients: { codex: new Client(logger) },
      logger,
      invocationAccounting: usage.accounting,
      rescueTimeouts: { interruptSessionMs: 100 },
    });
    usage.attach(manager);
    const agent = await manager.createAgent(
      { provider: "codex", cwd: directory, modeId: "full-access", model: "gpt-5.4" },
      undefined,
      {},
    );
    const accountingError = new Error("post-start ledger update failed");
    const update = usage.ledger.update.bind(usage.ledger);
    let failTurnUpdate = true;
    let failCleanupUpdate = cleanup === "cleanup-update-error";
    vi.spyOn(usage.ledger, "update").mockImplementation((invocationId, patch) => {
      if (patch.turnId && failTurnUpdate) {
        failTurnUpdate = false;
        if (cleanup === "already-completed") appServer.completeTurn();
        return Promise.reject(accountingError);
      }
      if (patch.turnId && failCleanupUpdate) {
        failCleanupUpdate = false;
        return Promise.reject(new Error("cleanup ledger update failed"));
      }
      return update(invocationId, patch);
    });
    const failed = vi.spyOn(usage.accounting, "failed");
    const release = vi.spyOn(usage.ledger, "releaseAdmission");
    const terminalEvents: string[] = [];
    const close = vi.spyOn(session, "close");
    const streamFailure =
      cleanup === "stream-error"
        ? vi
            .spyOn(
              manager as unknown as {
                appendSystemErrorTimelineMessage: () => Promise<void>;
              },
              "appendSystemErrorTimelineMessage",
            )
            .mockRejectedValueOnce(new Error("stream failed"))
        : undefined;
    session.subscribe((event) => {
      if (event.type === "turn_canceled" || event.type === "turn_completed") {
        terminalEvents.push(event.type);
      }
    });
    try {
      await usage.ledger.setLimit({
        scope: "agent",
        subject: agent.id,
        maxCalls: 2,
        windowMs: 3_600_000,
      });
      let rejected = false;
      const firstRun = manager.runAgent(agent.id, "echo hello").catch((error: unknown) => {
        rejected = true;
        return error;
      });
      await appServer.waitForTurnStart();
      appServer.startsTurn({ threadId: "thread-1", turnId: "native-first" });
      appServer.child.stdout.write(
        `${JSON.stringify({
          method: "thread/tokenUsage/updated",
          params: {
            threadId: "thread-1",
            turnId: "native-first",
            tokenUsage: { last: { inputTokens: 5, outputTokens: 1 } },
          },
        })}\n`,
      );
      if (cleanup !== "already-completed") await appServer.waitForRequest("turn/interrupt");
      if (cleanup === "delayed-terminal") {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(rejected).toBe(false);
        expect(failed).not.toHaveBeenCalled();
        expect(() => manager.streamAgent(agent.id, "premature retry")).toThrow("active run");
        appServer.completeTurn({ status: "interrupted" });
      }
      await expect.poll(() => rejected).toBe(true);
      expect(await firstRun).toBe(accountingError);
      const reloaded = expectProviderSettlement(
        appServer,
        terminalEvents,
        close.mock.calls.length,
        cleanup,
      );
      if (streamFailure) expect(streamFailure).toHaveBeenCalledOnce();
      expect(failed).toHaveBeenCalledExactlyOnceWith(expect.any(String), true, expect.any(Array));
      expect(release).not.toHaveBeenCalled();
      expect(manager.getAgent(agent.id)).toMatchObject({
        lifecycle: "error",
        lastError: accountingError.message,
        activeForegroundTurnId: null,
        activeTurnId: null,
      });
      const firstState = await usage.ledger.snapshot();
      expect(firstState.rows[0]).toMatchObject({
        status: "failed",
        sessionId: "thread-1",
        usage: { inputTokens: 5, outputTokens: 1 },
      });
      if (cleanup !== "cleanup-update-error") {
        expect(firstState.rows[0]?.turnId).toEqual(expect.any(String));
      }
      expect(firstState.counters[0]?.used).toBe(1);

      const retry = manager.runAgent(agent.id, "retry hello");
      const retryServer = reloaded ? replacementAppServer : appServer;
      await expect
        .poll(() => retryServer.requests().filter(isTurnStart).length)
        .toBe(reloaded ? 1 : 2);
      retryServer.startsTurn({ threadId: "thread-1", turnId: "native-retry" });
      retryServer.says({ threadId: "thread-1", text: "RETRY_OK" });
      retryServer.child.stdout.write(
        `${JSON.stringify({
          method: "thread/tokenUsage/updated",
          params: {
            threadId: "thread-1",
            turnId: "native-retry",
            tokenUsage: { last: { inputTokens: 3, outputTokens: 2 } },
          },
        })}\n`,
      );
      retryServer.completeTurn();
      await expect(retry).resolves.toMatchObject({ finalText: "RETRY_OK" });
      await usage.stop();
      const state = await usage.ledger.snapshot();
      expect(state.rows.map((row) => row.status)).toEqual(["failed", "completed"]);
      expect(state.rows[1]).toMatchObject({
        turnId: expect.any(String),
        sessionId: "thread-1",
        usage: { inputTokens: 3, outputTokens: 2 },
      });
      expect(state.rows[1]?.invocationId).not.toBe(state.rows[0]?.invocationId);
      if (!reloaded) expect(state.rows[1]?.turnId).not.toBe(state.rows[0]?.turnId);
      expect(state.counters[0]?.used).toBe(2);
      expect(manager.getAgent(agent.id)?.lifecycle).toBe("idle");
      appServer.assertNoErrors();
      replacementAppServer.assertNoErrors();
    } finally {
      streamFailure?.mockRestore();
      await manager.closeAgent(agent.id);
      await usage.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

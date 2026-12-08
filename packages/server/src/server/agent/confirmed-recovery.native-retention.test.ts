import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setImmediate as flush } from "node:timers/promises";
import { join } from "node:path";
import pino from "pino";
import { describe, expect, test, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import type { AgentClient, AgentStreamEvent } from "./agent-sdk-types.js";
import { CodexAppServerAgentSession } from "./providers/codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./providers/codex/test-utils/fake-app-server.js";
import { createAgentInvocationAccounting } from "../usage/agent-invocation-accounting.js";
import { InvocationLedgerStateSchema } from "../usage/invocation-ledger.js";

type RecoveryResponse = "repeat-original" | "repeat-older" | "fresh" | "buffered";
const prompt = "Original retention input\n retain whitespace ";
const actor = { userId: "retention-user", chatId: "retention-chat", botId: "retention-bot" };
const options = {
  invocationAttribution: actor,
  outputSchema: { type: "object", properties: { answer: { type: "string" } } },
};

async function fixture(setupTurns: number, response: RecoveryResponse) {
  const home = await mkdtemp(join(tmpdir(), "paseo-r2a-native-retention-"));
  await chmod(home, 0o700);
  const requests: Record<string, unknown>[] = [];
  const responses: string[] = [];
  const wire: unknown[] = [];
  const providerEvents: AgentStreamEvent[] = [];
  const starts: string[] = [];
  const logger = pino(
    { level: "debug" },
    pino.destination({ dest: join(home, "manager.log"), sync: true }),
  );
  const appServer = createFakeCodexAppServer({
    "turn/start": (params) => {
      requests.push(structuredClone(params) as Record<string, unknown>);
      const recovery = requests.length === setupTurns + 2;
      let id = randomUUID();
      if (recovery && response === "repeat-original") id = responses[setupTurns]!;
      if (recovery && response === "repeat-older") id = responses[128]!;
      responses.push(id);
      wire.push({ response: { turn: { id } }, request: requests.length });
      return { turn: { id } };
    },
  });
  const send = (method: string, params: Record<string, unknown>) => {
    wire.push({ method, params });
    appServer.child.stdout.write(JSON.stringify({ method, params }) + "\n");
  };
  if (response === "buffered") {
    appServer.child.stdin.on("data", (chunk) => {
      const request = JSON.parse(String(chunk));
      if (request.method !== "turn/start" || requests.length !== setupTurns + 2) return;
      const id = responses.at(-1)!;
      // Actual pre-response notification and response/started frames in one chunk.
      send("turn/started", { threadId: "thread-1", turn: { id } });
      queueMicrotask(() => {
        const frames = [
          { id: request.id, result: { turn: { id } } },
          { method: "turn/started", params: { threadId: "thread-1", turn: { id } } },
        ];
        wire.push({ sameChunk: frames });
        appServer.child.stdout.write(
          frames.map((frame) => JSON.stringify(frame)).join("\n") + "\n",
        );
      });
    });
  }
  const config = {
    provider: "codex" as const,
    cwd: home,
    model: "gpt-5.1",
    thinkingOptionId: "high",
  };
  const session = new CodexAppServerAgentSession(config, null, logger, async () => appServer.child);
  const client: AgentClient = {
    provider: "codex",
    capabilities: session.capabilities,
    isAvailable: async () => true,
    createSession: async () => {
      await session.connect();
      return session;
    },
    resumeSession: async () => session,
    fetchCatalog: async () => ({
      models: ["gpt-5.1", "alternative"].map((id) => ({ id, label: id, provider: "codex" })),
      modes: [],
    }),
  };
  const accounting = createAgentInvocationAccounting(home, logger);
  const manager = new AgentManager({
    paseoHome: home,
    clients: { codex: client },
    logger,
    paseoToolsEnabled: false,
    invocationAccounting: accounting.accounting,
    agentStreamCoalesceWindowMs: 0,
  });
  accounting.attach(manager);
  const detachProvider = session.subscribe((event) => providerEvents.push(event));
  const detach = manager.subscribe(
    (event) => {
      if (
        event.type === "agent_stream" &&
        event.event.type === "turn_started" &&
        event.event.turnId
      )
        starts.push(event.event.turnId);
    },
    { replayState: false },
  );
  const agent = await manager.createAgent(config, undefined, {
    workspaceId: "retention-workspace",
  });
  let stream: ReturnType<AgentManager["streamAgent"]> | undefined;
  const complete = (id: string, failed = false) => {
    const error = failed
      ? {
          message: "Controlled overload",
          codexErrorInfo: "serverOverloaded",
          additionalDetails: null,
        }
      : null;
    if (failed) send("error", { threadId: "thread-1", turnId: id, error, willRetry: false });
    send("turn/completed", {
      threadId: "thread-1",
      turn: { id, status: failed ? "failed" : "completed", error, items: [] },
    });
  };
  const physical = async () => ({
    recovery: JSON.parse(await readFile(join(home, "runtime/confirmed-recovery.json"), "utf8")),
    ledger: InvocationLedgerStateSchema.parse(
      JSON.parse(await readFile(join(home, "usage/invocations.json"), "utf8")),
    ),
  });
  return {
    home,
    manager,
    agent,
    requests,
    responses,
    starts,
    providerEvents,
    complete,
    physical,
    send,
    async prepare() {
      for (let index = 0; index < setupTurns; index++) {
        stream = manager.streamAgent(agent.id, `Ordinary public input ${index}`, options);
        expect((await stream.next()).value?.type).toBe("turn_started");
        send("turn/started", { threadId: "thread-1", turn: { id: responses.at(-1) } });
        complete(responses.at(-1)!);
        while (!(await stream.next()).done) {
          /* Drain the actual public terminal. */
        }
        await manager.listAgentRecoveryActions(agent.id);
      }
      expect(new Set(responses).size).toBe(setupTurns);
      stream = manager.streamAgent(agent.id, prompt, options);
      expect((await stream.next()).value?.type).toBe("turn_started");
      send("turn/started", { threadId: "thread-1", turn: { id: responses.at(-1) } });
      complete(responses.at(-1)!, true);
      while (!(await stream.next()).done) {
        /* Drain the owned failed terminal. */
      }
      const actions = await manager.listAgentRecoveryActions(agent.id);
      const selected = actions.find(
        (action) => action.kind === "fixed" && action.modelId === "alternative",
      );
      expect(selected).toBeDefined();
      return selected!;
    },
    async close() {
      detach();
      detachProvider();
      manager.prepareForShutdown();
      await session.close();
      await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      await stream?.return();
      await accounting.stop();
      appServer.assertNoErrors();
      await writeFile(
        join(home, "public-wire.json"),
        JSON.stringify(
          {
            requests,
            responses,
            wire,
            starts,
            providerEvents,
            port: appServer.requests(),
          },
          null,
          2,
        ),
      );
      console.log(JSON.stringify({ evidence: home, setupTurns, response, closed: true }));
    },
  };
}

describe("F4 bounded native response freshness through public Manager", () => {
  test.each([
    [128, "repeat-original"],
    [256, "repeat-older"],
  ] as const)(
    "rejects reuse after %i completed turns: %s",
    async (setupTurns, response) => {
      const f = await fixture(setupTurns, response);
      try {
        const selected = await f.prepare();
        const originalConfig = structuredClone(f.manager.getAgent(f.agent.id)?.config);
        const receipt = await f.manager.confirmAgentRecoveryAction(f.agent.id, selected.actionId);
        const physical = await f.physical();
        await writeFile(
          join(f.home, "public-result.json"),
          JSON.stringify(
            {
              receipt,
              physical,
              config: f.manager.getAgent(f.agent.id)?.config,
              policy: f.manager.getAgentRecoveryPolicy(f.agent.id),
            },
            null,
            2,
          ),
        );
        expect(receipt.status).toBe("unknown");
        expect(receipt).not.toHaveProperty("nativeTurnId");
        expect(f.starts).toHaveLength(setupTurns + 1);
        expect(f.providerEvents.filter((event) => event.type === "turn_started")).toHaveLength(
          setupTurns + 1,
        );
        expect(f.manager.getAgent(f.agent.id)?.config).toEqual(originalConfig);
        expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toEqual({
          modelId: "gpt-5.1",
          source: "config",
          revision: 0,
        });
        const persisted = physical.recovery.operations.find(
          (op: { actionId: string }) => op.actionId === selected.actionId,
        );
        expect(persisted).toMatchObject({ status: "unknown" });
        expect(persisted).not.toHaveProperty("nativeTurnId");
        expect(physical.ledger.rows).toHaveLength(setupTurns + 2);
        expect(physical.ledger.rows.at(-1)).toMatchObject({
          ...actor,
          status: "failed",
          workspaceId: "retention-workspace",
        });
        expect(physical.ledger.rows.at(-1)?.turnId).toBeUndefined();
        expect(physical.ledger.rows.every((row) => row.completedAt)).toBe(true);
        expect(f.requests.at(-1)).toMatchObject({
          model: "alternative",
          input: f.requests[setupTurns]?.input,
          outputSchema: options.outputSchema,
        });
        expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, selected.actionId)).toEqual(
          receipt,
        );
        expect(f.requests).toHaveLength(setupTurns + 2);
      } finally {
        await f.close();
      }
    },
    30_000,
  );

  test.each(["fresh", "buffered"] as const)(
    "accepts %s recovery after 256 completed public turns",
    async (response) => {
      const f = await fixture(256, response);
      try {
        const selected = await f.prepare();
        const receipt = await f.manager.confirmAgentRecoveryAction(f.agent.id, selected.actionId);
        expect(receipt).toMatchObject({ status: "accepted", nativeTurnId: "codex-turn-257" });
        expect(f.starts).toHaveLength(258);
        expect(new Set(f.responses).size).toBe(258);
        expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toEqual({
          modelId: "alternative",
          source: "recovery-fixed",
          revision: 1,
        });
        const id = f.responses.at(-1)!;
        f.send("thread/tokenUsage/updated", {
          threadId: "thread-1",
          turnId: id,
          tokenUsage: { total: { inputTokens: 9, cachedInputTokens: 0, outputTokens: 2 } },
        });
        f.complete(id);
        await f.manager.listAgentRecoveryActions(f.agent.id);
        await f.manager.flushForShutdown();
        await vi.waitFor(async () =>
          expect((await f.physical()).ledger.rows.at(-1)?.status).toBe("completed"),
        );
        const physical = await f.physical();
        expect(
          physical.recovery.operations.find(
            (op: { actionId: string }) => op.actionId === selected.actionId,
          ),
        ).toMatchObject({ status: "accepted", nativeTurnId: "codex-turn-257" });
        expect(physical.ledger.rows.at(-1)).toMatchObject({
          ...actor,
          turnId: "codex-turn-257",
          sessionId: "thread-1",
          status: "completed",
        });
        expect(physical.ledger.rows.at(-1)?.nativeAccounting?.observations).toHaveLength(3);
        expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, selected.actionId)).toEqual(
          receipt,
        );
        expect(f.requests).toHaveLength(258);
        await writeFile(
          join(f.home, "public-result.json"),
          JSON.stringify({ receipt, physical }, null, 2),
        );
      } finally {
        await f.close();
      }
    },
    30_000,
  );
});

test.each(["before", "during"] as const)(
  "a late displaced automatic response arriving %s the next launch is historical",
  async (timing) => {
    const home = await mkdtemp(join(tmpdir(), "paseo-r2a-native-retention-late-"));
    const first = randomUUID();
    const late = randomUUID();
    const successor = randomUUID();
    let calls = 0;
    let resolveLate!: (value: unknown) => void;
    let resolveCandidate!: (value: unknown) => void;
    const events: AgentStreamEvent[] = [];
    const app = createFakeCodexAppServer({
      "thread/loaded/list": () => ({ data: ["thread-1"] }),
      "thread/compact/start": () => ({}),
      "turn/interrupt": () => ({
        __jsonRpcError: { code: -32600, message: "no active turn to interrupt" },
      }),
      "turn/start": () => {
        calls++;
        if (calls === 2)
          return new Promise((resolve) => {
            resolveLate = resolve;
          });
        if (calls === 4 && timing === "during")
          return new Promise((resolve) => {
            resolveCandidate = resolve;
          });
        return { turn: { id: [first, late, successor][calls - 1] ?? late } };
      },
    });
    const logger = pino(
      { level: "debug" },
      pino.destination({ dest: join(home, "provider.log"), sync: true }),
    );
    const session = new CodexAppServerAgentSession(
      { provider: "codex", cwd: home, model: "gpt-5.1" },
      null,
      logger,
      async () => app.child,
    );
    session.subscribe((event) => events.push(event));
    const send = (method: string, params: Record<string, unknown>) =>
      app.child.stdout.write(JSON.stringify({ method, params }) + "\n");
    try {
      await session.startTurn("original");
      app.startsTurn({ threadId: "thread-1", turnId: first });
      send("turn/completed", {
        threadId: "thread-1",
        turn: {
          id: first,
          status: "failed",
          error: { message: "max_output_tokens" },
        },
      });
      await app.waitForRequest("thread/compact/start");
      send("thread/compacted", { threadId: "thread-1", turnId: first });
      await vi.waitFor(() => expect(calls).toBe(2));
      app.startsTurn({ threadId: "thread-1", turnId: randomUUID() });
      await flush();
      await session.interrupt();
      await session.startTurn("successor");
      app.startsTurn({ threadId: "thread-1", turnId: successor });
      send("turn/completed", {
        threadId: "thread-1",
        turn: { id: successor, status: "completed", error: null },
      });
      await flush();
      const boundary = events.filter((event) => event.type === "turn_started").length;
      let attempt: Promise<{ turnId: string }> | undefined;
      if (timing === "during") {
        attempt = session.startTurn("must not reuse late response");
        await vi.waitFor(() => expect(calls).toBe(4));
      }
      resolveLate({ turn: { id: late } });
      await flush();
      await flush();
      if (timing === "during") resolveCandidate({ turn: { id: late } });
      else attempt = session.startTurn("must not reuse late response");
      await expect(attempt).rejects.toThrow(/acknowledgement/);
      expect(events.filter((event) => event.type === "turn_started")).toHaveLength(boundary);
    } finally {
      await session.close();
      app.assertNoErrors();
      await writeFile(
        join(home, "provider-wire.json"),
        JSON.stringify({ first, late, successor, calls, events, port: app.requests() }, null, 2),
      );
      console.log(JSON.stringify({ evidence: home, response: "late-displaced", closed: true }));
    }
  },
);

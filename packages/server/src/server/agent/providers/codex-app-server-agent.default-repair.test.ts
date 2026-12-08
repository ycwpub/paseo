import { describe, expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AgentClient,
  AgentRunOptions,
  AgentSessionConfig,
  AgentStreamEvent,
} from "../agent-sdk-types.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./codex/test-utils/fake-app-server.js";
import { createConfig, deferred } from "./codex/test-utils/session-fixtures.js";
import { AgentManager } from "../agent-manager.js";
import { createAgentInvocationAccounting } from "../../usage/agent-invocation-accounting.js";
import { InvocationLedger } from "../../usage/invocation-ledger.js";

type Handlers = Parameters<typeof createFakeCodexAppServer>[0];

function liveSession(handlers: Handlers = {}, config: Partial<AgentSessionConfig> = {}) {
  const accepted: Record<string, unknown>[] = [];
  const appServer = createFakeCodexAppServer({
    "model/list": () => ({
      data: [{ id: "catalog-default", isDefault: true, defaultReasoningEffort: "medium" }],
    }),
    "turn/start": (params) => {
      accepted.push(params as Record<string, unknown>);
      return { turn: { id: `native-${accepted.length}` } };
    },
    ...handlers,
  });
  const session = new CodexAppServerAgentSession(
    createConfig({ model: "named-alt", thinkingOptionId: "high", ...config }),
    null,
    createTestLogger(),
    async () => appServer.child,
  );
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  async function complete() {
    const count = events.filter((event) => event.type === "turn_completed").length;
    appServer.child.stdout.write(
      JSON.stringify({
        method: "turn/completed",
        params: {
          threadId: session.id,
          turn: { id: `native-${accepted.length}`, status: "completed", error: null },
        },
      }) + "\n",
    );
    await vi.waitFor(() =>
      expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(count + 1),
    );
  }
  return { session, appServer, accepted, complete };
}

describe("Codex live-thread provider default restoration", () => {
  test("initial default resolution cannot overwrite a later explicit model", async () => {
    const gate = deferred<unknown>();
    let reads = 0;
    const f = liveSession(
      {
        "model/list": () => {
          reads += 1;
          return gate.promise;
        },
      },
      { model: undefined },
    );
    let start: Promise<unknown> | undefined;
    try {
      start = f.session.startTurn("obsolete");
      const result = start.then(
        () => "accepted",
        (error: Error) => error.message,
      );
      await vi.waitFor(() => expect(reads).toBe(1));
      await f.session.setModel("manual-successor");
      gate.resolve({
        data: [{ id: "catalog-default", isDefault: true, defaultReasoningEffort: "medium" }],
      });
      expect(await result).toMatch(/superseded/i);
      expect(f.appServer.requests().filter((request) => request.method === "thread/start")).toEqual(
        [],
      );
      await f.session.startTurn("successor");
      expect(f.accepted[0]?.model).toBe("manual-successor");
      expect(f.session.describePersistence()?.metadata.model).toBe("manual-successor");
      f.appServer.assertNoErrors();
    } finally {
      gate.resolve({ data: [] });
      await start?.catch(() => undefined);
      await f.session.close();
    }
  });

  test("default restoration keeps plan mode and explicit thinking in the native request", async () => {
    const f = liveSession({
      "collaborationMode/list": () => ({
        data: [
          {
            name: "Plan",
            mode: "plan",
            model: "template-model",
            developer_instructions: "native plan instructions",
          },
        ],
      }),
    });
    try {
      await f.session.setFeature("plan_mode", true);
      await f.session.startTurn("original");
      await f.complete();
      const originalMode = f.accepted[0]?.collaborationMode as {
        mode: string;
        settings: Record<string, unknown>;
      };
      await f.session.setModel(null);
      await f.session.startTurn("restored");
      expect(f.accepted[1]).toMatchObject({
        model: "catalog-default",
        effort: "high",
        collaborationMode: {
          mode: "plan",
          settings: {
            model: "catalog-default",
            reasoning_effort: "high",
            developer_instructions: expect.stringContaining("native plan instructions"),
          },
        },
      });
      expect(f.accepted[1]?.collaborationMode).toEqual({
        ...originalMode,
        settings: { ...originalMode.settings, model: "catalog-default" },
      });
      expect(f.session.describePersistence()?.metadata.model).toBeNull();
      f.appServer.assertNoErrors();
    } finally {
      await f.session.close();
    }
  });

  test.each([
    { source: "catalog", handlers: {}, expected: "catalog-default" },
    {
      source: "config/read",
      handlers: { "config/read": () => ({ config: { model: "configured-default" } }) },
      expected: "configured-default",
    },
    {
      source: "saved config",
      handlers: {
        getUserSavedConfig: () => ({
          config: { model: "saved-default", modelReasoningEffort: "low" },
        }),
        "config/read": () => ({ config: { model: "configured-default" } }),
      },
      expected: "saved-default",
    },
  ])(
    "uses the $source default on the next native turn, not the live alt",
    async ({ handlers, expected }) => {
      const { session, appServer, accepted, complete } = liveSession(handlers);
      try {
        await session.startTurn("original");
        expect(accepted[0]?.model).toBe("named-alt");
        await complete();
        await session.setModel(null);
        const prompt = "original bytes\nwith spacing  ";
        await session.startTurn(prompt, {
          outputSchema: { type: "object", properties: { answer: { type: "string" } } },
        });
        expect(accepted[1]?.model).toBe(expected);
        expect(accepted[1]?.effort).toBe("high");
        expect(accepted[1]?.input).toEqual([{ type: "text", text: prompt, text_elements: [] }]);
        expect(accepted[1]?.outputSchema).toMatchObject({ type: "object" });
        expect(session.describePersistence()?.metadata.model).toBeNull();
        expect(
          appServer.requests().filter((request) => request.method === "thread/start"),
        ).toHaveLength(1);
        appServer.assertNoErrors();
      } finally {
        await session.close();
      }
    },
  );

  test("a manual selection during catalog resolution retires the old start", async () => {
    const gate = deferred<unknown>();
    let catalogReads = 0;
    const { session, appServer, accepted, complete } = liveSession({
      "model/list": () => {
        catalogReads += 1;
        return gate.promise;
      },
    });
    let start: Promise<unknown> | undefined;
    try {
      await session.startTurn("original");
      await complete();
      await session.setModel(null);
      start = session.startTurn("obsolete");
      const result = start.then(
        () => "accepted",
        (error: Error) => error.message,
      );
      await vi.waitFor(() => expect(catalogReads).toBe(1));
      await session.setModel("manual-successor");
      gate.resolve({
        data: [{ id: "catalog-default", isDefault: true, defaultReasoningEffort: "medium" }],
      });
      expect(await result).toMatch(/superseded/i);
      expect(accepted).toHaveLength(1);
      await session.startTurn("successor");
      expect(accepted[1]?.model).toBe("manual-successor");
      expect(session.describePersistence()?.metadata.model).toBe("manual-successor");
      appServer.assertNoErrors();
    } finally {
      gate.resolve({ data: [] });
      await start?.catch(() => undefined);
      await session.close();
    }
  });

  test.each(["getUserSavedConfig", "config/read"])(
    "a later manual choice wins the awaited %s read",
    async (method) => {
      const gate = deferred<unknown>();
      let reads = 0;
      let armed = false;
      const f = liveSession({
        [method]: () => {
          if (!armed) return { config: {} };
          reads += 1;
          return gate.promise;
        },
      });
      let start: Promise<unknown> | undefined;
      try {
        await f.session.startTurn("original");
        await f.complete();
        await f.session.setModel(null);
        armed = true;
        start = f.session.startTurn("obsolete");
        const result = start.then(
          () => "accepted",
          (error: Error) => error.message,
        );
        await vi.waitFor(() => expect(reads).toBe(1));
        await f.session.setModel("manual-successor");
        gate.resolve({ config: { model: "stale-default" } });
        expect(await result).toMatch(/superseded/i);
        expect(f.accepted).toHaveLength(1);
        await f.session.startTurn("successor");
        expect(f.accepted[1]?.model).toBe("manual-successor");
        f.appServer.assertNoErrors();
      } finally {
        gate.resolve({ config: {} });
        await start?.catch(() => undefined);
        await f.session.close();
      }
    },
  );

  test.each(["cancel", "mode", "thinking", "feature", "same-default"])(
    "%s during default resolution retires the old native input",
    async (mutation) => {
      const gate = deferred<unknown>();
      let reads = 0;
      const f = liveSession({
        "model/list": () => {
          reads += 1;
          return gate.promise;
        },
      });
      let start: Promise<unknown> | undefined;
      let interrupt: Promise<void> | undefined;
      try {
        await f.session.startTurn("original");
        await f.complete();
        await f.session.setModel(null);
        start = f.session.startTurn("obsolete");
        const result = start.then(
          () => "accepted",
          (error: Error) => error.message,
        );
        await vi.waitFor(() => expect(reads).toBe(1));
        if (mutation === "cancel") interrupt = f.session.interrupt();
        else if (mutation === "mode") await f.session.setMode("full-access");
        else if (mutation === "thinking") await f.session.setThinkingOption("low");
        else if (mutation === "feature") await f.session.setFeature("plan_mode", true);
        else await f.session.setModel(null);
        gate.resolve({
          data: [{ id: "catalog-default", isDefault: true, defaultReasoningEffort: "medium" }],
        });
        expect(await result).toMatch(/superseded/i);
        await interrupt;
        expect(f.accepted).toHaveLength(1);
        await f.session.startTurn("successor");
        expect(f.accepted[1]?.model).toBe("catalog-default");
        expect(f.accepted[1]?.input).toEqual([
          { type: "text", text: "successor", text_elements: [] },
        ]);
        if (mutation === "thinking") expect(f.accepted[1]?.effort).toBe("low");
        f.appServer.assertNoErrors();
      } finally {
        gate.resolve({ data: [] });
        await start?.catch(() => undefined);
        await interrupt?.catch(() => undefined);
        await f.session.close();
      }
    },
  );
});

async function startWaitBurst(
  ids: { threadId?: string; turnId?: string },
  responseNativeId: string | null = "burst-native",
) {
  const gate = deferred<unknown>();
  const appServer = createFakeCodexAppServer({
    "turn/start": () => gate.promise,
  });
  const session = new CodexAppServerAgentSession(
    createConfig({ thinkingOptionId: "high" }),
    null,
    createTestLogger(),
    async () => appServer.child,
  );
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  appServer.child.stdin.on("data", (chunk) => {
    const request = JSON.parse(String(chunk));
    if (request.method !== "turn/start") return;
    const frames = [
      { id: request.id, result: { turn: { id: responseNativeId } } },
      {
        method: "turn/started",
        params: { threadId: "thread-1", turn: { id: "burst-native" } },
      },
      {
        method: "error",
        params: {
          ...ids,
          willRetry: true,
          error: {
            message: "controlled native capacity",
            codexErrorInfo: "serverOverloaded",
            additionalDetails: null,
          },
        },
      },
    ];
    queueMicrotask(() =>
      appServer.child.stdout.write(frames.map((frame) => JSON.stringify(frame)).join("\n") + "\n"),
    );
  });
  const started = session.startTurn("controlled original bytes");
  return { session, appServer, events, started, gate };
}

describe("Codex response-owned startup wait replay", () => {
  test("retains same-chunk capacity until the exact native response owns the launch", async () => {
    const f = await startWaitBurst({ threadId: "thread-1", turnId: "burst-native" });
    try {
      const started = await f.started;
      expect(f.events.filter((event) => event.type === "timeline" && event.providerWait)).toEqual([
        expect.objectContaining({
          turnId: started.turnId,
          providerWait: { subtype: "capacity", code: "serverOverloaded" },
        }),
      ]);
      f.appServer.assertNoErrors();
    } finally {
      f.gate.resolve({});
      await f.session.close();
    }
  });

  test.each([
    { ids: { threadId: "foreign", turnId: "burst-native" }, response: "burst-native" },
    { ids: { threadId: "thread-1", turnId: "foreign" }, response: "burst-native" },
    { ids: { threadId: "thread-1" }, response: "burst-native" },
    { ids: { turnId: "burst-native" }, response: "burst-native" },
    { ids: { threadId: "thread-1", turnId: "burst-native" }, response: null },
    { ids: { threadId: "thread-1", turnId: "burst-native" }, response: "other-native" },
  ])(
    "does not manufacture startup ownership for $ids with response $response",
    async ({ ids, response }) => {
      const f = await startWaitBurst(ids, response);
      try {
        if (response === null) {
          await expect(f.started).rejects.toThrow(
            "Codex returned an invalid native start acknowledgement",
          );
        } else {
          await f.started;
        }
        expect(f.events.filter((event) => event.type === "timeline" && event.providerWait)).toEqual(
          [],
        );
        f.appServer.assertNoErrors();
      } finally {
        f.gate.resolve({});
        await f.session.close();
      }
    },
  );
});

interface FailureIds {
  threadId?: string;
  turnId?: string;
}
const ownedFailureIds = { threadId: "thread-1", turnId: "failure-native-1" };
const originalFailurePrompt = "Controlled original recovery input \u03a9\nretain whitespace";
const originalFailureOptions: AgentRunOptions = {
  outputSchema: {
    type: "object",
    properties: { answer: { type: "string" } },
    additionalProperties: false,
    required: ["answer"],
  },
  invocationAttribution: {
    userId: "original-user",
    chatId: "original-chat",
    botId: "original-bot",
  },
};

function nativeFailureFixture(
  sameChunk: boolean,
  code = "serverOverloaded",
  errorIds: FailureIds = ownedFailureIds,
  terminalIds: FailureIds = ownedFailureIds,
  response: string | null = ownedFailureIds.turnId,
  includeError = true,
) {
  const gate = deferred<unknown>();
  const accepted: Record<string, unknown>[] = [];
  const appServer = createFakeCodexAppServer({
    "turn/start": (params) => {
      accepted.push(params as Record<string, unknown>);
      return sameChunk && accepted.length === 1
        ? gate.promise
        : { turn: { id: accepted.length === 1 ? response : `failure-native-${accepted.length}` } };
    },
  });
  const session = new CodexAppServerAgentSession(
    createConfig({ model: "named-alt", thinkingOptionId: "high" }),
    null,
    createTestLogger(),
    async () => appServer.child,
  );
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  const error = {
    message: "Controlled native recovery observation",
    codexErrorInfo: code,
    additionalDetails: "serverOverloaded rateLimitExceeded",
  };
  const errorFrame = {
    method: "error",
    params: { ...errorIds, error, willRetry: false },
  };
  const terminalFrame = {
    method: "turn/completed",
    params: {
      threadId: terminalIds.threadId,
      turn: { id: terminalIds.turnId, status: "failed", error, items: [] },
    },
  };
  function send(...frames: unknown[]) {
    appServer.child.stdout.write(frames.map((frame) => JSON.stringify(frame)).join("\n") + "\n");
  }
  if (sameChunk) {
    appServer.child.stdin.on("data", (chunk) => {
      const request = JSON.parse(String(chunk));
      if (request.method !== "turn/start" || accepted.length !== 1) return;
      queueMicrotask(() =>
        send(
          { id: request.id, result: { turn: { id: response } } },
          {
            method: "turn/started",
            params: { threadId: "thread-1", turn: { id: ownedFailureIds.turnId } },
          },
          ...(includeError ? [errorFrame] : []),
          terminalFrame,
        ),
      );
    });
  }
  async function fail() {
    if (!sameChunk) {
      appServer.startsTurn(ownedFailureIds);
      if (includeError) send(errorFrame);
      // A nonretry error is not a wait or a second terminal.
      expect(events.filter((event) => event.type === "timeline" && event.providerWait)).toEqual([]);
      expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
      send(terminalFrame);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  async function close() {
    gate.resolve({});
    await session.close();
  }
  return { session, appServer, events, accepted, send, errorFrame, terminalFrame, fail, close };
}

describe.each([false, true])("Codex nonretry native failure (same chunk: %s)", (sameChunk) => {
  test.each([
    "serverOverloaded",
    "flexUnavailable",
    "policyCapacityUnavailable",
    "rateLimitExceeded",
    "usageLimitExceeded",
    "sessionBudgetExceeded",
  ])(
    "retains exactly one response-owned failed terminal code %s without claiming retry",
    async (code) => {
      const f = nativeFailureFixture(sameChunk, code);
      try {
        const started = await f.session.startTurn(originalFailurePrompt, originalFailureOptions);
        await f.fail();
        expect(f.events.filter((event) => event.type === "turn_failed")).toEqual([
          expect.objectContaining({
            turnId: started.turnId,
            code,
            error: "Controlled native recovery observation",
          }),
        ]);
        expect(f.events.filter((event) => event.type === "timeline" && event.providerWait)).toEqual(
          [],
        );
        expect(f.accepted).toHaveLength(1);
        expect(f.accepted[0]?.input).toEqual([
          { type: "text", text: originalFailurePrompt, text_elements: [] },
        ]);
        expect(f.accepted[0]?.outputSchema).toEqual(originalFailureOptions.outputSchema);
        f.send(f.errorFrame, f.terminalFrame);
        expect(f.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
        f.appServer.assertNoErrors();
      } finally {
        await f.close();
      }
    },
  );

  test.each([
    { name: "ordinary code with capacity text", code: "internalServerError" },
    { name: "missing structured code with capacity text", code: "" },
    { name: "missing error notification", includeError: false },
    { name: "foreign error thread", errorIds: { ...ownedFailureIds, threadId: "foreign" } },
    { name: "foreign error turn", errorIds: { ...ownedFailureIds, turnId: "foreign" } },
    { name: "missing error thread", errorIds: { turnId: ownedFailureIds.turnId } },
    { name: "missing error turn", errorIds: { threadId: "thread-1" } },
    { name: "foreign terminal thread", terminalIds: { ...ownedFailureIds, threadId: "foreign" } },
    { name: "foreign terminal turn", terminalIds: { ...ownedFailureIds, turnId: "foreign" } },
    { name: "missing terminal thread", terminalIds: { turnId: ownedFailureIds.turnId } },
    { name: "missing terminal turn", terminalIds: { threadId: "thread-1" } },
    { name: "missing launch response", response: null },
    { name: "mismatched launch response", response: "other-native" },
  ])("does not classify $name as an owned failed capacity request", async (variant) => {
    const f = nativeFailureFixture(
      sameChunk,
      variant.code,
      variant.errorIds,
      variant.terminalIds,
      "response" in variant ? variant.response : ownedFailureIds.turnId,
      variant.includeError,
    );
    try {
      const started = f.session.startTurn(originalFailurePrompt, originalFailureOptions);
      if ("response" in variant && variant.response === null) {
        await expect(started).rejects.toThrow(
          "Codex returned an invalid native start acknowledgement",
        );
      } else {
        await started;
      }
      await f.fail();
      expect(f.events.filter((event) => event.type === "turn_failed" && event.code)).toEqual([]);
      expect(f.events.filter((event) => event.type === "timeline" && event.providerWait)).toEqual(
        [],
      );
      expect(f.accepted).toHaveLength(1);
      if (variant.name === "ordinary code with capacity text") {
        expect(f.events.filter((event) => event.type === "turn_failed")).toEqual([
          expect.objectContaining({ error: "Controlled native recovery observation" }),
        ]);
      }
      f.appServer.assertNoErrors();
    } finally {
      await f.close();
    }
  });
});

describe("Codex failed native evidence retirement", () => {
  test.each(["completed", "interrupted", "failed"])(
    "does not donate %s evidence to a response-owned successor",
    async (status) => {
      const f = nativeFailureFixture(false);
      try {
        await f.session.startTurn(originalFailurePrompt);
        f.appServer.startsTurn(ownedFailureIds);
        f.send(f.errorFrame, {
          ...f.terminalFrame,
          params: {
            threadId: "thread-1",
            turn: { id: ownedFailureIds.turnId, status, error: null },
          },
        });
        const originalFailures = f.events.filter((event) => event.type === "turn_failed").length;
        const successor = await f.session.startTurn("independent successor");
        f.send(f.errorFrame, f.terminalFrame);
        f.send({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: {
              id: "failure-native-2",
              status: "failed",
              error: { message: "successor ordinary failure", codexErrorInfo: "serverOverloaded" },
            },
          },
        });
        expect(f.events.filter((event) => event.type === "turn_failed")).toHaveLength(
          originalFailures + 1,
        );
        expect(f.events.findLast((event) => event.type === "turn_failed")).toMatchObject({
          turnId: successor.turnId,
          error: "successor ordinary failure",
        });
        expect(f.events.findLast((event) => event.type === "turn_failed")).not.toHaveProperty(
          "code",
        );
        f.appServer.assertNoErrors();
      } finally {
        await f.close();
      }
    },
  );
});

describe("Codex failed native recovery through public Manager", () => {
  test.each(["once", "fixed"] as const)(
    "confirms %s only after the owned failed native run",
    async (kind) => {
      const home = await mkdtemp(join(tmpdir(), "paseo-native-failure-repair-"));
      const f = nativeFailureFixture(true);
      const logger = createTestLogger();
      const accounting = createAgentInvocationAccounting(home, logger);
      const client: AgentClient = {
        provider: "codex",
        capabilities: f.session.capabilities,
        isAvailable: async () => true,
        createSession: async () => {
          await f.session.connect();
          return f.session;
        },
        resumeSession: async () => f.session,
        fetchCatalog: async () => ({
          models: ["named-alt", "recovery-alt"].map((id) => ({
            provider: "codex" as const,
            id,
            label: id,
          })),
          modes: [],
        }),
      };
      const manager = new AgentManager({
        clients: { codex: client },
        logger,
        paseoHome: home,
        invocationAccounting: accounting.accounting,
        runLiveness: { enabled: true },
      });
      accounting.attach(manager);
      let agentId: string | undefined;
      let stream: AsyncGenerator<unknown, unknown, unknown> | undefined;
      try {
        const agent = await manager.createAgent(
          { provider: "codex", cwd: home, model: "named-alt", thinkingOptionId: "high" },
          undefined,
          { workspaceId: "original-workspace" },
        );
        agentId = agent.id;
        stream = manager.streamAgent(agent.id, originalFailurePrompt, originalFailureOptions);
        await stream.next();
        await vi.waitFor(() => expect(manager.getAgent(agent.id)?.lifecycle).toBe("error"));
        const actions = await manager.listAgentRecoveryActions(agent.id);
        expect(actions.map((action) => action.kind)).toEqual(["once", "fixed"]);
        expect(
          actions.every(
            (action) =>
              action.turnId === "codex-turn-0" &&
              action.pendingToken &&
              action.runtimeGeneration &&
              action.requestVersion,
          ),
        ).toBe(true);
        expect(await manager.listAgentRecoveryActions(agent.id)).toEqual(actions);
        expect(manager.getAgent(agent.id)?.waitState).toBeNull();
        expect(f.accepted).toHaveLength(1);
        expect(
          f.appServer.requests().filter((request) => request.method === "turn/interrupt"),
        ).toEqual([]);
        const selected = actions.find((action) => action.kind === kind)!;
        expect(await manager.confirmAgentRecoveryAction(agent.id, selected.actionId)).toMatchObject(
          {
            status: "accepted",
            turnId: "codex-turn-0",
            pendingToken: selected.pendingToken,
            requestVersion: selected.requestVersion,
            runtimeGeneration: selected.runtimeGeneration,
          },
        );
        expect(f.accepted).toHaveLength(2);
        expect(f.accepted[1]).toMatchObject({
          model: "recovery-alt",
          effort: "high",
          input: f.accepted[0]?.input,
          outputSchema: f.accepted[0]?.outputSchema,
        });
        expect(manager.getAgentRecoveryPolicy(agent.id).modelId).toBe(
          kind === "fixed" ? "recovery-alt" : "named-alt",
        );
        await vi.waitFor(async () => {
          const rows = (await new InvocationLedger(home).snapshot()).rows;
          expect(rows).toHaveLength(2);
          expect(rows[0]?.turnId).toBe("codex-turn-0");
          expect(rows[1]?.turnId).toBe("codex-turn-1");
          for (const row of rows)
            expect(row).toMatchObject({
              userId: "original-user",
              chatId: "original-chat",
              botId: "original-bot",
              workspaceId: "original-workspace",
            });
        });
        f.send({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "failure-native-2", status: "completed", error: null },
          },
        });
        await vi.waitFor(() => expect(manager.getAgent(agent.id)?.activeTurnId).toBeNull());
        await vi.waitFor(() =>
          expect(f.session.describePersistence()?.metadata.model).toBe(
            kind === "once" ? "named-alt" : "recovery-alt",
          ),
        );
        f.appServer.assertNoErrors();
      } finally {
        manager.prepareForShutdown();
        if (agentId) await manager.closeAgent(agentId);
        await manager.flushForShutdown();
        await stream?.return(undefined);
        await accounting.stop();
        await f.close();
        await rm(home, { recursive: true, force: true });
      }
    },
  );
});

import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentManager } from "../agent-manager.js";
import type { AgentClient, AgentStreamEvent } from "../agent-sdk-types.js";
import { copyAgentStreamEvent } from "../stream-metadata.js";
import { createAgentInvocationAccounting } from "../../usage/agent-invocation-accounting.js";
import { InvocationLedger } from "../../usage/invocation-ledger.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./codex/test-utils/fake-app-server.js";
import { createConfig, deferred } from "./codex/test-utils/session-fixtures.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
type Handlers = Parameters<typeof createFakeCodexAppServer>[0];

async function fixture(continuation: unknown = {}, handlers: Handlers = {}) {
  const ids = { first: randomUUID(), display: randomUUID(), next: randomUUID() };
  let starts = 0;
  const app = createFakeCodexAppServer({
    "thread/loaded/list": () => ({ data: ["thread-1"] }),
    "thread/compact/start": () => ({}),
    "turn/start": () => {
      starts++;
      if (starts === 2) return continuation;
      return { turn: { id: starts === 1 ? ids.first : ids.next } };
    },
    "turn/interrupt": () => ({}),
    ...handlers,
  });
  const logger = createTestLogger();
  const session = new CodexAppServerAgentSession(
    createConfig(),
    null,
    logger,
    async () => app.child,
  );
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  cleanups.push(() => session.close());
  function send(method: string, params: unknown) {
    app.child.stdout.write(JSON.stringify({ method, params }) + "\n");
  }
  const start = async () => {
    const started = await session.startTurn("original bytes  \n");
    app.startsTurn({ threadId: "thread-1", turnId: ids.first });
    await tick();
    return started;
  };
  const finish = async (
    id: string,
    status = "completed",
    error?: string,
    threadId = "thread-1",
  ) => {
    send("turn/completed", {
      threadId,
      turn: { id, status, error: error ? { message: error } : null },
    });
    await tick();
  };
  const fail = () => finish(ids.first, "failed", "max_output_tokens");
  const compact = async () => {
    app.startsCompaction({ threadId: "thread-1", itemId: "automatic" });
    app.completesCompaction({ threadId: "thread-1", itemId: "automatic" });
    await expect.poll(() => starts).toBe(2);
    await tick();
  };
  const usage = async (id: string, inputTokens: number) => {
    send("thread/tokenUsage/updated", {
      threadId: "thread-1",
      turnId: id,
      tokenUsage: { total: { inputTokens, outputTokens: 4, cachedInputTokens: 3 } },
    });
    await tick();
  };
  const identify = async (id = ids.display, threadId = "thread-1") => {
    app.startsTurn({ threadId, turnId: id });
    await tick();
  };
  const terminal = () =>
    events.filter((e) => ["turn_completed", "turn_failed", "turn_canceled"].includes(e.type));
  return {
    app,
    session,
    events,
    ids,
    start,
    send,
    finish,
    fail,
    compact,
    usage,
    identify,
    terminal,
    starts: () => starts,
  };
}

async function managed(f: Awaited<ReturnType<typeof fixture>>) {
  const home = await mkdtemp(join(tmpdir(), "codex-ordinary-continuation-ledger-"));
  const logger = createTestLogger();
  const accounting = createAgentInvocationAccounting(home, logger);
  const client: AgentClient = {
    provider: "codex",
    capabilities: f.session.capabilities,
    isAvailable: async () => true,
    createSession: async () => f.session,
    resumeSession: async () => f.session,
    fetchCatalog: async () => ({
      models: ["gpt-5.4", "alternative"].map((id) => ({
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
  const agent = await manager.createAgent(
    { provider: "codex", cwd: home, model: "gpt-5.4" },
    undefined,
    { workspaceId: undefined },
  );
  cleanups.push(async () => {
    await manager.closeAgent(agent.id);
    await accounting.stop();
    await manager.flushForShutdown();
  });
  return { home, manager, accounting, agent };
}

describe("Codex ordinary continuation response disposition", () => {
  it("keeps an omitted continuation proof display-only through actual Manager and physical ledger", async () => {
    const f = await fixture();
    const m = await managed(f);
    const run = m.manager.runAgent(m.agent.id, "original bytes  \n");
    void run.catch(() => undefined);
    await m.manager.waitForAgentRunStart(m.agent.id);
    await f.identify(f.ids.first);
    await f.usage(f.ids.first, 10);
    await f.fail();
    await f.compact();
    expect(f.terminal()).toEqual([]);
    expect(m.manager.getAgent(m.agent.id)?.lifecycle).toBe("running");
    for (const [id, thread] of [
      [f.ids.first, "thread-1"],
      [randomUUID(), "foreign"],
    ]) {
      await f.identify(id, thread);
      await f.finish(id, "completed", undefined, thread);
    }
    expect(f.terminal()).toEqual([]);
    await f.identify();
    const boundary = f.events.length;
    await f.usage(f.ids.display, 9000);
    f.send("error", {
      threadId: "thread-1",
      turnId: f.ids.display,
      willRetry: true,
      error: { message: "capacity", codexErrorInfo: "serverOverloaded" },
    });
    await tick();
    expect(
      f.events.slice(boundary).some((e) => "accountingSample" in e && e.accountingSample),
    ).toBe(false);
    expect(f.events.slice(boundary).some((e) => e.type === "timeline" && e.providerWait)).toBe(
      false,
    );
    await f.finish(f.ids.display, "failed", "capacity");
    await expect(run).rejects.toThrow("capacity");
    expect(await m.manager.listAgentRecoveryActions(m.agent.id)).toEqual([]);
    await m.accounting.stop();
    const row = (await new InvocationLedger(m.home).snapshot()).rows[0]!;
    expect(row.status).toBe("failed");
    expect(row.usage?.inputTokens).toBe(10);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    const file = join(m.home, "usage", "invocations.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, "utf8"))).toBeTruthy();
    f.app.assertNoErrors();
  });

  it("preserves exact idless compaction payloads and hidden negative evidence through owned copies", async () => {
    const f = await fixture();
    const { turnId } = await f.start();
    f.app.startsCompaction({ threadId: "thread-1", itemId: "previous" });
    await f.fail();
    await f.compact();
    expect(f.terminal()).toEqual([]);
    const rows = f.events.filter((e) => e.type === "timeline" && e.item.type === "compaction");
    expect(rows).toEqual(
      ["loading", "completed", "loading", "completed"].map((status, index) => ({
        type: "timeline",
        provider: "codex",
        turnId,
        item: { type: "compaction", status, ...(index > 1 ? { trigger: "auto" } : {}) },
      })),
    );
    for (const event of rows) {
      expect(event.type === "timeline" && event.livenessEligible).toBe(false);
      expect(Object.keys(event)).not.toContain("livenessEligible");
      expect(copyAgentStreamEvent(event)).toHaveProperty("livenessEligible", false);
    }
    await f.identify();
    await f.finish(f.ids.display);
    expect(f.terminal()).toHaveLength(1);
    const next = await f.session.startTurn("next");
    await f.finish(f.ids.display);
    expect(f.terminal()).toHaveLength(1);
    await f.identify(f.ids.next);
    await f.finish(f.ids.next);
    expect(f.terminal().at(-1)).toMatchObject({ type: "turn_completed", turnId: next.turnId });
  });

  it.each(["null", "padded", "reused", "foreign", "malformed", "transport"])(
    "rejects %s proof rather than treating it as omission",
    async (kind) => {
      const gate = deferred<unknown>();
      const f = await fixture(gate.promise);
      await f.start();
      await f.fail();
      await f.compact();
      if (kind === "transport")
        gate.resolve({ __jsonRpcError: { code: -32000, message: "transport failed" } });
      else
        gate.resolve(
          {
            null: { turn: { id: null } },
            padded: { turn: { id: ` ${randomUUID()} ` } },
            reused: { turn: { id: f.ids.first } },
            foreign: { turn: { id: randomUUID(), threadId: "foreign" } },
            malformed: { turn: null },
          }[kind],
        );
      await expect.poll(() => f.terminal().length).toBe(1);
      expect(f.terminal()[0]).toMatchObject({ type: "turn_failed" });
      await f.identify();
      await f.usage(f.ids.display, 9000);
      expect(f.events.some((e) => "accountingSample" in e && e.accountingSample)).toBe(false);
    },
  );

  it.each(["cancel", "close", "model", "mode", "thinking", "feature"] as const)(
    "%s wins an awaited continuation response and fences a later fresh ID",
    async (mutation) => {
      const gate = deferred<unknown>();
      const f = await fixture(gate.promise);
      await f.start();
      await f.fail();
      await f.compact();
      if (mutation === "cancel") await f.session.interrupt();
      else if (mutation === "close") await f.session.close();
      else if (mutation === "model") await f.session.setModel("alternative");
      else if (mutation === "mode") await f.session.setMode("full-access");
      else if (mutation === "thinking") await f.session.setThinkingOption("low");
      else await f.session.setFeature("plan_mode", true);
      const boundary = f.events.length;
      gate.resolve({ turn: { id: f.ids.display } });
      await tick();
      await tick();
      await f.identify();
      await f.usage(f.ids.display, 9000);
      expect(
        f.events.slice(boundary).some((e) => "accountingSample" in e && e.accountingSample),
      ).toBe(false);
      if (mutation === "close") return;
      expect(f.terminal()).toHaveLength(1);
      const next = await f.session.startTurn("next");
      await f.finish(f.ids.display);
      expect(f.terminal()).toHaveLength(1);
      await f.finish(f.ids.next);
      expect(f.terminal().at(-1)).toMatchObject({ turnId: next.turnId });
    },
  );

  it.each(["cancel", "model"] as const)(
    "%s retires an omitted proof without awaiting turn/started",
    async (mutation) => {
      const f = await fixture();
      await f.start();
      await f.fail();
      await f.compact();
      if (mutation === "cancel") await f.session.interrupt();
      else await f.session.setModel("alternative");
      expect(f.terminal()).toHaveLength(1);
      expect(f.app.requests().filter((r) => r.method === "turn/interrupt")).toEqual([]);
      await f.session.startTurn("next");
      await f.finish(f.ids.next);
      expect(f.terminal()).toHaveLength(2);
    },
  );

  it("replays a buffered fresh display terminal after omission without granting native ownership", async () => {
    const gate = deferred<unknown>();
    const f = await fixture(gate.promise);
    const { turnId } = await f.start();
    await f.fail();
    await f.compact();
    await f.identify();
    await f.usage(f.ids.display, 9000);
    await f.finish(f.ids.display);
    expect(f.terminal()).toEqual([]);
    gate.resolve({});
    await expect.poll(() => f.terminal().length).toBe(1);
    expect(f.terminal()[0]).toMatchObject({ type: "turn_completed", turnId });
    expect(f.events.some((e) => "accountingSample" in e && e.accountingSample)).toBe(false);
  });

  it("retains response-owned accounting through the same buffered continuation lifecycle", async () => {
    const gate = deferred<unknown>();
    const f = await fixture(gate.promise);
    const { turnId } = await f.start();
    await f.usage(f.ids.first, 10);
    await f.fail();
    await f.compact();
    await f.identify();
    await f.usage(f.ids.display, 100);
    await f.usage(f.ids.display, 105);
    await f.finish(f.ids.display);
    gate.resolve({ turn: { id: f.ids.display } });
    await expect.poll(() => f.terminal().length).toBe(1);
    expect(f.terminal()[0]).toMatchObject({
      type: "turn_completed",
      turnId,
      accountingSample: {
        turnId,
        unknownCoverage: true,
        observations: expect.arrayContaining([expect.objectContaining({ value: 105 })]),
      },
    });
  });

  it.each(["cancel", "model"] as const)(
    "%s during compaction prevents the continuation request",
    async (mutation) => {
      const f = await fixture();
      await f.start();
      await f.fail();
      await f.app.waitForRequest("thread/compact/start");
      if (mutation === "cancel") await f.session.interrupt();
      else await f.session.setModel("alternative");
      f.app.completesCompaction({ threadId: "thread-1", itemId: "late" });
      await tick();
      expect(f.starts()).toBe(1);
      expect(f.terminal()).toHaveLength(1);
    },
  );
});

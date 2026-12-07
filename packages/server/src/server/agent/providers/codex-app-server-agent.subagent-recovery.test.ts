import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { AgentClient, AgentSession, AgentStreamEvent } from "../agent-sdk-types.js";
import { AgentManager } from "../agent-manager.js";
import { wrapSessionProvider } from "../provider-registry.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { asInternals } from "../../test-utils/class-mocks.js";
import { CodexAppServerAgentClient } from "./codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  fakeCodexThreadHistory,
} from "./codex/test-utils/fake-app-server.js";

function recoveryFixture() {
  let status: string | null = null;
  let active = false;
  let failProbe = false;
  let beforeReply: (() => void) | undefined;
  let hangingMethod: string | undefined;
  const history = fakeCodexThreadHistory({
    "saved-thread": {
      historyMode: "paginated",
      turns: [
        {
          id: "parent-turn",
          items: [
            {
              type: "collabAgentToolCall",
              id: "spawn-child",
              tool: "spawnAgent",
              status: "completed",
              prompt: "Investigate",
              receiverThreadIds: ["saved-child"],
              agentsStates: { "saved-child": { status: "running" } },
            },
          ],
        },
      ],
    },
    "saved-child": {
      historyMode: "paginated",
      turns: [
        {
          id: "child-turn",
          items: [{ type: "agentMessage", id: "child-message", text: "Existing evidence." }],
        },
      ],
    },
  });
  const appServer = createFakeCodexAppServer({
    ...history,
    "thread/read": (params) => {
      if (
        hangingMethod === "thread/read" &&
        (params as { threadId: string }).threadId === "saved-child"
      ) {
        return new Promise(() => {});
      }
      const response = history["thread/read"](params) as { thread: Record<string, unknown> };
      response.thread.status = { type: active ? "active" : "notLoaded" };
      return response;
    },
    "thread/turns/list": () => {
      if (hangingMethod === "thread/turns/list") return new Promise(() => {});
      if (failProbe) throw new Error("status unavailable");
      beforeReply?.();
      beforeReply = undefined;
      return { data: status ? [{ id: "child-turn", status }] : [] };
    },
  });
  const provider = new CodexAppServerAgentClient(createTestLogger(), undefined, {
    appServerProcess: {
      resolvePrefix: async () => ({ command: "codex", args: [] }),
      spawn: () => appServer.child,
    },
  });
  const internals = asInternals<{
    goalsEnabledPromise: Promise<boolean> | null;
    autoReviewEnabledPromise: Promise<boolean> | null;
  }>(provider);
  internals.goalsEnabledPromise = Promise.resolve(false);
  internals.autoReviewEnabledPromise = Promise.resolve(false);
  return {
    provider,
    appServer,
    setStatus(value: string | null) {
      status = value;
    },
    setActive(value: boolean) {
      active = value;
    },
    failProbe() {
      failProbe = true;
    },
    beforeReply(callback: () => void) {
      beforeReply = callback;
    },
    hangProbe(method: string) {
      hangingMethod = method;
    },
  };
}

async function refresh(session: AgentSession) {
  const method = asInternals<{
    refreshProviderSubagents?: (ids: readonly string[]) => Promise<void>;
  }>(session).refreshProviderSubagents;
  expect(method, "Codex must support a bounded child status refresh").toBeTypeOf("function");
  await method!.call(session, ["saved-child"]);
}

describe("Codex subagent recovery", () => {
  test.each(["thread/read", "thread/turns/list"])(
    "stops waiting for an unresponsive %s status probe",
    async (method) => {
      const fixture = recoveryFixture();
      const session = await fixture.provider.resumeSession({ sessionId: "saved-thread" });
      fixture.hangProbe(method);
      vi.useFakeTimers();
      let settled = false;
      try {
        const pending = refresh(session).then(() => {
          settled = true;
          return undefined;
        });
        await vi.advanceTimersByTimeAsync(5100);
        expect(settled, "status refresh must settle within its RPC deadline").toBe(true);
        await pending;
      } finally {
        vi.useRealTimers();
        await session.close();
      }
    },
  );

  test("preserves an unindexed child when its new live turn arrives during a probe", async () => {
    const fixture = recoveryFixture();
    const session = await fixture.provider.resumeSession({ sessionId: "saved-thread" });
    fixture.setStatus("interrupted");
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    fixture.beforeReply(() =>
      fixture.appServer.startsTurn({ threadId: "saved-child", turnId: "new-unindexed-turn" }),
    );
    try {
      await refresh(session);
      expect(events.filter((event) => event.type === "provider_subagent")).toEqual([]);
    } finally {
      await session.close();
    }
  });

  test("forwards terminal status refresh through a custom provider wrapper", async () => {
    const fixture = recoveryFixture();
    fixture.setStatus("interrupted");
    const session = await fixture.provider.resumeSession({ sessionId: "saved-thread" });
    const wrapped = wrapSessionProvider("custom-codex", session);
    const events: AgentStreamEvent[] = [];
    wrapped.subscribe((event) => events.push(event));
    try {
      await refresh(wrapped);
      expect(events).toContainEqual(
        expect.objectContaining({
          provider: "custom-codex",
          type: "provider_subagent",
          event: expect.objectContaining({ id: "saved-child", status: "canceled" }),
        }),
      );
    } finally {
      await wrapped.close();
    }
  });

  test.each(["interrupted", "completed", "failed"])(
    "publishes a %s child outcome while indexing a resumed turn",
    async (status) => {
      const fixture = recoveryFixture();
      fixture.setStatus(status);
      const session = await fixture.provider.resumeSession({ sessionId: "saved-thread" });
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      try {
        const run = session.run("Continue");
        await fixture.appServer.waitForTurnStart();
        fixture.appServer.completeTurn({ threadId: "saved-thread" });
        await run;
        const expected = status === "interrupted" ? "canceled" : status;
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "provider_subagent",
            event: expect.objectContaining({ type: "upsert", id: "saved-child", status: expected }),
          }),
        );
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "timeline",
            item: expect.objectContaining({
              type: "tool_call",
              callId: "spawn-child",
              status: expected,
            }),
          }),
        );
        expect(
          events.some(
            (event) => event.type === "provider_subagent" && event.event.type === "timeline",
          ),
        ).toBe(false);
      } finally {
        await session.close();
      }
      fixture.appServer.assertNoErrors();
    },
  );

  test("refreshes retained running children when the parent reopens without replacing history", async () => {
    const fixture = recoveryFixture();
    const cwd = mkdtempSync(path.join(tmpdir(), "paseo-child-recovery-"));
    const client: AgentClient = {
      provider: "codex",
      capabilities: fixture.provider.capabilities,
      isAvailable: async () => true,
      fetchCatalog: async () => ({ models: [], modes: [] }),
      createSession: async () => {
        throw new Error("Unexpected create");
      },
      resumeSession: (...args) => fixture.provider.resumeSession(...args),
    };
    const manager = new AgentManager({ clients: { codex: client }, logger: createTestLogger() });
    const agentId = "00000000-0000-4000-8000-000000000001";
    const handle = { provider: "codex", sessionId: "saved-thread" };
    const config = { provider: "codex", cwd, modeId: "auto", model: "gpt-5.4" };
    try {
      await manager.resumeAgentFromPersistence(handle, config, agentId);
      const original = await manager.fetchProviderSubagentTimeline(agentId, "saved-child");
      await manager.closeAgent(agentId);
      fixture.setStatus("interrupted");
      // The fake process can be reopened with a fresh provider transport.
      const replacement = recoveryFixture();
      replacement.setStatus("interrupted");
      client.resumeSession = (...args) => replacement.provider.resumeSession(...args);
      await manager.resumeAgentFromPersistence(handle, config, agentId);
      expect(await manager.listProviderSubagents(agentId)).toMatchObject([
        { id: "saved-child", status: "canceled" },
      ]);
      expect(await manager.fetchProviderSubagentTimeline(agentId, "saved-child")).toEqual(original);
      expect(
        replacement.appServer.requests().some((request) => request.method === "thread/items/list"),
      ).toBe(false);
    } finally {
      await manager.closeAgent(agentId);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test.each(["active", "unknown", "unavailable"])(
    "preserves a child whose status is %s",
    async (kind) => {
      const fixture = recoveryFixture();
      fixture.setStatus("interrupted");
      if (kind === "active") fixture.setActive(true);
      if (kind === "unknown") fixture.setStatus(null);
      if (kind === "unavailable") fixture.failProbe();
      const session = await fixture.provider.resumeSession({ sessionId: "saved-thread" });
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      try {
        await refresh(session);
        expect(events.filter((event) => event.type === "provider_subagent")).toEqual([]);
      } finally {
        await session.close();
      }
    },
  );

  test("does not overwrite a newer live child turn with a status snapshot", async () => {
    const fixture = recoveryFixture();
    const session = await fixture.provider.resumeSession({ sessionId: "saved-thread" });
    for await (const _event of session.streamHistory()) {
      /* establish child routing */
    }
    fixture.setStatus("interrupted");
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    fixture.beforeReply(() =>
      fixture.appServer.startsTurn({ threadId: "saved-child", turnId: "new-child-turn" }),
    );
    try {
      await refresh(session);
      expect(events.findLast((event) => event.type === "provider_subagent")).toMatchObject({
        event: { id: "saved-child", status: "running" },
      });
    } finally {
      await session.close();
    }
  });
});

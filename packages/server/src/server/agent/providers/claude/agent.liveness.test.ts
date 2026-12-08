import { describe, expect, it, onTestFinished } from "vitest";
import { setImmediate as flush } from "node:timers/promises";
import { ClaudeAgentClient } from "./agent.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

async function fixture() {
  const prompts: SDKUserMessage[] = [];
  let emit!: (message: unknown) => void;
  let end!: () => void;
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    resolveBinary: async () => "/fixture/claude",
    queryFactory: ({ prompt }: { prompt: AsyncIterable<SDKUserMessage> }) => {
      void (async () => {
        for await (const value of prompt) prompts.push(value);
      })();
      const queue: unknown[] = [];
      let waiter: ((value: IteratorResult<unknown>) => void) | undefined;
      let closed = false;
      emit = (message) => {
        if (waiter) {
          const callback = waiter;
          waiter = undefined;
          callback({ done: false, value: message });
        } else queue.push(message);
      };
      end = () => {
        closed = true;
        waiter?.({ done: true, value: undefined });
      };
      return {
        [Symbol.asyncIterator]() {
          return this;
        },
        async next() {
          if (queue.length) return { done: false, value: queue.shift() };
          if (closed) return { done: true, value: undefined };
          return new Promise<IteratorResult<unknown>>((done) => {
            waiter = done;
          });
        },
        close: end,
        return: async () => {
          end();
          return { done: true, value: undefined };
        },
        interrupt: async () => {},
        supportedModels: async () => [],
        supportedCommands: async () => [],
        setPermissionMode: async () => {},
        setModel: async () => {},
        applyFlagSettings: async () => {},
      };
    },
  });
  const session = await client.createSession({
    provider: "claude",
    cwd: "/tmp/paseo-r1-claude",
    model: "opus",
  });
  onTestFinished(() => session.close());
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  const { turnId } = await session.startTurn("owned");
  for (let i = 0; i < 8; i++) await flush();
  return {
    events,
    turnId,
    prompts,
    emit,
    drain: async () => {
      for (let i = 0; i < 8; i++) await flush();
    },
  };
}
describe("Claude actual provider native liveness ownership", () => {
  it("projects only a structured root error joined to its submitted prompt", async () => {
    const f = await fixture();
    f.emit({
      type: "assistant",
      uuid: "error",
      session_id: "native",
      parent_tool_use_id: null,
      user_message_uuid: f.prompts[0]!.uuid,
      error: "overloaded",
      message: { id: "assistant", role: "assistant", content: [{ type: "text", text: "opaque" }] },
    });
    await f.drain();
    expect(
      f.events.findLast((event) => event.type === "timeline" && event.providerWait),
    ).toMatchObject({
      type: "timeline",
      turnId: f.turnId,
      providerWait: { subtype: "capacity", code: "overloaded" },
    });
  });
  it.each(["foreign", undefined])(
    "does not infer wait ownership from reply echo %s or unscoped api_retry",
    async (uuid) => {
      const f = await fixture();
      f.emit({
        type: "assistant",
        uuid: "error",
        session_id: "native",
        parent_tool_use_id: null,
        user_message_uuid: uuid,
        error: "rate_limit",
        message: {
          id: "assistant",
          role: "assistant",
          content: [{ type: "text", text: "opaque" }],
        },
      });
      f.emit({
        type: "system",
        subtype: "api_retry",
        session_id: "native",
        uuid: "retry",
        error: "overloaded",
        error_status: 529,
        retry_delay_ms: 100,
        attempt: 1,
        max_retries: 3,
      });
      await f.drain();
      expect(
        f.events.filter((event) => event.type === "timeline" && event.providerWait),
      ).toHaveLength(0);
      expect(
        f.events
          .filter((event) => event.type === "timeline" && event.item.type === "assistant_message")
          .every((event) => event.type !== "timeline" || event.livenessEligible === false),
      ).toBe(true);
    },
  );
});
